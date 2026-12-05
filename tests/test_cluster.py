import json
from pathlib import Path

import pytest
import yaml

from webui import cluster

SIM = yaml.safe_load((Path(__file__).resolve().parent.parent / "sim.yaml").read_text())


def make_fetch(power=None, temps=None, fans=None, bcm=None, xid="", down=(), calls=None, ib=None, flap=(), util=None, alerts=None):
    """A fake of http_json answering like the BMC farm, BCM mock and GPU exporter (their bulk /sim/summary answers).

    `xid` is the old scrape text form: lines `DCGM_FI_DEV_XID_ERRORS{node=...} N` become the summary's xid.
    """
    import re

    power, temps, fans, bcm, ib, util = power or {}, temps or {}, fans or {}, bcm or {}, ib or {}, util or {}
    xids = {m[1]: int(m[2]) for m in re.finditer(r'DCGM_FI_DEV_XID_ERRORS\{node="([^"]+)"[^}]*\} (\d+)', xid)}

    def fetch(url, body=None, timeout=2.0):
        if calls is not None:
            calls.append(url)
        if any(d in url for d in down):
            raise OSError("refused")
        if "/healthz" in url:
            return {"ok": True}
        if url.endswith(":8000/sim/summary"):
            names = {n for n, _ in cluster_nodes()}
            return {n: {"power": power.get(n, "On"), "temp": temps.get(n, 50.0), "fans_failed": fans.get(n, 0)} for n in names}
        if url.endswith(":9400/sim/summary"):
            return {n: {"gpu_util": util.get(n, []), "xid": xids.get(n, 0), "ib_down": ib.get(n, 0), "nic_flap": n in flap}
                    for n in {n for n, _ in cluster_nodes()}}
        if url.endswith(":9400/metrics"):
            return xid
        if url.endswith("/json"):
            return {"result": [{"hostname": n, "status": s} for n, s in bcm.items()]}
        if url.endswith(":9090/-/ready"):
            return "Prometheus Server is Ready.\n"
        if url.endswith(cluster.ALERTS_ACTIVE):
            return alerts or []
        raise AssertionError(f"unexpected call {url}")

    return fetch


def cluster_nodes():
    return cluster.node_names(SIM)


def test_xid_by_node_takes_the_highest_per_node():
    text = ('# HELP x\nDCGM_FI_DEV_XID_ERRORS{node="gpu001",gpu="0"} 0\nDCGM_FI_DEV_XID_ERRORS{node="gpu001",gpu="1"} 79\n'
            'DCGM_FI_DEV_XID_ERRORS{node="gpu002",gpu="0"} 0\nOTHER{node="gpu001"} 5\n')
    assert cluster.xid_by_node(text) == {"gpu001": 79, "gpu002": 0}


@pytest.mark.parametrize("row,expected", [
    ({"power": None, "temp": None, "fans_failed": 0, "xid": 0, "bcm": None}, ("unknown", "No data")),
    ({"power": "Off", "temp": 18, "fans_failed": 0, "xid": 0, "bcm": "DOWN"}, ("down", "Powered off")),
    ({"power": "On", "temp": 50, "fans_failed": 0, "xid": 79, "bcm": "UP"}, ("fault", "GPU error XID 79")),
    ({"power": "On", "temp": 92, "fans_failed": 0, "xid": 0, "bcm": "UP"}, ("fault", "Overheating (92 °C)")),
    ({"power": "On", "temp": 50, "fans_failed": 3, "xid": 0, "bcm": "UP"}, ("warn", "3 fan(s) failed")),
    ({"power": "On", "temp": 50, "fans_failed": 0, "xid": 0, "bcm": "CLOSED"}, ("warn", "BCM says CLOSED")),
    ({"power": "On", "temp": 50, "fans_failed": 0, "xid": 0, "bcm": "UP"}, ("ok", "Healthy")),
    ({"power": "On", "temp": 50, "fans_failed": 0, "xid": 0, "bcm": None}, ("ok", "Healthy")),  # BCM down is not the node's fault
])
def test_classify_picks_the_most_serious_condition(row, expected):
    assert cluster.classify(row) == expected


def test_most_serious_wins_when_several_things_are_wrong():
    both = {"power": "On", "temp": 95, "fans_failed": 2, "xid": 0, "bcm": "CLOSED"}
    assert cluster.classify(both)[0] == "fault"


