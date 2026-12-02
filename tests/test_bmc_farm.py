import base64
import importlib.util
import json
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest
import yaml
from invhelp import inv

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("bmc", ROOT / "components/bmc-farm/bmc.py")
bmc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bmc)


@pytest.fixture
def server():
    nodes = bmc.load_nodes(inv(ROOT / "sim.yaml"))
    srv = ThreadingHTTPServer(("127.0.0.1", 0), bmc.make_handler(bmc.Farm(nodes)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_port}", nodes
    srv.shutdown()


def call(url, body=None):
    req = Request(url, data=None if body is None else json.dumps(body).encode(), method="GET" if body is None else "POST")
    with urlopen(req, timeout=5) as r:
        return json.loads(r.read())


def test_nodes_match_sim_yaml(server):
    base, nodes = server
    sim = yaml.safe_load((ROOT / "sim.yaml").read_text())
    assert len(nodes) == sim["compute"]["count"] + sim["gpu"]["nodes"]
    assert call(f"{base}/healthz")["nodes"] == len(nodes)


def test_system_and_thermal_resources(server):
    base, nodes = server
    gpu = next(n for n, v in nodes.items() if v["gpus"])
    s = call(f"{base}/{gpu}/redfish/v1/Systems/1")
    assert s["PowerState"] == "On" and s["Oem"]["GpuCount"] == nodes[gpu]["gpus"]
    t = call(f"{base}/{gpu}/redfish/v1/Chassis/1/Thermal")
    assert len(t["Fans"]) == 6 and t["Temperatures"][0]["ReadingCelsius"] < 90


def test_injection_changes_health_and_logs(server):
    base, nodes = server
    n = next(iter(nodes))
    call(f"{base}/sim/inject", {"node": n, "temp": 95, "fan_fail": 2})
    t = call(f"{base}/{n}/redfish/v1/Chassis/1/Thermal")
    assert t["Temperatures"][0]["ReadingCelsius"] == 95.0
    assert [f["Reading"] for f in t["Fans"][:2]] == [0, 0] and t["Fans"][2]["Reading"] > 0
    assert call(f"{base}/{n}/redfish/v1/Systems/1")["Status"]["Health"] == "Critical"
    log = call(f"{base}/{n}/redfish/v1/Systems/1/LogServices/Log/Entries")
    assert log["Members@odata.count"] == 2
    call(f"{base}/sim/inject", {"node": n, "clear": True})
    assert call(f"{base}/{n}/redfish/v1/Systems/1")["Status"]["Health"] == "OK"


def test_reset_action_changes_power_state(server):
    base, nodes = server
    n = next(iter(nodes))
    call(f"{base}/{n}/redfish/v1/Systems/1/Actions/ComputerSystem.Reset", {"ResetType": "ForceOff"})
    assert call(f"{base}/{n}/redfish/v1/Systems/1")["PowerState"] == "Off"
    assert call(f"{base}/{n}/redfish/v1/Chassis/1/Power")["PowerControl"][0]["PowerConsumedWatts"] == 0


def test_bad_requests_are_rejected(server):
    from urllib.error import HTTPError
    base, nodes = server
    n = next(iter(nodes))
    for url, body in ((f"{base}/sim/inject", {"node": "nope"}),
                      (f"{base}/{n}/redfish/v1/Systems/1/Actions/ComputerSystem.Reset", {"ResetType": "Explode"})):
        with pytest.raises(HTTPError) as e:
            call(url, body)
        assert e.value.code == 400
    with pytest.raises(HTTPError) as e:
        call(f"{base}/nope/redfish/v1/Systems/1")
    assert e.value.code == 404


# --- the standard /redfish/v1 surface a real client sees (TLS in the container; plain here) ---

def raw(url, method="GET", body=None, headers=None):
    req = Request(url, data=None if body is None else json.dumps(body).encode(), method=method, headers=headers or {})
    with urlopen(req, timeout=5) as r:
        data = r.read()
        return r.status, dict(r.headers), json.loads(data) if data else None


@pytest.fixture
def secure():
    nodes = bmc.load_nodes(inv(ROOT / "sim.yaml"))
    farm = bmc.Farm(nodes)
    srv = ThreadingHTTPServer(("127.0.0.1", 0), bmc.make_handler(farm, bmc.Sessions(("ops", "pw"))))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_port}", nodes
    srv.shutdown()


