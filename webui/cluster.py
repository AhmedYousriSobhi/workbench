"""Cluster Canvas backend (SPEC W-4): live node state from the mocks and the fault actions applied to them.

Reads the BMC farm, BCM mock and GPU exporter over localhost HTTP; actions reuse the scenario engine's steps, so a
click does exactly what the same step in a scenario does. No Docker access: Slurm drain is not offered here.
"""
import json
import re
import socket
import urllib.error
import urllib.parse
import urllib.request

from benchctl import scenario
from benchctl.nodes import node_names

BMC, BCM, JIRA, EXPORTER = ("http://127.0.0.1:8000", "http://127.0.0.1:8081", "http://127.0.0.1:8080",
                            "http://127.0.0.1:9400")
SERVICES = {"bmc-farm": f"{BMC}/healthz", "bcm-mock": f"{BCM}/healthz", "jira-mock": f"{JIRA}/healthz",
            "gpu-exporter": f"{EXPORTER}/metrics"}
REAL_GPU = "http://127.0.0.1:9403"  # the real card's exporter (benchctl/real_gpu.py PORT); a service only when the real-gpu part is built
DCGM_REAL = "http://127.0.0.1:9402"  # the real DCGM exporter (benchctl/dcgm.py PORT); a service only when the dcgm part is built
JIRA_REAL = "http://127.0.0.1:8083"  # the real Jira's /status (benchctl/jira_real.py PORT); a service only when the part is built
TELEPORT = "http://127.0.0.1:3434"  # Teleport's diagnostics endpoint (benchctl/teleport.py DIAG_PORT); a service only when the part is built
PROMETHEUS, ALERTMANAGER = "http://127.0.0.1:9090", "http://127.0.0.1:9093"  # the monitoring core (C-7); read-only, no Docker (W-3)
ALERTS_ACTIVE = "/api/v2/alerts?active=true&silenced=false&inhibited=false"
SEVERITY_RANK = {"page": 0, "critical": 0, "warning": 1}  # the default rules use page and warning (observability/rules.yml)
HOT_C = 90.0
# action -> (label, only for gpu nodes, steps as (target, do-template))
ACTIONS = {
    # a BMC power change also sets the BCM state and the exporter (scenario.side_effects); the node itself is frozen by the
    # governor (webui/app.py), because this module has no Docker
    "power-off": ("Power off", False, [("bmc-farm", {"power": "Off"})]),
    "power-on": ("Power on", False, [("bmc-farm", {"power": "On"})]),
    "overheat": ("Overheat (92 °C)", False, [("bmc-farm", {"temp": 92})]),
    "fan-fail": ("Fan failure", False, [("bmc-farm", {"fan_fail": 3})]),
    "gpu-xid": ("GPU error (XID 79)", True, [("gpu-exporter", {"xid": 79})]),
    "ib-down": ("InfiniBand port down", False, [("gpu-exporter", {"ib_down": 1})]),
    "nic-flap": ("NIC flapping", False, [("gpu-exporter", {"nic_flap": True})]),
    "clear": ("Clear faults", False, [("bmc-farm", {"clear": True}), ("gpu-exporter", {"clear": True})]),
}


class ActionError(ValueError):
    pass


def teleport_built() -> bool:
    return saved_has_part("teleport")


def k8s_built() -> bool:
    return saved_has_part("k8s")


def jira_real_built() -> bool:
    return saved_has_part("jira-real")


def saved_controller(sim: dict) -> bool:
    """Whether the workbench last built has a controller node (the saved selection, else sim.yaml's `controller.enabled`)."""
    from benchctl import controller, workbench

    try:
        spec = workbench.current({})
    except (workbench.SpecError, OSError, ValueError):
        spec = None
    return spec.controller if spec and spec.controller is not None else controller.enabled(sim)