def test_snapshot_combines_bmc_bcm_and_exporter():
    fetch = make_fetch(power={"cn002": "Off"}, temps={"gpu001": 93.0}, fans={"cn003": 2},
                       bcm={"cn001": "UP", "cn002": "DOWN"}, xid='DCGM_FI_DEV_XID_ERRORS{node="gpu002",gpu="0"} 79\n')
    snap = cluster.Cluster(SIM, fetch=fetch).snapshot()
    by = {n["name"]: n for n in snap["nodes"]}
    assert list(by) == ["cn001", "cn002", "cn003", "cn004", "gpu001", "gpu002"]
    assert by["cn001"]["state"] == "ok" and by["cn002"]["state"] == "down"
    assert (by["cn003"]["state"], by["cn003"]["fans_failed"]) == ("warn", 2)
    assert by["gpu001"]["label"].startswith("Overheating") and by["gpu002"]["label"] == "GPU error XID 79"
    assert by["gpu001"]["gpus"] == 8 and by["cn001"]["gpus"] == 0
    assert all(snap["services"].values())
    assert {a["id"] for a in snap["actions"]} == set(cluster.ACTIONS)


def test_snapshot_when_the_stack_is_down_is_all_unknown_not_an_error():
    def down(url, body=None, timeout=2.0):
        raise OSError("refused")

    snap = cluster.Cluster(SIM, fetch=down).snapshot()
    assert not any(snap["services"].values())
    assert {n["state"] for n in snap["nodes"]} == {"unknown"}


def test_one_service_down_only_marks_that_service():
    snap = cluster.Cluster(SIM, fetch=make_fetch(down=(":8081",))).snapshot()
    assert snap["services"]["bcm-mock"] is False and snap["services"]["bmc-farm"] is True
    assert snap["nodes"][0]["bcm"] is None and snap["nodes"][0]["state"] == "ok"


def test_actions_reuse_scenario_steps_with_the_node_filled_in():
    sent = []
    c = cluster.Cluster(SIM, fetch=make_fetch(), poster=lambda url, body: sent.append((url, body)))
    res = c.act("cn002", "power-off")
    assert [r["status"] for r in res] == ["ok"] and "slurm" in res[0]["detail"]  # one step; the BCM and exporter ride along (side effects), Slurm is the governor's
    assert sent == [("http://127.0.0.1:8000/sim/inject", {"node": "cn002", "power": "Off"}),
                    ("http://127.0.0.1:8081/sim/inject", {"node": "cn002", "state": "DOWN"}),
                    ("http://127.0.0.1:9400/sim/inject", {"node": "cn002", "down": True}),
                    ("http://127.0.0.1:8080/sim/tickets", {"action": "fault", "node": "cn002", "kind": "power", "detail": "BMC power Off"})]
    sent.clear()
    c.act("gpu001", "gpu-xid")
    assert sent == [("http://127.0.0.1:9400/sim/inject", {"node": "gpu001", "xid": 79}),
                    ("http://127.0.0.1:8080/sim/tickets", {"action": "fault", "node": "gpu001", "kind": "xid", "detail": "XID 79"})]
    sent.clear()
    c.act("cn001", "clear")  # clear powers the node on: BCM up and the exporter publishing again; no GPU fault to clear on a compute node
    assert sent == [("http://127.0.0.1:8000/sim/inject", {"node": "cn001", "clear": True}),
                    ("http://127.0.0.1:8081/sim/inject", {"node": "cn001", "state": "UP"}),
                    ("http://127.0.0.1:9400/sim/inject", {"node": "cn001", "down": False}),
                    ("http://127.0.0.1:8080/sim/tickets", {"action": "fault", "node": "cn001", "kind": "", "open": False,
                                                           "detail": "The node reports healthy again."})]
    sent.clear()
    c.act("gpu002", "clear")  # a GPU node also gets its GPU fault cleared
    assert ("http://127.0.0.1:9400/sim/inject", {"node": "gpu002", "clear": True}) in sent


def test_action_validation():
    c = cluster.Cluster(SIM, fetch=make_fetch())
    for node, action, msg in (("nope", "clear", "unknown node"), ("cn001", "explode", "unknown action"),
                              ("cn001", "gpu-xid", "only applies to GPU nodes")):
        with pytest.raises(cluster.ActionError, match=msg):
            c.act(node, action)