def login(base, host=None):
    h = {"Host": host} if host else {}
    status, headers, _ = raw(f"{base}/redfish/v1/SessionService/Sessions", "POST", {"UserName": "ops", "Password": "pw"}, h)
    assert status == 201
    return {"X-Auth-Token": headers["X-Auth-Token"], **h}, headers["Location"]


def test_service_root_is_open_everything_else_needs_auth(secure):
    base, _ = secure
    assert raw(f"{base}/redfish/v1")[2]["RedfishVersion"]
    for path in ("/redfish/v1/Systems", "/redfish/v1/Chassis/1/Thermal"):
        with pytest.raises(HTTPError) as e:
            raw(base + path)
        assert e.value.code == 401


def test_bad_login_is_refused_and_basic_auth_works(secure):
    base, _ = secure
    with pytest.raises(HTTPError) as e:
        raw(f"{base}/redfish/v1/SessionService/Sessions", "POST", {"UserName": "ops", "Password": "no"})
    assert e.value.code == 401
    basic = {"Authorization": "Basic " + base64.b64encode(b"ops:pw").decode()}
    assert raw(f"{base}/redfish/v1/Systems", headers=basic)[0] == 200
    bad = {"Authorization": "Basic " + base64.b64encode(b"ops:x").decode()}
    with pytest.raises(HTTPError):
        raw(f"{base}/redfish/v1/Systems", headers=bad)


def test_walk_like_a_client_follows_links_to_every_reading(secure):
    base, _ = secure
    h, _ = login(base)
    get = lambda path: raw(base + path, headers=h)[2]
    first = lambda coll: get(get(coll)["Members"][0]["@odata.id"])
    system, chassis, manager = first("/redfish/v1/Systems"), first("/redfish/v1/Chassis"), first("/redfish/v1/Managers")
    assert system["Manufacturer"] and system["SerialNumber"] and system["PowerState"] == "On"
    assert manager["FirmwareVersion"] and chassis["Thermal"]["@odata.id"].startswith("/redfish/v1/")
    assert get(chassis["Thermal"]["@odata.id"])["Fans"] and get(chassis["Power"]["@odata.id"])["PowerControl"]
    fw = get(get("/redfish/v1/UpdateService")["FirmwareInventory"]["@odata.id"])["Members"]
    assert {get(m["@odata.id"])["Version"] for m in fw}
    acct = get(get(get("/redfish/v1/AccountService")["Accounts"]["@odata.id"])["Members"][0]["@odata.id"])
    assert acct["RoleId"] == "ReadOnly"
    logs = get(system["LogServices"]["@odata.id"])["Members"][0]["@odata.id"]
    assert "Members" in get(get(logs)["Entries"]["@odata.id"])


def test_host_header_selects_the_node_and_unknown_hosts_get_the_first(secure):
    base, nodes = secure
    a, b = next(iter(nodes)), list(nodes)[-1]
    ha, _ = login(base, f"bmc-{a}:8443")
    hb, _ = login(base, f"bmc-{b}")
    assert raw(f"{base}/redfish/v1/Systems/1", headers=ha)[2]["HostName"] == a
    assert raw(f"{base}/redfish/v1/Systems/1", headers=hb)[2]["HostName"] == b
    assert raw(f"{base}/redfish/v1/Systems/1", headers={**ha, "Host": "127.0.0.1:8443"})[2]["HostName"] == a


def test_injected_faults_show_on_the_standard_surface_and_session_ends(secure):
    base, nodes = secure
    n = next(iter(nodes))
    h, where = login(base, f"bmc-{n}")
    call(f"{base}/sim/inject", {"node": n, "fan_fail": 2, "event": "PSU 2 lost", "severity": "Critical"})
    assert raw(f"{base}/redfish/v1/Systems/1", headers=h)[2]["Status"]["Health"] == "Critical"
    entries = raw(f"{base}/redfish/v1/Systems/1/LogServices/Log/Entries", headers=h)[2]["Members"]
    assert any(e["Message"] == "PSU 2 lost" and e["@odata.id"].startswith("/redfish/v1/") for e in entries)
    assert raw(base + where, "DELETE", headers=h)[0] == 204
    with pytest.raises(HTTPError) as e:
        raw(f"{base}/redfish/v1/Systems", headers=h)
    assert e.value.code == 401


def test_no_credentials_file_means_auth_is_off(tmp_path):
    assert bmc.read_credentials(tmp_path / "missing") is None
    (tmp_path / "c").write_text("ops:secret\n")
    assert bmc.read_credentials(tmp_path / "c") == ("ops", "secret")
    assert bmc.Sessions(None).allows({}) is True


