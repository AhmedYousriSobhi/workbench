"""The 2D map's routing tests run on graphs webui/graph.py derived (issue 1055): the fixture must match what graph.py says today."""
import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_topology_fixture_matches_graph_py():
    spec = importlib.util.spec_from_file_location("make_topo_fixture", ROOT / "scripts/make_topo_fixture.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert mod.OUT.read_text() == mod.text(), "run: python scripts/make_topo_fixture.py"
