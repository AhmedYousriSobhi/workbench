"""Writes webui/tests/js/fixtures/topo-clusters.json: cluster snapshots with the graph webui/graph.py derives for them, so the 2D map's routing
tests (webui/tests/js/toporoute.test.mjs) run on the real edge set. tests/test_topo_fixture.py fails when the file no longer matches graph.py:
re-run `python scripts/make_topo_fixture.py` then."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "webui/tests/js/fixtures/topo-clusters.json"


def clusters() -> dict:
    sys.path.insert(0, str(ROOT))
    from webui import graph

    n = lambda name, kind, gpus=0: {"name": name, "kind": kind, "state": "ok", "label": "Healthy", "gpus": gpus}
    slurm = [n(f"cn00{i}", "compute") for i in range(1, 5)] + [n("gpu001", "gpu", 8), n("gpu002", "gpu", 8)]
    mocks = {"bmc-farm": True, "bcm-mock": True, "jira-mock": True, "gpu-exporter": True}
    out = {
        "slurm": {"nodes": slurm, "services": mocks, "logins": [{"name": "login", "mode": "ssh"}]},
        "access": {"nodes": slurm, "services": {**mocks, "teleport": True, "jump": True, "controller": True},
                   "logins": [{"name": "login", "mode": "ssh"}, {"name": "login2", "mode": "teleport"}, {"name": "login3", "mode": "both"}]},
        "full": {"nodes": slurm + [n("kcn001", "k8s"), n("kcn002", "k8s"), n("kgpu001", "k8s", 8)],
                 "services": {**mocks, "teleport": True, "jump": True, "controller": True, "k8s-api": True, "jira-real": True, "dcgm-exporter": True},
                 "logins": [{"name": "login", "mode": "ssh", "kind": "slurm"}, {"name": "login2", "mode": "both", "kind": "k8s"}]},
    }
    return {k: {**v, "graph": graph.build(v["services"], v["nodes"], v["logins"])} for k, v in out.items()}


def text() -> str:
    return json.dumps(clusters(), indent=1, sort_keys=True) + "\n"


if __name__ == "__main__":
    OUT.write_text(text())
    print(f"wrote {OUT.relative_to(ROOT)}")