def saved_has_part(part: str) -> bool:
    """Whether the workbench last built has the part (read from the saved selection: the page has no Docker, W-3).
    A page for a cluster without it must not show a box that cannot exist (Teleport, the real Jira)."""
    from benchctl import workbench

    try:
        spec = workbench.current({})
    except (workbench.SpecError, OSError, ValueError):
        return False
    return bool(spec and part in spec.parts)


def saved_logins(sim: dict | None = None) -> list[dict]:
    """The login nodes of the workbench last built, `[{name, mode, kind, port}]` (`kind`: slurm, k8s or both; `port`: published on 127.0.0.1, `None` for a Teleport-only node) (file only, no Docker). The diagram draws one box per entry
    and labels how each is reached; with nothing saved it is the single `login` that takes a key, as `sim.yaml` defaults."""
    from benchctl import addressing, compose, logins, workbench

    try:
        spec = workbench.current({})
        modes = spec.login_nodes if spec else logins.DEFAULT
    except (workbench.SpecError, OSError, ValueError):
        modes = logins.DEFAULT
    ips = addressing.plan({**sim, "login": list(modes)}, 1)["logins"] if sim else {}  # the private address each box shows
    return [{"name": logins.name(i), "mode": logins.auth(m), "kind": logins.kind(m), "port": compose.SSH_PORT + i if logins.auth(m) in logins.DIRECT else None,
             **({"ip": ips[logins.name(i)]} if logins.name(i) in ips else {})} for i, m in enumerate(modes)]


def port_open(host: str, port: int = 22, timeout: float = 0.3) -> bool:
    """Whether something accepts a connection there: the page's only way to tell a login node that runs from one that was only
    selected (it has no Docker, W-3). Short, because an address nobody owns waits for the whole timeout."""
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def http_json(url: str, body: dict | None = None, timeout: float = 2.0):
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(),
                                 method="GET" if body is None else "POST",
                                 headers={"X-Workbench-Probe": "1"})  # the mocks do not count this as client traffic
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
    try:
        return json.loads(raw)
    except ValueError:
        return raw.decode()


def xid_by_node(metrics: str) -> dict[str, int]:
    """Highest DCGM_FI_DEV_XID_ERRORS per node from a Prometheus text scrape."""
    out: dict[str, int] = {}
    for line in metrics.splitlines():
        if line.startswith("DCGM_FI_DEV_XID_ERRORS"):
            m = re.search(r'(?:hostname|node|Hostname)="([^"]+)"', line)
            if m:
                out[m.group(1)] = max(out.get(m.group(1), 0), int(float(line.rsplit(" ", 1)[1])))
    return out


def gpu_util_by_node(metrics: str) -> dict[str, list[float]]:
    """DCGM_FI_DEV_GPU_UTIL per GPU, grouped by node, from a Prometheus text scrape."""
    out: dict[str, list[float]] = {}
    for line in metrics.splitlines():
        if line.startswith("DCGM_FI_DEV_GPU_UTIL"):
            m = re.search(r'(?:hostname|node|Hostname)="([^"]+)"', line)
            if m:
                out.setdefault(m.group(1), []).append(float(line.rsplit(" ", 1)[1]))
    return out


def merge_k8s_state(api: tuple[str, str], hw: tuple[str, str]) -> tuple[str, str]:
    """A Kubernetes card is the worse of the API's state (Ready, NotReady, cordoned) and the machine's (power, temperature, BCM): both
    are named when both are wrong, so NotReady from an overheat reads `NotReady (Overheating (92 °C))`. A powered-off machine wins."""
    if hw[0] == "down":
        return hw
    if hw[0] in ("ok", "unknown"):
        return hw if api[0] == "unknown" else api
    if api[0] in ("ok", "unknown"):
        return hw
    order = ("warn", "fault")
    return (api[0] if order.index(api[0] if api[0] in order else "fault") >= order.index(hw[0]) else hw[0], f"{api[1]} ({hw[1]})")


