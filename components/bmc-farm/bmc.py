"""Fake Redfish BMCs: one process serving an endpoint per node under /<node>/redfish/v1/...

GET  /<node>/redfish/v1/{,Systems/1,Chassis/1,Chassis/1/Thermal,Chassis/1/Power,Managers/1,
                          Systems/1/LogServices/Log/Entries}
POST /<node>/redfish/v1/Systems/1/Actions/ComputerSystem.Reset   {"ResetType": "ForceOff|On|..."}
Over TLS (:8443, how a real client sees a BMC) each node answers at the standard /redfish/v1 and is chosen by the
Host header: bmc-<node> or <node>, e.g. the compose-network alias bmc-cn001; any other Host gets the first node.
Everything but the service root, /redfish, $metadata and /redfish/v1/odata needs a session (POST
/redfish/v1/SessionService/Sessions, X-Auth-Token) or Basic auth with the account in the credentials file; with no file,
auth is off. Every resource carries its DMTF @odata.type and every answer OData-Version: 4.0; the DMTF
Redfish-Service-Validator passes it (issue 230, docs/guides/redfish-conformance.md).

GET  /sim/summary  {node: {"power", "temp", "fans_failed"}} for every node in one answer (the page's one call per snapshot, issue 450)
POST /sim/tls  {"expired": true|false}: present an expired certificate (or the good one again) on the TLS ports
GET /sim/tls   {"served": bool, "expired": bool}: whether TLS is served and which certificate it presents
POST /sim/inject  {"node": n, "temp": 95} | {"node": n, "fan_fail": 2} | {"node": n, "power": "Off"}
                  | {"node": n, "event": "text"} | {"node": n, "clear": true}
"""
import base64
import collections
import json
import random
import re
import secrets
import ssl
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

FANS = 6
LOG_CAP = 1000  # entries kept per node, oldest dropped first (as the BCM mock's EVENTS_CAP); ids keep counting (#988)
FIRMWARE = {"BMC": ("BMC firmware", "2.4.0"), "BIOS": ("BIOS", "1.0.0")}
RESET_TO = {"On": "On", "ForceOn": "On", "ForceOff": "Off", "GracefulShutdown": "Off",
            "ForceRestart": "On", "GracefulRestart": "On", "PowerCycle": "On"}

# @odata.type of every resource (issue 230): DMTF schema versions from the DSP8010 bundle, checked with the DMTF
# Redfish-Service-Validator (docs/guides/redfish-conformance.md). A path with a numeric last segment under these
# prefixes is a member of that collection.
TYPES = {
    "": "#ServiceRoot.v1_15_0.ServiceRoot",
    "Systems": "#ComputerSystemCollection.ComputerSystemCollection",
    "Systems/1": "#ComputerSystem.v1_20_0.ComputerSystem",
    "Systems/1/LogServices": "#LogServiceCollection.LogServiceCollection",
    "Systems/1/LogServices/Log": "#LogService.v1_4_0.LogService",
    "Systems/1/LogServices/Log/Entries": "#LogEntryCollection.LogEntryCollection",
    "Chassis": "#ChassisCollection.ChassisCollection",
    "Chassis/1": "#Chassis.v1_22_0.Chassis",
    "Chassis/1/Thermal": "#Thermal.v1_7_1.Thermal",
    "Chassis/1/Power": "#Power.v1_7_1.Power",
    "Chassis/1/ThermalSubsystem": "#ThermalSubsystem.v1_3_0.ThermalSubsystem",
    "Chassis/1/ThermalSubsystem/Fans": "#FanCollection.FanCollection",
    "Chassis/1/ThermalSubsystem/ThermalMetrics": "#ThermalMetrics.v1_3_0.ThermalMetrics",
    "Chassis/1/EnvironmentMetrics": "#EnvironmentMetrics.v1_3_0.EnvironmentMetrics",
    "Managers": "#ManagerCollection.ManagerCollection",
    "Managers/1": "#Manager.v1_17_0.Manager",
    "UpdateService": "#UpdateService.v1_11_0.UpdateService",
    "UpdateService/FirmwareInventory": "#SoftwareInventoryCollection.SoftwareInventoryCollection",
    "AccountService": "#AccountService.v1_12_0.AccountService",
    "AccountService/Accounts": "#ManagerAccountCollection.ManagerAccountCollection",
    "AccountService/Accounts/1": "#ManagerAccount.v1_10_0.ManagerAccount",
    "SessionService": "#SessionService.v1_1_8.SessionService",
    "SessionService/Sessions": "#SessionCollection.SessionCollection",
}
MEMBER_TYPES = {"UpdateService/FirmwareInventory/": "#SoftwareInventory.v1_9_0.SoftwareInventory",
                "Systems/1/LogServices/Log/Entries/": "#LogEntry.v1_15_0.LogEntry",
                "SessionService/Sessions/": "#Session.v1_6_0.Session",
                "Chassis/1/ThermalSubsystem/Fans/": "#Fan.v1_5_0.Fan"}