def test_sessions_are_capped():
    s = bmc.Sessions(("u", "p"))
    first, _ = s.login("u", "p")
    for _ in range(bmc.Sessions.MAX):
        s.login("u", "p")
    assert first not in s.tokens and len(s.tokens) == bmc.Sessions.MAX


def test_bmc_also_listens_on_the_standard_redfish_port_inside_the_cluster():
    src = (ROOT / "components" / "bmc-farm" / "bmc.py").read_text()
    assert "STANDARD_TLS_PORT = 443" in src and "(tls_port, STANDARD_TLS_PORT)" in src
    # not published on the host: binding 443 there needs root (NF-5)
    from benchctl import compose
    ports = compose.generate({"compute": {"prefix": "cn", "count": 1, "cpus": 2, "memory_mb": 100}, "gpu": {}}, {"groups": ["core", "mocks"]})["services"]["bmc-farm"]["ports"]
    assert ports == ["127.0.0.1:8000:8000", "127.0.0.1:8443:8443"]


def test_a_listener_pinned_to_a_node_ignores_the_host_header():
    nodes = bmc.load_nodes(inv(ROOT / "sim.yaml"))
    farm = bmc.Farm(nodes)
    last = list(nodes)[-1]
    srv = ThreadingHTTPServer(("127.0.0.1", 0), bmc.make_handler(farm, bmc.Sessions(("ops", "pw")), fixed_node=last))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        base = f"http://127.0.0.1:{srv.server_port}"
        h, _ = login(base, f"bmc-{next(iter(nodes))}")  # asks for the first node by name; its own address wins
        assert raw(f"{base}/redfish/v1/Systems/1", headers=h)[2]["HostName"] == last
    finally:
        srv.shutdown()


def test_the_farm_ports_match_the_addressing_plan():
    from benchctl import addressing
    assert bmc.NODE_PORT_BASE == addressing.BMC_NODE_PORT_BASE
    nodes = bmc.load_nodes(inv(ROOT / "sim.yaml"))
    plan = addressing.plan(yaml.safe_load((ROOT / "sim.yaml").read_text()))
    assert [plan["bmc_port"][n] for n in nodes] == [bmc.NODE_PORT_BASE + i for i in range(len(nodes))]


def test_tls_state_can_be_read_back():
    farm = bmc.Farm(bmc.load_nodes(inv(ROOT / "sim.yaml")))
    srv = ThreadingHTTPServer(("127.0.0.1", 0), bmc.make_handler(farm))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_port}"
    try:
        assert call(f"{base}/sim/tls") == {"served": False, "expired": False}  # no TLS in this farm
        farm.set_tls = lambda gone: None
        call(f"{base}/sim/tls", {"expired": True})
        assert call(f"{base}/sim/tls") == {"served": True, "expired": True}
        call(f"{base}/sim/tls", {"expired": False})
        assert call(f"{base}/sim/tls")["expired"] is False
    finally:
        srv.shutdown()


def test_summary_answers_every_node_in_one_call_and_follows_injection(server):
    base, nodes = server
    s = call(f"{base}/sim/summary")
    assert set(s) == set(nodes) and all(v["power"] == "On" and v["fans_failed"] == 0 and v["temp"] < 90 for v in s.values())
    n = next(iter(nodes))
    call(f"{base}/sim/inject", {"node": n, "temp": 93, "fan_fail": 2})
    assert call(f"{base}/sim/summary")[n] == {"power": "On", "temp": 93.0, "fans": bmc.FANS, "fans_failed": 2}
    call(f"{base}/sim/inject", {"node": n, "power": "Off"})
    assert call(f"{base}/sim/summary")[n]["power"] == "Off" and call(f"{base}/sim/summary")[n]["temp"] == 18.0
    assert call(f"{base}/sim/stats")["requests"] == 0  # /sim/ is not client traffic


def test_the_event_log_keeps_the_last_entries_and_never_reuses_an_id(monkeypatch):
    """#988: a long stress run kept every entry and returned all of them on each read; ids were len + 1."""
    monkeypatch.setattr(bmc, "LOG_CAP", 5)
    nodes = bmc.load_nodes(inv(ROOT / "sim.yaml"))
    farm, n = bmc.Farm(nodes), next(iter(nodes))
    for i in range(12):
        farm.event(n, f"event {i}")
    ids = [e["Id"] for e in farm.log[n]]
    assert ids == ["8", "9", "10", "11", "12"] and farm.log[n][-1]["Message"] == "event 11"
    other = next(m for m in nodes if m != n)
    farm.event(other, "first")
    assert farm.log[other][0]["Id"] == "1"  # each node counts on its own


