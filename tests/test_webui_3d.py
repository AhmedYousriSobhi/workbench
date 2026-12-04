"""The 3D view (/3d, webui/static/model3d): served behind the login like the main page, under the same strict policy, plain ES
modules with no import map, and linked from the main page."""
import re

from palette_lib import ROOT
from starlette.testclient import TestClient

import webui.app as webapp

STATIC = ROOT / "webui/static"
M3D = STATIC / "model3d"
H = {"Authorization": "Bearer tok"}


def client(tmp_path):
    return TestClient(webapp.create_app("tok", str(tmp_path / "g.sock"), ROOT / "scenarios", ROOT / "sim.yaml"))


def test_the_page_needs_the_token(tmp_path):
    c = client(tmp_path)
    assert c.get("/3d").status_code == 401
    r = c.get("/3d", headers=H)
    assert r.status_code == 200 and "workbench · 3D view" in r.text


def test_the_page_runs_under_the_same_strict_policy(tmp_path):
    c = client(tmp_path)
    p3d = c.get("/3d", headers=H).headers["content-security-policy"]
    main = c.get("/", headers=H).headers["content-security-policy"]
    assert "unsafe-inline" not in p3d
    # only /3d may be framed (by the Topology tab), and only by its own origin; the main page may not be framed at all
    assert p3d.replace("frame-ancestors 'self'", "frame-ancestors 'none'") == main and "frame-ancestors 'self'" in p3d


def test_markup_styles_go_through_the_cssom_not_style_attributes():
    """The CSP blocks style="..." in markup; templates write data-s and one observer applies it as element.style (allowed)."""
    js = (M3D / "app.js").read_text()
    assert 'style="' not in js and "data-s=" in js and "style.cssText=e.getAttribute('data-s')" in js


def test_no_inline_script_or_style_element():
    html = (M3D / "index.html").read_text()
    assert "<style" not in html and "importmap" not in html
    assert re.findall(r"<script[^>]*>", html) == ['<script type="module" src="/static/model3d/app.js">']
    assert "fonts.googleapis" not in html and "style=" not in html


def test_every_module_import_is_a_relative_file_that_exists():
    for f in [M3D / "app.js", *(M3D / "vendor").rglob("*.js")]:
        for spec in re.findall(r"""\bfrom\s*['"]([^'"]+)['"]""", f.read_text()):
            assert spec.startswith("."), f"{f.name}: bare import {spec!r} needs an import map the CSP forbids"
            assert (f.parent / spec).resolve().is_file(), f"{f.name}: {spec} is missing"


def test_static_files_are_served(tmp_path):
    c = client(tmp_path)
    for rel, kind in [("model3d/app.js", "text/javascript"), ("model3d/model3d.css", "text/css"), ("model3d/vendor/three.module.min.js", "text/javascript")]:
        r = c.get(f"/static/{rel}", headers=H)
        assert r.status_code == 200 and r.headers["content-type"].startswith(kind), rel


def test_the_main_page_links_to_it():
    assert 'href="/3d"' in (STATIC / "index.html").read_text()


def test_it_reads_the_same_api_and_sends_the_write_header():
    js = (M3D / "app.js").read_text()
    for path in ("/api/cluster", "/api/slurm-stats", "/api/traffic", "/api/scenarios", "/api/nodes/"):
        assert path in js
    assert "'X-Requested-With':'workbench'" in js


def test_the_topology_tab_frames_it_with_a_view_button_and_a_note_for_no_webgl():
    html = (STATIC / "index.html").read_text()
    for needle in ('id="vw-3d"', 'id="m3dframe"', 'id="m3dwrap"', 'id="m3dnote"'):
        assert needle in html
    js = (STATIC / "js/m3d.js").read_text()
    assert "/3d?embed=1" in js and "m3dnote" in js and "init_m3d();" in (STATIC / "js/main.js").read_text()
    assert "embed" in (M3D / "app.js").read_text() and ".embed #dock" in (M3D / "model3d.css").read_text()