# Which thermal and power resources a node's BMC serves (issue 997): its `bmc_dialect` in the inventory (benchctl/hwinventory.py).
# legacy: Thermal and Power (deprecated by DMTF, still common); modern: ThermalSubsystem and EnvironmentMetrics; both: all four.
LEGACY, MODERN = ("Chassis/1/Thermal", "Chassis/1/Power"), ("Chassis/1/ThermalSubsystem", "Chassis/1/EnvironmentMetrics")
DIALECT_PATHS = {"legacy": LEGACY, "modern": MODERN, "both": LEGACY + MODERN}
MAX_FAN_RPM = 10000  # a modern fan reports its speed as a percent of this
ODATA_VERSION = "4.0"  # every answer carries OData-Version, as the Redfish specification asks of a service


def odata_type(path: str) -> str | None:
    """The @odata.type of a resource path (relative to the service root), or None for an unknown path."""
    path = path.strip("/")
    if path in TYPES:
        return TYPES[path]
    return next((t for prefix, t in MEMBER_TYPES.items() if path.startswith(prefix) and "/" not in path[len(prefix):]), None)


def metadata(root: str = "/redfish/v1") -> str:
    """The service's $metadata: the CSDL document that names every schema the service uses, by DMTF URI."""
    names = sorted({t.split(".")[0].lstrip("#") for t in [*TYPES.values(), *MEMBER_TYPES.values()]})
    refs = "".join(f'  <edmx:Reference Uri="http://redfish.dmtf.org/schemas/v1/{n}_v1.xml">\n'
                   f'    <edmx:Include Namespace="{n}"/>\n  </edmx:Reference>\n' for n in names)
    return ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0">\n' + refs +
            '  <edmx:DataServices>\n    <Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="Service">\n'
            '      <EntityContainer Name="Service" Extends="ServiceRoot.v1_15_0.ServiceContainer"/>\n'
            '    </Schema>\n  </edmx:DataServices>\n</edmx:Edmx>\n')


def odata_service(root: str = "/redfish/v1") -> dict:
    """The OData service document (/redfish/v1/odata): the top-level resources by name."""
    names = ("Systems", "Chassis", "Managers", "UpdateService", "AccountService", "SessionService")
    return {"@odata.context": f"{root}/$metadata", "value": [
        {"name": "Service", "kind": "Singleton", "url": f"{root}/"},
        *({"name": n, "kind": "Singleton", "url": f"{root}/{n}"} for n in names),
        {"name": "Sessions", "kind": "Singleton", "url": f"{root}/SessionService/Sessions"}]}


def load_nodes(inventory: Path) -> dict[str, dict]:
    """{node: {"gpus": n, "memory_mb": m, "cpus": c, "serial": s}} from the generated inventory.json (benchctl/hwinventory.py), in its order."""
    return {n["name"]: {"gpus": n["gpus"], "memory_mb": n["memory_mb"], "cpus": n["cpus"], "serial": n["serial"], "gpu_model": n.get("gpu_model", ""),
                        "bmc_dialect": n.get("bmc_dialect", "legacy")}
            for n in json.loads(Path(inventory).read_text())["nodes"]}