# --- Redfish conformance (issue 230): what the DMTF Redfish-Service-Validator checks first, kept hermetic here --------

def walk(base, headers):
    """Every resource reachable from the service root by @odata.id links: {path: body}."""
    seen, todo = {}, ["/redfish/v1/"]
    while todo:
        path = todo.pop()
        if path in seen:
            continue
        status, hdrs, body = raw(base + path, headers=headers)
        assert status == 200 and hdrs["OData-Version"] == "4.0", path
        seen[path] = body
        stack = [body]
        while stack:
            v = stack.pop()
            if isinstance(v, dict):
                link = v.get("@odata.id")
                if isinstance(link, str) and v is not body and "#" not in link:
                    todo.append(link)
                stack.extend(v.values())
            elif isinstance(v, list):
                stack.extend(v)
    return seen


def test_every_linked_resource_answers_with_its_schema_type(secure):
    base, nodes = secure
    n = next(iter(nodes))
    call(f"{base}/sim/inject", {"node": n, "temp": 95, "event": "PSU 2 lost"})
    h, _ = login(base, f"bmc-{n}")
    seen = walk(base, h)
    assert len(seen) >= 20 and any("/Entries/" in p for p in seen) and any("/Sessions/" in p for p in seen)
    for path, body in seen.items():
        assert body["@odata.type"] == bmc.odata_type(path.removeprefix("/redfish/v1")), path
        assert body["@odata.id"].rstrip("/") == path.rstrip("/") and body["Name"], path
        if not body["@odata.type"].split(".")[0].endswith("Collection"):
            assert body["Id"], path
        else:
            assert body["Members@odata.count"] == len(body["Members"]), path


def test_array_members_carry_member_ids_and_log_entries_their_type(secure):
    base, nodes = secure
    n = next(iter(nodes))
    call(f"{base}/sim/inject", {"node": n, "fan_fail": 1})
    h, _ = login(base, f"bmc-{n}")
    t = raw(f"{base}/redfish/v1/Chassis/1/Thermal", headers=h)[2]
    assert [f["MemberId"] for f in t["Fans"]] == [str(i) for i in range(bmc.FANS)]
    assert t["Fans"][0]["@odata.id"] == "/redfish/v1/Chassis/1/Thermal#/Fans/0"
    assert raw(f"{base}/redfish/v1/Chassis/1/Power", headers=h)[2]["PowerControl"][0]["MemberId"] == "0"
    entry = raw(f"{base}/redfish/v1/Systems/1/LogServices/Log/Entries", headers=h)[2]["Members"][0]
    assert entry["EntryType"] == "Event" and entry["@odata.type"].startswith("#LogEntry.")
    assert raw(base + entry["@odata.id"], headers=h)[2] == entry


def test_sessions_are_listed_by_id_and_never_show_a_token(secure):
    base, _ = secure
    h, where = login(base)
    coll = raw(f"{base}/redfish/v1/SessionService/Sessions", headers=h)[2]
    assert {"@odata.id": where} in coll["Members"] and coll["Members@odata.count"] == 1
    one = raw(base + where, headers=h)[2]
    assert one["UserName"] == "ops" and one["@odata.type"].startswith("#Session.")
    assert h["X-Auth-Token"] not in json.dumps(coll) + json.dumps(one)
    with pytest.raises(HTTPError) as e:
        raw(f"{base}/redfish/v1/SessionService/Sessions/nope", headers=h)
    assert e.value.code == 404


def test_metadata_version_and_odata_documents_are_open(secure):
    base, _ = secure
    with urlopen(f"{base}/redfish/v1/$metadata", timeout=5) as r:
        xml = r.read().decode()
        assert r.headers["Content-Type"] == "application/xml" and r.headers["OData-Version"] == "4.0"
    used = {t.split(".")[0].lstrip("#") for t in [*bmc.TYPES.values(), *bmc.MEMBER_TYPES.values()]}
    assert all(f'Namespace="{n}"' in xml for n in used)
    assert raw(f"{base}/redfish")[2] == {"v1": "/redfish/v1/"}
    assert {v["url"] for v in raw(f"{base}/redfish/v1/odata")[2]["value"]} >= {"/redfish/v1/Systems", "/redfish/v1/Chassis"}
    # the next request on the same server is JSON again (the content type is reset per request)
    assert raw(f"{base}/redfish/v1")[1]["Content-Type"] == "application/json"