def classify(n: dict) -> tuple[str, str]:
    """(state key, plain label) for a node card; the most serious condition wins."""
    if n["power"] is None:
        return "unknown", "No data"
    if n["power"] != "On":
        return "down", "Powered off"
    if n["xid"]:
        return "fault", f"GPU error XID {n['xid']}"
    if n["temp"] is not None and n["temp"] >= HOT_C:
        return "fault", f"Overheating ({n['temp']:.0f} °C)"
    if n.get("ib_down"):
        return "warn", f"{n['ib_down']} InfiniBand port(s) down"
    if n.get("nic_flap"):
        return "warn", "NIC flapping"
    if n["fans_failed"]:
        return "warn", f"{n['fans_failed']} fan(s) failed"
    if n["bcm"] not in (None, "UP"):
        return "warn", f"BCM says {n['bcm']}"
    return "ok", "Healthy"


class Cluster:
    # The nodes are those of the workbench last built (the saved selection), read each time: `sim.yaml` is read once when the page starts, so a
    # cluster applied from the page (8 CPU nodes, say) must not be hidden behind the count the file had then (issue 1055).
    def _saved(self):
        from benchctl import workbench

        try:
            return workbench.current(self.sim)
        except (workbench.SpecError, OSError, ValueError):
            return None

    @property
    def nodes(self) -> list[tuple[str, str]]:
        spec = self._saved()
        if spec is None:
            return node_names(self.sim)
        from benchctl import real_gpu

        sim = {**self.sim, "gpu": {**self.sim.get("gpu", {}), "nodes": spec.gpu_nodes},
               "real_gpu": {"enabled": "real-gpu" in spec.parts, "node": real_gpu.NODE}}
        return node_names(sim, compute_override=spec.cpu_nodes)

    @property
    def gpus(self) -> int:
        spec = self._saved()
        return spec.gpus_per_node if spec is not None else self.sim.get("gpu", {}).get("gpus_per_node", 0)

    def __init__(self, sim: dict, fetch=http_json, poster=scenario.post, kube=None):
        self.sim = sim
        self.fetch, self.poster, self.kube = fetch, poster, kube  # `kube(do)`: the governor plays a Kubernetes step (the page has no Docker, issue 386)
        self.probe = port_open  # replaced in tests

    def _try(self, *args):
        try:
            return self.fetch(*args)
        except (OSError, ValueError):
            return None

    def _node(self, name: str, kind: str, bmc: dict | None) -> dict:
        """One node's card from its entry in the BMC farm's bulk summary (None when the farm does not answer)."""
        bmc = bmc or {}
        return {"name": name, "kind": kind, "gpus": self.gpus if kind == "gpu" else 1 if kind == "real-gpu" else 0,
                "power": bmc.get("power"), "temp": bmc.get("temp"), "fans_failed": bmc.get("fans_failed", 0)}

    @staticmethod
    def _enrich(row: dict, exp: dict, bcm: dict) -> None:
        """Add the GPU exporter's and the BCM's facts to a card and classify it (the Slurm and the Kubernetes nodes alike)."""
        e = exp.get(row["name"], {})
        u = e.get("gpu_util")
        if u:
            row["gpu_util"], row["gpus_busy"] = round(sum(u) / len(u)), sum(1 for x in u if x >= 50)
        row["bcm"] = bcm.get(row["name"])
        row["xid"] = e.get("xid", 0)
        row["ib_down"], row["nic_flap"] = e.get("ib_down", 0), bool(e.get("nic_flap"))
        row["state"], row["label"] = classify(row)

    def hardware(self) -> dict[str, str]:
        """{name: kind} of every node with a BMC: the Slurm nodes, and the Kubernetes nodes when that part is built (kind k8s-cpu or k8s-gpu)."""
        out = dict(self.nodes)
        if k8s_built():
            from benchctl import k8s

            out.update({n: "k8s-gpu" if g.get("gpus") else "k8s-cpu" for n, g in k8s.node_list(k8s.current_sim())})
        return out

    def live_sim(self) -> dict:
        """The simulation with the Kubernetes part as the running cluster has it (the page's own sim is the repository's)."""
        if not k8s_built():
            return self.sim
        from benchctl import k8s

        cur = k8s.current_sim().get("kubernetes") or self.sim.get("kubernetes") or {}
        return {**self.sim, "kubernetes": {**cur, "enabled": True}}

    def tickets(self, node: str) -> list[dict] | None:
        """The jira-mock's tickets for one node: the search `labels = "node-<name>"` (the mock labels the tickets its ops integration files that
        way). Whether a real Jira labels them is not known, so this reads the mock only. None when the mock does not answer; raises KeyError for an unknown node."""
        if node not in self.hardware():
            raise KeyError(node)
        jql = urllib.parse.quote(f'labels = "node-{node}" ORDER BY created DESC')
        got = self._try(f"{JIRA}/rest/api/2/search?jql={jql}&maxResults=10&fields=summary,status,priority")
        if not isinstance(got, dict) or not isinstance(got.get("issues"), list):
            return None
        return [{"key": i["key"], "summary": i["fields"].get("summary", ""), "status": (i["fields"].get("status") or {}).get("name", ""),
                 "priority": (i["fields"].get("priority") or {}).get("name", "")} for i in got["issues"]]

    def alerts(self) -> list[dict] | None:
        """The firing alerts, one entry per alert name (issue 1017): [{name, severity, nodes, count}], worst severity first.

        Read from Alertmanager (what reaches Jira, after silences and inhibition). None, not [], when Prometheus or Alertmanager does not
        answer: with Prometheus off nothing evaluates the rules, and Alertmanager may still hold alerts until they time out (W-10)."""
        if self._try(f"{PROMETHEUS}/-/ready") is None:
            return None
        got = self._try(f"{ALERTMANAGER}{ALERTS_ACTIVE}")
        if not isinstance(got, list):
            return None
        by: dict[str, dict] = {}
        for a in got:
            if not isinstance(a, dict) or (a.get("status") or {}).get("state", "active") != "active":
                continue
            lab = a.get("labels") or {}
            e = by.setdefault(lab.get("alertname", "unnamed"), {"name": lab.get("alertname", "unnamed"), "severity": lab.get("severity", "warning"),
                                                                "nodes": set(), "count": 0})
            e["count"] += 1
            if SEVERITY_RANK.get(lab.get("severity"), 2) < SEVERITY_RANK.get(e["severity"], 2):
                e["severity"] = lab["severity"]
            where = lab.get("node") or lab.get("instance")
            if where:
                e["nodes"].add(where.split(":")[0])
        rows = [{**e, "nodes": sorted(e["nodes"])} for e in by.values()]
        return sorted(rows, key=lambda e: (SEVERITY_RANK.get(e["severity"], 2), e["name"]))

    def snapshot(self) -> dict:
        """{"services": {name: bool}, "nodes": [...]}: one pass over the mocks.

        Sequential on purpose: localhost calls take a few ms, and a thread pool pushed the UI over its 50 MB budget.
        The node cards cost one call to the BMC farm, one to the BCM mock and one to the exporter, whatever the node count (issue 450).
        """
        probes = {**SERVICES, **({"teleport": f"{TELEPORT}/healthz"} if teleport_built() else {}),
                  **({"jira-real": f"{JIRA_REAL}/status"} if jira_real_built() else {}),
                  **({"dcgm-exporter": f"{DCGM_REAL}/metrics"} if saved_has_part("dcgm") else {}),
                  **({"real-gpu": f"{REAL_GPU}/metrics"} if saved_has_part("real-gpu") else {})}
        names = list(probes)
        up = [self._try(probes[n]) is not None for n in names]
        from benchctl import controller

        if saved_has_part("jump"):  # a bare sshd bastion: up when its port answers (the page has no Docker)
            names.append("jump")
            up.append(self.probe("127.0.0.1", controller.JUMP_PORT))
        if saved_controller(self.sim):  # the controller node: slurmctld's host with sshd (issue 416)
            names.append("controller")
            up.append(self.probe("127.0.0.1", controller.SSH_PORT))
        if k8s_built():  # the real API server: a box with up/down only (no request counter, like the real Jira)
            from benchctl import k8s

            names.append("k8s-api")
            up.append(k8s.api_up())
        bmc = self._try(f"{BMC}/sim/summary")
        bmc = bmc if isinstance(bmc, dict) else {}
        rows = [self._node(*nk, bmc.get(nk[0])) for nk in self.nodes]
        devices = self._try(f"{BCM}/json", {"service": "cmdevice", "call": "getDevices"})
        bcm = {d["hostname"]: d["status"] for d in (devices or {}).get("result", [])} if isinstance(devices, dict) else {}
        exp = self._try(f"{EXPORTER}/sim/summary")
        exp = exp if isinstance(exp, dict) else {}
        for row in rows:
            self._enrich(row, exp, bcm)
        for row in rows:
            if row["kind"] == "real-gpu":  # no BMC entry yet (issue 431): the card's own exporter says whether it is up and how busy it is
                text = self._try(f"{REAL_GPU}/metrics")
                text = text if isinstance(text, str) else ""
                u = gpu_util_by_node(text).get(row["name"], [])
                row["power"] = "On" if u else None
                row["gpu_util"], row["gpus_busy"] = (round(sum(u) / len(u)), sum(1 for x in u if x >= 50)) if u else (0, 0)
                row["xid"] = xid_by_node(text).get(row["name"], 0)
                m = re.search(r'^DCGM_FI_DEV_GPU_TEMP\{[^}]*\} (\S+)', text, re.MULTILINE)
                row["temp"] = float(m[1]) if m else None
                row["state"], row["label"] = classify(row)
        if k8s_built():  # the Kubernetes nodes are their own group beside the Slurm nodes; their state is the API's (read-only user)
            from benchctl import k8s

            for api in k8s.node_rows(k8s.current_sim()):  # the card adds the machine's power, temperature and BCM state to the API's (#385)
                row = {**self._node(api["name"], "k8s", bmc.get(api["name"])), "gpus": api["gpus"]}
                self._enrich(row, exp, bcm)
                row["state"], row["label"] = merge_k8s_state((api["state"], api["label"]), classify(row))
                rows.append(row)
        return {"services": dict(zip(names, up, strict=True)), "nodes": rows, "logins": [{**lg, "up": self.probe(lg["ip"])} if lg.get("ip") else lg for lg in saved_logins(self.sim)],
                "actions": [{"id": a, "label": v[0], "gpu_only": v[1]} for a, v in ACTIONS.items()], "alerts": self.alerts()}

    def act(self, node: str, action: str) -> list[dict]:
        """Apply a fault action to one node; returns each step's outcome. Raises ActionError for bad input."""
        kinds = self.hardware()
        if node not in kinds:
            raise ActionError(f"unknown node {node!r}")
        if action not in ACTIONS:
            raise ActionError(f"unknown action {action!r}")
        _, gpu_only, steps = ACTIONS[action]
        if gpu_only and kinds[node] not in ("gpu", "real-gpu", "k8s-gpu"):
            raise ActionError(f"{ACTIONS[action][0]} only applies to GPU nodes")
        out = []
        for target, do in steps:
            if action == "clear" and target == "gpu-exporter" and kinds[node] not in ("gpu", "k8s-gpu"):
                continue
            o = scenario.execute(scenario.Step(0, target, {"nodes": [node], **do}), poster=self.poster,
                                 host=False, sim=self.live_sim(), kube=self.kube)
            out.append({"target": target, "status": o.status, "detail": o.detail})
        return out