class Farm:
    def __init__(self, nodes: dict[str, dict], rng: random.Random | None = None):
        self.nodes, self.rng = nodes, rng or random.Random()
        self.power = {n: "On" for n in nodes}
        self.temp: dict[str, float] = {}
        self.fans_failed: dict[str, int] = {}
        self.log: dict[str, list[dict]] = {n: [] for n in nodes}
        self.log_seq: dict[str, int] = dict.fromkeys(nodes, 0)  # the last entry id per node: never reused after old entries drop
        self.account = "admin"  # the read-only account the AccountService lists; main() sets it from the credentials
        self.tls_expired = False  # what POST /sim/tls last asked for (read back by GET /sim/tls)
        self.set_tls = None  # main() sets it when TLS is served: set_tls(True) presents the expired certificate, set_tls(False) the good one

    def event(self, node: str, message: str, severity: str = "OK") -> None:
        entries = self.log[node]
        self.log_seq[node] = self.log_seq.get(node, 0) + 1
        entries.append({"Id": str(self.log_seq[node]), "Created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                        "Severity": severity, "Message": message})
        del entries[:-LOG_CAP]

    def inject(self, req: dict) -> None:
        n = req["node"]
        if n not in self.nodes:
            raise KeyError(n)
        if req.get("clear"):
            self.temp.pop(n, None)
            self.fans_failed.pop(n, None)
            self.power[n] = "On"
            return
        if "temp" in req:
            self.temp[n] = float(req["temp"])
            self.event(n, f"CPU temperature {self.temp[n]:.0f}C", "Critical" if self.temp[n] >= 90 else "Warning")
        if "fan_fail" in req:
            self.fans_failed[n] = min(FANS, int(req["fan_fail"]))
            self.event(n, f"{self.fans_failed[n]} fan(s) failed", "Critical")
        if "power" in req:
            self.power[n] = "On" if req["power"] == "On" else "Off"
            self.event(n, f"Power {self.power[n]}")
        if "event" in req:
            self.event(n, str(req["event"]), req.get("severity", "Warning"))

    def reset(self, node: str, kind: str) -> None:
        if kind not in RESET_TO:
            raise ValueError(f"bad ResetType {kind!r}")
        self.power[node] = RESET_TO[kind]
        self.event(node, f"Reset {kind}")

    def summary(self) -> dict[str, dict]:
        """Power state, CPU temperature and failed fans of every node: what the page's node cards need, in one answer."""
        out = {}
        for n in self.nodes:
            on = self.power[n] == "On"
            out[n] = {"power": self.power[n], "fans": FANS, "fans_failed": self.fans_failed.get(n, 0),
                      "temp": self.temp.get(n, round(self.rng.uniform(40, 65), 1)) if on else 18.0}
        return out

    # --- Redfish resources -------------------------------------------------
    def resource(self, node: str, path: str, root: str | None = None) -> dict | None:
        """One Redfish resource; `root` is the service root in links (legacy /<node>/redfish/v1 when None)."""
        base, info, r = root or f"/{node}/redfish/v1", self.nodes[node], self.rng
        served = DIALECT_PATHS.get(info.get("bmc_dialect", "legacy"), LEGACY)
        if path.strip("/").startswith(LEGACY + MODERN) and not path.strip("/").startswith(served):
            return None  # this BMC's dialect has no such resource: a client gets the 404 a real one would send
        on = self.power[node] == "On"
        cpu_t = self.temp.get(node, round(r.uniform(40, 65), 1)) if on else 18.0
        healthy = {"State": "Enabled" if on else "Disabled",
                   "Health": "Critical" if cpu_t >= 90 or self.fans_failed.get(node) else "OK"}
        table = {
            "": {"@odata.id": base + "/", "Id": "RootService", "RedfishVersion": "1.15.0", "Name": f"{node} service root",
                 "Links": {"Sessions": {"@odata.id": base + "/SessionService/Sessions"}},
                 "Systems": {"@odata.id": base + "/Systems"}, "Chassis": {"@odata.id": base + "/Chassis"},
                 "Managers": {"@odata.id": base + "/Managers"},
                 "UpdateService": {"@odata.id": base + "/UpdateService"},
                 "AccountService": {"@odata.id": base + "/AccountService"},
                 "SessionService": {"@odata.id": base + "/SessionService"}},
            "Systems/1": {"@odata.id": f"{base}/Systems/1", "Id": "1", "Name": node, "HostName": node, "Manufacturer": "workbench", "Model": "SimServer",
                          "SerialNumber": info["serial"], "BiosVersion": "1.0.0",
                          "PowerState": self.power[node], "Status": healthy,
                          "ProcessorSummary": {"Count": info["cpus"], "Status": healthy},
                          "MemorySummary": {"TotalSystemMemoryGiB": info["memory_mb"] // 1024, "Status": healthy},
                          "Oem": {"GpuCount": info["gpus"], **({"GpuModel": info["gpu_model"]} if info.get("gpu_model") else {})},
                          "Actions": {"#ComputerSystem.Reset": {
                              "target": f"{base}/Systems/1/Actions/ComputerSystem.Reset",
                              "ResetType@Redfish.AllowableValues": sorted(RESET_TO)}},
                          "LogServices": {"@odata.id": f"{base}/Systems/1/LogServices"}},
            "Chassis/1": {"@odata.id": f"{base}/Chassis/1", "Id": "1", "Name": f"{node} chassis",
                          "ChassisType": "RackMount", "PowerState": self.power[node], "Status": healthy,
                          **{p.rsplit("/", 1)[1]: {"@odata.id": f"{base}/{p}"} for p in served}},
            "Chassis/1/Thermal": {
                "@odata.id": f"{base}/Chassis/1/Thermal", "Id": "Thermal", "Name": "Thermal",
                "Temperatures": [{"@odata.id": f"{base}/Chassis/1/Thermal#/Temperatures/0", "MemberId": "0",
                                  "Name": "CPU", "ReadingCelsius": cpu_t, "UpperThresholdCritical": 90,
                                  "Status": {"Health": "Critical" if cpu_t >= 90 else "OK"}},
                                 {"@odata.id": f"{base}/Chassis/1/Thermal#/Temperatures/1", "MemberId": "1",
                                  "Name": "Inlet", "ReadingCelsius": 24.0 if on else 22.0}],
                "Fans": [{"@odata.id": f"{base}/Chassis/1/Thermal#/Fans/{i}", "MemberId": str(i),
                          "Name": f"Fan{i + 1}", "Reading": 0 if not on or i < self.fans_failed.get(node, 0)
                          else r.randint(5000, 9000), "ReadingUnits": "RPM",
                          "Status": {"Health": "Critical" if i < self.fans_failed.get(node, 0) else "OK"}}
                         for i in range(FANS)]},
            "Chassis/1/Power": {"@odata.id": f"{base}/Chassis/1/Power", "Id": "Power", "Name": "Power",
                                "PowerControl": [{"@odata.id": f"{base}/Chassis/1/Power#/PowerControl/0", "MemberId": "0",
                                                  "Name": "System power", "PowerConsumedWatts": r.randint(300, 900) if on else 0}]},
            "Managers/1": {"@odata.id": f"{base}/Managers/1", "Id": "1", "ManagerType": "BMC",
                           "Name": f"{node} BMC", "Model": "SimBMC", "FirmwareVersion": "2.4.0",
                           "Status": {"State": "Enabled", "Health": "OK"}},
            "Systems/1/LogServices/Log": {"@odata.id": f"{base}/Systems/1/LogServices/Log", "Id": "Log",
                                          "Name": "Hardware event log",
                                          "Entries": {"@odata.id": f"{base}/Systems/1/LogServices/Log/Entries"}},
            "Systems/1/LogServices/Log/Entries": {
                "@odata.id": f"{base}/Systems/1/LogServices/Log/Entries", "Name": "Log Entries",
                "Members@odata.count": len(self.log[node]),
                "Members": [self.entry(base, e) for e in self.log[node]]},
        }
        for e in self.log[node]:  # each entry is also its own resource: a client may follow the member links (issue 230)
            table[f"Systems/1/LogServices/Log/Entries/{e['Id']}"] = self.entry(base, e)
        for fw, (name, version) in FIRMWARE.items():
            table[f"UpdateService/FirmwareInventory/{fw}"] = {
                "@odata.id": f"{base}/UpdateService/FirmwareInventory/{fw}", "Id": fw, "Name": name, "Version": version}
        links = {"Systems": ["Systems/1"], "Chassis": ["Chassis/1"], "Managers": ["Managers/1"],
                 "Systems/1/LogServices": ["Systems/1/LogServices/Log"], "AccountService/Accounts": ["AccountService/Accounts/1"],
                 "UpdateService/FirmwareInventory": [f"UpdateService/FirmwareInventory/{fw}" for fw in FIRMWARE],
                 "SessionService/Sessions": []}
        for coll, members in links.items():
            table[coll] = {"@odata.id": f"{base}/{coll}", "Name": coll.rsplit("/", 1)[-1],
                           "Members@odata.count": len(members), "Members": [{"@odata.id": f"{base}/{m}"} for m in members]}
        table["UpdateService"] = {"@odata.id": f"{base}/UpdateService", "Id": "UpdateService", "Name": "Update service",
                                  "FirmwareInventory": {"@odata.id": f"{base}/UpdateService/FirmwareInventory"}}
        table["AccountService"] = {"@odata.id": f"{base}/AccountService", "Id": "AccountService", "Name": "Account service",
                                   "Accounts": {"@odata.id": f"{base}/AccountService/Accounts"}}
        table["AccountService/Accounts/1"] = {"@odata.id": f"{base}/AccountService/Accounts/1", "Id": "1", "Name": "User account",
                                              "UserName": self.account, "RoleId": "ReadOnly", "Enabled": True,
                                              "AccountTypes": ["Redfish"]}
        table["SessionService"] = {"@odata.id": f"{base}/SessionService", "Id": "SessionService", "Name": "Session service", "ServiceEnabled": True,
                                   "Sessions": {"@odata.id": f"{base}/SessionService/Sessions"}}
        if any(p in MODERN for p in served):
            table.update(self.modern(node, base, on, cpu_t, healthy))
        body = table.get(path.strip("/"))
        return None if body is None else {"@odata.type": odata_type(path), **body}

    def modern(self, node: str, base: str, on: bool, cpu_t: float, healthy: dict) -> dict:
        """ThermalSubsystem (a Fans collection of Fan resources, ThermalMetrics) and EnvironmentMetrics: the same readings and
        faults as the legacy Thermal and Power, in the shape newer BMCs send (issue 997)."""
        r, failed, sub = self.rng, self.fans_failed.get(node, 0), f"{base}/Chassis/1/ThermalSubsystem"
        out = {"Chassis/1/ThermalSubsystem": {
                   "@odata.id": sub, "Id": "ThermalSubsystem", "Name": "Thermal subsystem", "Status": healthy,
                   "Fans": {"@odata.id": f"{sub}/Fans"}, "ThermalMetrics": {"@odata.id": f"{sub}/ThermalMetrics"}},
               "Chassis/1/ThermalSubsystem/ThermalMetrics": {
                   "@odata.id": f"{sub}/ThermalMetrics", "Id": "ThermalMetrics", "Name": "Thermal metrics",
                   "TemperatureReadingsCelsius": [{"DeviceName": "CPU", "Reading": cpu_t},
                                                  {"DeviceName": "Inlet", "Reading": 24.0 if on else 22.0}]},
               "Chassis/1/EnvironmentMetrics": {
                   "@odata.id": f"{base}/Chassis/1/EnvironmentMetrics", "Id": "EnvironmentMetrics", "Name": "Environment metrics",
                   "PowerWatts": {"Reading": r.randint(300, 900) if on else 0}, "TemperatureCelsius": {"Reading": cpu_t}}}
        fans = []
        for i in range(FANS):
            rpm = 0 if not on or i < failed else r.randint(5000, 9000)
            fans.append(f"Chassis/1/ThermalSubsystem/Fans/Fan{i + 1}")
            out[fans[-1]] = {"@odata.id": f"{base}/{fans[-1]}", "Id": f"Fan{i + 1}", "Name": f"Fan{i + 1}",
                             "SpeedPercent": {"Reading": round(rpm * 100 / MAX_FAN_RPM, 1), "SpeedRPM": rpm},
                             "Status": {"State": "Enabled" if on else "Disabled", "Health": "Critical" if i < failed else "OK"}}
        out["Chassis/1/ThermalSubsystem/Fans"] = {"@odata.id": f"{sub}/Fans", "Name": "Fans", "Members@odata.count": FANS,
                                                  "Members": [{"@odata.id": f"{base}/{f}"} for f in fans]}
        return out

    @staticmethod
    def entry(base: str, e: dict) -> dict:
        """One hardware event log entry as a Redfish LogEntry."""
        return {"@odata.id": f"{base}/Systems/1/LogServices/Log/Entries/{e['Id']}", "@odata.type": MEMBER_TYPES["Systems/1/LogServices/Log/Entries/"],
                "Name": f"Log entry {e['Id']}", "EntryType": "Event", **e}


PROBE = "x-workbench-probe"  # the web UI sets this on its own polls so they are not drawn as client traffic


def counted(path: str, headers) -> bool:
    """A real client request: not a health check, not /sim control, not a UI probe."""
    return not (path.startswith(("/healthz", "/sim/")) or headers.get(PROBE))


# --- request shapes (issue 475): which paths a client calls and which 404. Method and path shape only: a segment with a digit
# (an id, an issue key, a node name; not a version or a 1-2 digit number) becomes {id}, query values are dropped, nothing from a body or header is kept. The three
# mocks carry the same block (tests/test_path_shapes.py checks they match). GET /sim/paths shows it; GET /sim/traffic[?since=T] adds who asked
# (the User-Agent product token), the status class and the latency of each stream, and the last 400 requests (issue 501).
SHAPE_CAP = 300  # distinct shapes kept; the rest count as "other"


def shape(path: str) -> str:
    base, _, query = path.partition("?")
    segs = ["{id}" if re.search(r"\d", s) and not re.fullmatch(r"v?\d{1,2}", s) else s for s in base.split("/")]
    keys = sorted({kv.split("=")[0] for kv in query.split("&") if kv})[:8]
    return "/".join(segs)[:120] + ("?" + "&".join(k[:30] for k in keys) if keys else "")


RING_CAP = 400  # recent requests kept; the oldest fall off
HIST_MS = (5, 10, 25, 50, 100, 250, 500, 1000)  # latency histogram: upper edges in ms, one more bucket above the last


def caller(headers) -> str:
    """Who asked, as the User-Agent's product token only (no version, no other header): curl, python-requests, ... at most 24 characters."""
    m = re.match(r"[A-Za-z][A-Za-z0-9_.-]{0,23}", headers.get("User-Agent") or "")
    return m[0].lower() if m else "unknown"


def elapsed_ms(handler) -> float:
    t0 = getattr(handler, "_t0", None)
    return 0.0 if t0 is None else (time.monotonic() - t0) * 1000


def since_of(path: str) -> float:
    m = re.search(r"[?&]since=([0-9.]+)", path)
    return float(m[1]) if m else 0.0


class Shapes:
    def __init__(self) -> None:
        self.lock, self.paths, self.unknown, self.streams = threading.Lock(), {}, {}, {}
        self.ring = collections.deque(maxlen=RING_CAP)

    def reset(self) -> None:
        with self.lock:
            self.paths, self.unknown, self.streams = {}, {}, {}
            self.ring.clear()

    def add(self, method: str, path: str, code: int, label: str | None = None, unknown: bool | None = None,
            ms: float = 0.0, who: str = "unknown", now: float | None = None) -> None:
        key = f"{method} {label or shape(path)}"
        with self.lock:
            folded = key
            for table, hit in ((self.paths, True), (self.unknown, code == 404 if unknown is None else unknown)):
                if hit:
                    k = key if key in table or len(table) < SHAPE_CAP else "other"
                    table[k] = table.get(k, 0) + 1
                    if table is self.paths:
                        folded = k
            sk = (who, folded) if (who, folded) in self.streams or len(self.streams) < SHAPE_CAP else (who, "other")
            row = self.streams.setdefault(sk, [0, 0, 0, 0, 0.0, [0] * (len(HIST_MS) + 1)])
            row[0] += 1
            row[1 + (0 if code < 400 else 1 if code < 500 else 2)] += 1
            row[4] += ms
            row[5][sum(1 for e in HIST_MS if ms > e)] += 1
            self.ring.append((round(time.time() if now is None else now, 3), who, folded, code, round(ms, 1)))

    def snapshot(self) -> dict:
        with self.lock:
            return {"paths": dict(sorted(self.paths.items())), "unknown": dict(sorted(self.unknown.items()))}

    def traffic(self, since: float = 0.0) -> dict:
        """Streams (who called what: counts by status class and a latency histogram) and the recent requests after `since`."""
        with self.lock:
            return {"now": round(time.time(), 3), "edges": list(HIST_MS),
                    "streams": [{"who": w, "shape": k, "n": r[0], "ok": r[1], "client_error": r[2], "server_error": r[3], "ms": round(r[4], 1), "hist": list(r[5])}
                                for (w, k), r in sorted(self.streams.items())],
                    "recent": [list(x) for x in self.ring if x[0] > since]}


SHAPES = Shapes()


class Sessions:
    """Redfish sessions for the TLS surface: login gives a token, a token or Basic auth reads. Capped like a real BMC."""
    MAX = 32

    def __init__(self, creds: tuple[str, str] | None):
        self.creds, self.tokens, self.lock = creds, {}, threading.Lock()

    def login(self, user: str, password: str) -> tuple[str, str] | None:
        if self.creds and (user, password) != self.creds:
            return None
        token, sid = secrets.token_hex(16), secrets.token_hex(4)
        with self.lock:
            if len(self.tokens) >= self.MAX:
                self.tokens.pop(next(iter(self.tokens)))
            self.tokens[token] = (sid, user)
        return token, sid

    def logout(self, sid: str) -> bool:
        with self.lock:
            hit = next((t for t, (i, _) in self.tokens.items() if i == sid), None)
            return self.tokens.pop(hit, None) is not None

    def listing(self) -> list[tuple[str, str]]:
        """(session id, user) of every open session, oldest first; never a token."""
        with self.lock:
            return list(self.tokens.values())

    def resource(self, path: str) -> dict | None:
        """The session collection or one session (no token in it), or None."""
        open_ = self.listing()
        if path == "SessionService/Sessions":
            return {"@odata.id": SESSIONS, "@odata.type": TYPES[path], "Name": "Sessions",
                    "Members@odata.count": len(open_), "Members": [{"@odata.id": f"{SESSIONS}/{sid}"} for sid, _ in open_]}
        sid = path.removeprefix("SessionService/Sessions/")
        user = next((u for i, u in open_ if i == sid and "/" not in sid), None)
        return None if user is None else self.session(sid, user)

    @staticmethod
    def session(sid: str, user: str) -> dict:
        return {"@odata.id": f"{SESSIONS}/{sid}", "@odata.type": MEMBER_TYPES["SessionService/Sessions/"],
                "Id": sid, "Name": "User session", "UserName": user}

    def allows(self, headers) -> bool:
        if not self.creds:
            return True
        if headers.get("X-Auth-Token") in self.tokens:
            return True
        auth = headers.get("Authorization", "")
        if auth.startswith("Basic "):
            try:
                user, _, pw = base64.b64decode(auth[6:]).decode().partition(":")
            except ValueError:
                return False
            return (user, pw) == self.creds
        return False


SESSIONS = "/redfish/v1/SessionService/Sessions"
ROOTS = ("/redfish/v1", "/redfish/v1/")
OPEN = ("$metadata", "odata")  # readable without a session, as the specification asks (with the root and /redfish)


def node_for(farm: Farm, host_header: str) -> str:
    """The node a Host header names (bmc-<node> or <node>, port ignored); anything else gets the first node."""
    host = host_header.rsplit(":", 1)[0] if host_header.count(":") == 1 else host_header
    name = host.removeprefix("bmc-").split(".")[0]
    return name if name in farm.nodes else next(iter(farm.nodes))


def make_handler(farm: Farm, sessions: Sessions | None = None, stats: dict | None = None,
                 lock=None, fixed_node: str | None = None):
    """Legacy HTTP surface (/<node>/redfish/v1, no auth) when `sessions` is None, else the TLS surface. `fixed_node`
    pins a TLS listener to one node (the per-node BMC address forwards to its own port, ADR 0018)."""
    if stats is None:
        stats, lock = {"requests": 0, "errors": 0}, threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def parse_request(self):  # the clock for the latency of this request starts here, not at the keep-alive wait before it
            ok = super().parse_request()
            self._t0 = time.monotonic()
            self.content_type = None  # one handler serves every request of a keep-alive connection: reset per request
            return ok

        def _send(self, code: int, obj, headers: dict | None = None) -> None:
            if counted(self.path, self.headers):
                SHAPES.add(self.command, self.path, code, getattr(self, "label", None), getattr(self, "is_unknown", None), ms=elapsed_ms(self), who=caller(self.headers))
                with lock:
                    stats["requests"] += 1
                    if code >= 400:  # an error answer (401, 404, 503 ...): the page draws it as a different dot (#314)
                        stats["errors"] += 1
            data = b"" if obj is None else (json.dumps(obj) if not isinstance(obj, str) else obj).encode()
            self.send_response(code)
            self.send_header("Content-Type", getattr(self, "content_type", None) or "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("OData-Version", ODATA_VERSION)
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)

        def _split(self) -> tuple[str, str, str | None] | None:
            """(node, resource path, link root) for this request, or None when it is not a Redfish path."""
            path = self.path.split("?")[0]
            if sessions is not None:
                if path.rstrip("/") == "/redfish/v1" or path.startswith("/redfish/v1/"):
                    return fixed_node or node_for(farm, self.headers.get("Host", "")), path[len("/redfish/v1"):].strip("/"), "/redfish/v1"
                return None
            parts = path.strip("/").split("/", 3)  # node, redfish, v1, rest
            if len(parts) >= 3 and parts[1:3] == ["redfish", "v1"] and parts[0] in farm.nodes:
                return parts[0], parts[3] if len(parts) > 3 else "", None
            return None

        def _unauthorized(self) -> bool:
            if sessions is None or sessions.allows(self.headers):
                return False
            self._send(401, {"error": "authentication required"}, {"WWW-Authenticate": 'Basic realm="workbench"'})
            return True

        def do_GET(self):
            if self.path == "/healthz":
                return self._send(200, {"nodes": len(farm.nodes)})
            if self.path == "/sim/stats":
                return self._send(200, dict(stats))
            if self.path == "/sim/paths":
                return self._send(200, SHAPES.snapshot())
            if self.path == "/sim/summary":
                return self._send(200, farm.summary())
            if self.path == "/sim/tls":
                return self._send(200, {"served": farm.set_tls is not None, "expired": farm.tls_expired})
            if self.path.split("?")[0] == "/sim/traffic":
                return self._send(200, SHAPES.traffic(since_of(self.path)))
            if sessions is not None and self.path.split("?")[0].rstrip("/") == "/redfish":  # the version document, open like the root
                return self._send(200, {"v1": "/redfish/v1/"})
            hit = self._split()
            if hit and self.path.split("?")[0] not in ROOTS and hit[1] not in OPEN and self._unauthorized():
                return
            if hit and hit[1] == "$metadata":
                self.content_type = "application/xml"
                return self._send(200, metadata(hit[2] or f"/{hit[0]}/redfish/v1"))
            if hit and hit[1] == "odata":
                return self._send(200, odata_service(hit[2] or f"/{hit[0]}/redfish/v1"))
            if hit and sessions is not None and hit[1].startswith("SessionService/Sessions"):
                body = sessions.resource(hit[1])
            else:
                body = farm.resource(*hit) if hit else None
            self._send(200, body) if body is not None else self._send(404, {"error": "not found"})

        def do_DELETE(self):
            path = self.path.split("?")[0]
            if sessions is None or not path.startswith(SESSIONS + "/"):
                return self._send(404, {"error": "not found"})
            if self._unauthorized():
                return
            self._send(204, None) if sessions.logout(path.rsplit("/", 1)[1]) else self._send(404, {"error": "no such session"})

        def do_POST(self):
            try:
                req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
                path = self.path.split("?")[0]
                if path == "/sim/inject":
                    farm.inject(req)
                    return self._send(200, {"ok": True})
                if path == "/sim/tls":  # {"expired": true|false}: the next handshakes see a certificate that ended yesterday (issue 549)
                    if farm.set_tls is None:
                        return self._send(400, {"error": "this farm serves no TLS"})
                    farm.set_tls(bool(req.get("expired")))
                    farm.tls_expired = bool(req.get("expired"))
                    return self._send(200, {"ok": True, "expired": bool(req.get("expired"))})
                if sessions is not None and path.rstrip("/") == SESSIONS:
                    made = sessions.login(str(req.get("UserName", "")), str(req.get("Password", "")))
                    if made is None:
                        return self._send(401, {"error": "invalid credentials"})
                    token, sid = made
                    return self._send(201, Sessions.session(sid, str(req["UserName"])),
                                      {"X-Auth-Token": token, "Location": f"{SESSIONS}/{sid}"})
                hit = self._split()
                if hit and hit[1] == "Systems/1/Actions/ComputerSystem.Reset":
                    if self._unauthorized():
                        return
                    farm.reset(hit[0], req.get("ResetType", ""))
                    return self._send(200, {"ok": True})
                self._send(404, {"error": "not found"})
            except (KeyError, ValueError, TypeError) as e:
                self._send(400, {"error": f"bad request: {e}"})

        def log_message(self, *args):
            pass

    return Handler


def read_credentials(path: Path) -> tuple[str, str] | None:
    """'user:password' from a file the host generates; None (auth off) when there is none."""
    try:
        user, _, pw = path.read_text().strip().partition(":")
    except OSError:
        return None
    return (user, pw) if user and pw else None


NODE_PORT_BASE = 9000  # per-node TLS listener: 9000 + index in node order (benchctl/addressing.py BMC_NODE_PORT_BASE)
STANDARD_TLS_PORT = 443  # not published on the host (binding it there needs root); reached as bmc-<node> inside the cluster


def main() -> None:
    inventory = Path(sys.argv[1] if len(sys.argv) > 1 else "/inventory.json")
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 8000
    tls_port = int(sys.argv[3]) if len(sys.argv) > 3 else 8443
    farm, stats, lock = Farm(load_nodes(inventory)), {"requests": 0, "errors": 0}, threading.Lock()
    creds = read_credentials(Path("/run/workbench/bmc_credentials"))
    if creds:
        farm.account = creds[0]
    cert, key = Path("/app/certs/cert.pem"), Path("/app/certs/key.pem")
    if tls_port and cert.is_file():
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        expired = Path("/app/certs/expired.pem")
        if expired.is_file():  # same key and name, validity in the past: only the expiry differs (gen_cert.py)
            farm.set_tls = lambda gone: ctx.load_cert_chain(expired if gone else cert, key)
        sessions = Sessions(creds)
        for p in dict.fromkeys((tls_port, STANDARD_TLS_PORT)):  # 443 is where a client looks when it is given no port
            try:
                secure = ThreadingHTTPServer(("0.0.0.0", p), make_handler(farm, sessions, stats, lock))
            except OSError:  # a runtime that does not allow low ports for this user: 8443 still serves
                continue
            secure.socket = ctx.wrap_socket(secure.socket, server_side=True)
            threading.Thread(target=secure.serve_forever, daemon=True).start()
        for i, node in enumerate(farm.nodes):  # the address of each node's BMC forwards here, so its port names the node
            try:
                one = ThreadingHTTPServer(("0.0.0.0", NODE_PORT_BASE + i), make_handler(farm, sessions, stats, lock, fixed_node=node))
            except OSError:
                continue
            one.socket = ctx.wrap_socket(one.socket, server_side=True)
            threading.Thread(target=one.serve_forever, daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0", port), make_handler(farm, None, stats, lock)).serve_forever()


if __name__ == "__main__":
    main()