def test_action_reports_an_unreachable_mock():
    def refuse(url, body):
        raise ConnectionRefusedError

    res = cluster.Cluster(SIM, fetch=make_fetch(), poster=refuse).act("cn001", "overheat")
    assert res[0]["status"] == "failed" and "unreachable" in res[0]["detail"]


def test_http_json_parses_json_and_returns_text_otherwise(monkeypatch):
    class R:
        def __init__(self, body):
            self.body = body

        def read(self):
            return self.body

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    monkeypatch.setattr(cluster.urllib.request, "urlopen", lambda req, timeout: R(json.dumps({"a": 1}).encode()))
    assert cluster.http_json("http://x") == {"a": 1}
    monkeypatch.setattr(cluster.urllib.request, "urlopen", lambda req, timeout: R(b"# metrics\n"))
    assert cluster.http_json("http://x") == "# metrics\n"


def test_gpu_util_by_node_groups_every_gpu():
    text = ('DCGM_FI_DEV_GPU_UTIL{gpu="0",Hostname="gpu001"} 90\nDCGM_FI_DEV_GPU_UTIL{gpu="1",Hostname="gpu001"} 2\n'
            'DCGM_FI_DEV_GPU_UTIL{gpu="0",Hostname="gpu002"} 0\nDCGM_FI_DEV_XID_ERRORS{Hostname="gpu001"} 0')
    assert cluster.gpu_util_by_node(text) == {"gpu001": [90.0, 2.0], "gpu002": [0.0]}


def test_infiniband_and_nic_faults_show_on_the_node_card():
    base = {"power": "On", "temp": 50, "fans_failed": 0, "xid": 0, "bcm": "UP"}
    assert cluster.classify({**base, "ib_down": 2}) == ("warn", "2 InfiniBand port(s) down")
    assert cluster.classify({**base, "nic_flap": True}) == ("warn", "NIC flapping")
    snap = cluster.Cluster(SIM, fetch=make_fetch(ib={"gpu001": 1}, flap={"cn001"})).snapshot()
    by = {n["name"]: n for n in snap["nodes"]}
    assert by["gpu001"]["label"] == "1 InfiniBand port(s) down" and by["cn001"]["label"] == "NIC flapping"
    sent = []
    cluster.Cluster(SIM, fetch=make_fetch(), poster=lambda url, body: sent.append((url, body))).act("gpu001", "ib-down")
    assert ("http://127.0.0.1:9400/sim/inject", {"node": "gpu001", "ib_down": 1}) in sent


def test_snapshot_lists_the_real_jira_only_when_the_part_is_built(monkeypatch):
    from webui import cluster

    c = cluster.Cluster({}) if hasattr(cluster, "Cluster") else None
    assert c is not None
    monkeypatch.setattr(cluster.Cluster, "_try", lambda self, url, body=None: {"x": 1}, raising=False)
    monkeypatch.setattr(cluster, "jira_real_built", lambda: False)
    assert "jira-real" not in c.snapshot()["services"]
    monkeypatch.setattr(cluster, "jira_real_built", lambda: True)
    assert c.snapshot()["services"]["jira-real"] is True


@pytest.mark.parametrize("cpu,gpu", [(4, 2), (20, 12)])
def test_snapshot_makes_the_same_calls_whatever_the_node_count(cpu, gpu):
    """Issue 450: the node cards cost one call to the BMC farm, BCM and the exporter each, not two per node."""
    sim = {**SIM, "compute": {**SIM["compute"], "count": cpu}, "gpu": {**SIM["gpu"], "nodes": gpu}}
    calls: list[str] = []
    fetch = make_fetch(calls=calls)

    def sized(url, body=None, timeout=2.0):
        if url.endswith("/sim/summary"):
            calls.append(url)
            return {n: {"power": "On", "temp": 50.0, "fans_failed": 0, "gpu_util": [1], "xid": 0, "ib_down": 0, "nic_flap": False}
                    for n, _ in cluster.node_names(sim)}
        return fetch(url, body, timeout)

    snap = cluster.Cluster(sim, fetch=sized).snapshot()
    assert len(snap["nodes"]) == cpu + gpu and {n["state"] for n in snap["nodes"]} == {"ok"}
    per_service = [u for u in calls if "/sim/summary" in u]
    assert sorted(u.rsplit("/sim/", 1)[0] for u in per_service) == ["http://127.0.0.1:8000", "http://127.0.0.1:9400"]
    assert not any("/redfish/" in u for u in calls)