def test_odata_type_of_unknown_and_nested_paths():
    assert bmc.odata_type("Systems/1") == "#ComputerSystem.v1_20_0.ComputerSystem"
    assert bmc.odata_type("Systems/1/LogServices/Log/Entries/7").startswith("#LogEntry.")
    assert bmc.odata_type("Systems/1/LogServices/Log/Entries/7/x") is None and bmc.odata_type("Nope") is None


# --- BMC dialects (issue 997): legacy Thermal/Power, modern ThermalSubsystem/EnvironmentMetrics, or both ---------------

def dialect_farm(dialect):
    nodes = {n: {**v, "bmc_dialect": dialect} for n, v in bmc.load_nodes(inv(ROOT / "sim.yaml")).items()}
    srv = ThreadingHTTPServer(("127.0.0.1", 0), bmc.make_handler(bmc.Farm(nodes), bmc.Sessions(("ops", "pw"))))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_port}", next(iter(nodes))


@pytest.mark.parametrize("dialect,legacy,modern", [("legacy", True, False), ("modern", False, True), ("both", True, True)])
def test_the_chassis_links_and_serves_its_dialect_only(dialect, legacy, modern):
    srv, base, n = dialect_farm(dialect)
    try:
        h, _ = login(base, f"bmc-{n}")
        chassis = raw(f"{base}/redfish/v1/Chassis/1", headers=h)[2]
        assert ("Thermal" in chassis and "Power" in chassis) is legacy
        assert ("ThermalSubsystem" in chassis and "EnvironmentMetrics" in chassis) is modern
        for path, want in (("Chassis/1/Thermal", legacy), ("Chassis/1/Power", legacy),
                           ("Chassis/1/ThermalSubsystem", modern), ("Chassis/1/EnvironmentMetrics", modern)):
            if want:
                assert raw(f"{base}/redfish/v1/{path}", headers=h)[0] == 200, path
            else:
                with pytest.raises(HTTPError) as e:  # the 404 a real BMC of the other dialect sends: a client falls back
                    raw(f"{base}/redfish/v1/{path}", headers=h)
                assert e.value.code == 404, path
        seen = walk(base, h)  # every link of this dialect answers, typed
        assert len(seen) >= 20
        assert all(b["@odata.type"] == bmc.odata_type(p.removeprefix("/redfish/v1")) for p, b in seen.items())
    finally:
        srv.shutdown()


def test_modern_resources_read_like_a_client_and_follow_faults():
    srv, base, n = dialect_farm("modern")
    try:
        call(f"{base}/sim/inject", {"node": n, "temp": 95, "fan_fail": 2})
        h, _ = login(base, f"bmc-{n}")
        get = lambda path: raw(base + path, headers=h)[2]
        sub = get(get("/redfish/v1/Chassis/1")["ThermalSubsystem"]["@odata.id"])
        temps = get(sub["ThermalMetrics"]["@odata.id"])["TemperatureReadingsCelsius"]
        assert temps[0] == {"DeviceName": "CPU", "Reading": 95.0}
        fans = [get(m["@odata.id"]) for m in get(sub["Fans"]["@odata.id"])["Members"]]
        assert len(fans) == bmc.FANS and [f["Status"]["Health"] for f in fans[:3]] == ["Critical", "Critical", "OK"]
        assert fans[0]["SpeedPercent"]["Reading"] == 0 and 0 < fans[2]["SpeedPercent"]["Reading"] <= 100
        assert get("/redfish/v1/Chassis/1/EnvironmentMetrics")["PowerWatts"]["Reading"] >= 300
        call(f"{base}/sim/inject", {"node": n, "power": "Off"})
        assert get("/redfish/v1/Chassis/1/EnvironmentMetrics")["PowerWatts"]["Reading"] == 0
        assert get(f"{sub['Fans']['@odata.id']}/Fan3")["SpeedPercent"]["SpeedRPM"] == 0
    finally:
        srv.shutdown()


def test_an_inventory_without_a_dialect_is_legacy(tmp_path):
    (tmp_path / "i.json").write_text(json.dumps({"nodes": [{"name": "cn001", "gpus": 0, "memory_mb": 1024, "cpus": 2, "serial": "S"}]}))
    assert bmc.load_nodes(tmp_path / "i.json")["cn001"]["bmc_dialect"] == "legacy"