def test_snapshot_call_count_is_independent_of_node_count():
    def count(cpu, gpu):
        sim = {**SIM, "compute": {**SIM["compute"], "count": cpu}, "gpu": {**SIM["gpu"], "nodes": gpu}}
        calls: list[str] = []

        def fetch(url, body=None, timeout=2.0):
            calls.append(url)
            return {}

        cluster.Cluster(sim, fetch=fetch).snapshot()
        return len(calls)

    assert count(4, 2) == count(40, 24)


def am(name, severity="warning", state="active", **labels):
    """One alert as Alertmanager's /api/v2/alerts returns it."""
    return {"labels": {"alertname": name, "severity": severity, **labels}, "status": {"state": state}, "startsAt": "2026-12-03T10:00:00Z"}


def test_firing_alerts_are_one_entry_per_name_worst_first():
    """Issue 1017: the page's Needs attention gets one line per alert name, with the nodes it fires on."""
    got = [am("GpuTempHigh", node="gpu002"), am("GpuXidCritical", "page", node="gpu001"), am("GpuXidCritical", "page", node="gpu002"),
           am("NodeDown", "page", instance="cn003:9100"), am("JiraErrors"), am("Silenced", state="suppressed", node="cn001")]
    snap = cluster.Cluster(SIM, fetch=make_fetch(alerts=got)).snapshot()
    assert snap["alerts"] == [
        {"name": "GpuXidCritical", "severity": "page", "nodes": ["gpu001", "gpu002"], "count": 2},
        {"name": "NodeDown", "severity": "page", "nodes": ["cn003"], "count": 1},
        {"name": "GpuTempHigh", "severity": "warning", "nodes": ["gpu002"], "count": 1},
        {"name": "JiraErrors", "severity": "warning", "nodes": [], "count": 1},
    ]


def test_no_firing_alert_is_an_empty_list_not_none():
    assert cluster.Cluster(SIM, fetch=make_fetch()).snapshot()["alerts"] == []


@pytest.mark.parametrize("down", [":9090", ":9093"])
def test_alerts_are_none_when_prometheus_or_alertmanager_does_not_answer(down):
    """W-10: with Prometheus off nothing evaluates the rules, so the page shows no alert at all (not a stale one, not "none firing")."""
    snap = cluster.Cluster(SIM, fetch=make_fetch(alerts=[am("NodeDown", "page", node="cn001")], down=(down,))).snapshot()
    assert snap["alerts"] is None


def test_alerts_read_only_the_monitoring_core_over_localhost():
    calls: list[str] = []
    cluster.Cluster(SIM, fetch=make_fetch(calls=calls)).snapshot()
    assert "http://127.0.0.1:9090/-/ready" in calls and f"http://127.0.0.1:9093{cluster.ALERTS_ACTIVE}" in calls


def test_the_page_lists_the_nodes_of_the_workbench_last_built_not_those_sim_yaml_had_at_start(monkeypatch):
    """Issue 1055: applying 8 CPU nodes from the page changes the saved selection; the node list follows it without restarting the page."""
    from benchctl import workbench

    base = workbench.defaults(SIM)
    saved = workbench.from_dict({"cpu_nodes": 8, "gpu_nodes": 1, "gpus_per_node": 4}, base)
    c = cluster.Cluster(SIM, fetch=make_fetch())
    assert c.nodes == cluster.node_names(SIM)  # nothing saved: sim.yaml's own count
    monkeypatch.setattr(cluster.Cluster, "_saved", lambda self: saved)
    names = [n for n, k in c.nodes if k == "compute"]
    assert names == [f"{SIM['compute']['prefix']}{i:03d}" for i in range(1, 9)]
    assert len([1 for _, k in c.nodes if k == "gpu"]) == 1 and c.gpus == 4
    assert not any(k == "real-gpu" for _, k in c.nodes)
    monkeypatch.setattr(cluster.Cluster, "_saved", lambda self: workbench.from_dict({"cpu_nodes": 2, "parts": ["real-gpu"]}, base))
    assert [k for _, k in c.nodes].count("real-gpu") == 1
