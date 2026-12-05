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
    assert p3d == c.get("/", headers=H).headers["content-security-policy"] and "unsafe-inline" not in p3d
    assert "frame-ancestors 'none'" in p3d  # the Topology tab mounts the view in a shadow root, not a frame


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


def test_the_topology_tab_mounts_it_with_a_view_button_and_a_note_for_no_webgl():
    html = (STATIC / "index.html").read_text()
    for needle in ('id="vw-3d"', 'id="m3dhost"', 'id="m3dwrap"', 'id="m3dnote"'):
        assert needle in html
    assert "<iframe" not in html
    js = (STATIC / "js/m3d.js").read_text()
    assert "attachShadow" in js and "mount(sh, host, FEED)" in js and "dispose()" in js and "m3dnote" in js
    assert "if (my !== tok) return; throw e;" in js and "delete $('m3dwrap').dataset.busy" in js  # leaving while it builds is not a failure
    assert "requestFullscreen" in js and "slot" in js  # the switcher and the full-screen button sit in the scene's top bar
    assert "init_m3d();" in (STATIC / "js/main.js").read_text()


STANDALONE = "if(document.querySelector('script[src$=\"model3d/app.js\"]'))mount(document,document.body);  // the standalone page"


def test_the_model_is_mountable_and_disposable_and_touches_no_global_document_state():
    """One mount() serves the standalone page and the shadow root in the page; nothing may reach past its root."""
    js = (M3D / "app.js").read_text()
    assert "export async function mount(ROOT,RE,FEED)" in js and "dispose(){RUN=false" in js and "forceContextLoss" in js
    assert "RE.appendChild(" not in js and js.count("OV.appendChild(") == 4 and "MO.observe(ROOT," in js and "function loop(now){if(!RUN)return;" in js and "(RUN?null:document.createElement('div'))" in js  # overlays stay inside the shadow root
    for banned in ("document.body", "document.documentElement", "document.getElementById", "document.querySelector", "document.activeElement",
                   "setInterval(", "document.addEventListener"):
        assert banned not in js.replace("window.setInterval(()=>{if(document.hidden)return;f()},t)", "").replace(STANDALONE, "").replace("ROOT===document?document.body:ROOT", ""), banned  # the SI helper and the standalone start
    assert "window.addEventListener('keydown'" in js and js.count("onKey(") >= 5
    css = (M3D / "model3d.css").read_text()
    assert ":root,:host{" in css and "html,body,:host{" in css and ":host(.toon)" in css and ":host(.native)" in css


def test_every_body_class_rule_has_a_shadow_root_twin_and_the_braces_balance():
    """The model's CSS serves the standalone page (body.toon ...) and the shadow root (:host(.toon) ...); a selector list with commas inside
    :is() once broke the twin and swallowed the rules after it."""
    css = (M3D / "model3d.css").read_text()
    assert css.count("{") == css.count("}")
    for m in re.finditer(r"(?:^|[{}])\s*([^{}@]+?)\s*\{", css):
        sel = m.group(1)
        if re.search(r"(^|,)\s*body\.", sel):
            assert ":host(" in sel, sel[:80]
    assert ":is(.rr b{" not in css


def test_the_scene_reads_the_pages_own_cluster_and_governor_data():
    """One data layer: native, the view takes /api/cluster and /api/status from the page (S.lastCl, S.lastGov) and polls only what the page does not hold."""
    js = (M3D / "app.js").read_text()
    assert "export async function mount(ROOT,RE,FEED)" in js and "FEED.cluster()" in js and "FEED.gov()" in js and "FEED.refresh()" in js
    assert "API('/api/status')" in js and "API('/api/slurm-stats')" in js  # standalone it polls everything itself
    glue = (STATIC / "js/m3d.js").read_text()
    assert "cluster: () => S.lastCl" in glue and "gov: () => S.lastGov" in glue and "mount(sh, host, FEED)" in glue
    assert "S.m3dLive || S.v2d ? 2000 : 4000" in (STATIC / "js/cluster.js").read_text()


def test_the_old_diagram_is_gone_and_what_stays_still_works():
    """ADR 0092: the Circuit, the 2.5D diagram and everything that only drew them are deleted (kept in the branch archive/old-topology-diagram)."""
    js = STATIC / "js"
    for gone in ("diagram", "diagramroute", "circuit", "circuitlayout", "cvlive", "packets", "fleet", "fleetlayout", "pool", "poollayout", "zoom", "lens",
                 "runlayer", "runlayermodel", "focus", "blast", "nodegroups"):
        assert not (js / f"{gone}.js").exists(), gone
    html = (STATIC / "index.html").read_text()
    for gone in ('id="flow"', 'id="zoomrail"', 'id="ckey"', 'id="lens"', 'id="runsheet"', 'id="crumb"', 'id="subseg"', 'id="ipane-run"'):
        assert gone not in html, gone
    for text in (STATIC / "js").glob("*.js"):
        src = text.read_text()
        for name in ("diagram.js", "circuit.js", "zoom.js", "runlayer.js", "focus.js", "blast.js", "lens.js"):
            assert f"./{name}'" not in src, (text.name, name)
    # what stays: the Kubernetes and Teleport rows moved to Traffic & Communication's part inspector
    traffic = (js / "traffic.js").read_text()
    assert "apiUserRows" in traffic and "kubeRows" in traffic and "/api/teleport-kube" in traffic


def _preludes(css: str):
    """The text before every `{` outside comments and strings: rule selectors and at-rule heads."""
    css = re.sub(r"/\*.*?\*/", "", css, flags=re.DOTALL)
    return [m.group(1).strip() for m in re.finditer(r"(?:^|[};{])([^{};]+)\{", css)]


def test_every_selector_in_the_page_stylesheets_is_well_formed():
    """A pruned selector once left `:is(:hover{`, and the browser dropped every rule after it; no selector may have unbalanced () or []."""
    for name in ("app.css", "canvas.css", "model3d/model3d.css"):
        css = (STATIC / name).read_text()
        assert css.count("{") == css.count("}") and css.count("/*") == css.count("*/"), name
        for pre in _preludes(css):
            assert pre.count("(") == pre.count(")") and pre.count("[") == pre.count("]"), f"{name}: {pre[:90]}"
            assert pre and not pre.endswith(","), f"{name}: {pre[:90]}"


def test_the_scene_layout_follows_what_the_cluster_has():
    """Issue 1055: the Kubernetes band, its cables and zone, and the services row move with the parts that exist; nothing is drawn for a part the cluster lacks."""
    js = (M3D / "app.js").read_text()
    assert "const KS=HAS.jump?0:-3.5,KZ=4+KS;" in js and "const DZ=HAS.k8s?KS:-3;" in js and "const GX=HAS.cpu?8.6:3.8;" in js
    for part in ("rack('k8s',1.8,KZ,", "['kubectl',-10.6,KZ,", "['apisrv',-3.8,KZ,", "['kube-api','k8s',[[-9.3,KZ],[-5,KZ]]]", "lane(-13.6,2.4+KS,4.2,5.7+KS,", "const x=SVCX(i),z=10+DZ;"):
        assert part in js, part
    assert "if(HAS.cpu)rack('cpu'" in js and "if(HAS.gpu)rack('gpu',GX," in js and "APL.filter(([id])=>ACHAS(id))" in js


def test_coordinated_2d_3d_transition_hooks_are_wired():
    """Issue 1058: 2D <-> 3D uses a coordinated top-down <-> isometric morph with single WebGL context and pure plan helpers."""
    app = (M3D / "app.js").read_text()
    m3d = (STATIC / "js/m3d.js").read_text()
    model = (STATIC / "js/m3dmodel.js").read_text()
    assert "FROM2D" in app and "FEED.from2d" in app
    assert "enterFrom2d(" in app and "tiltToFlat(" in app
    assert "from2d: () => mountFrom2d" in m3d and "transitionPlan(" in m3d and "exitTimeoutMs(" in m3d and "holdSwitcher(" in m3d
    assert "export function transitionPlan(" in model and "export function exitTimeoutMs(" in model


def test_outline_set_deduplicates_ancestor_and_descendant():
    """OutlinePass caches mesh visibility per selectedObjects entry; overlapping rack + node hides the node meshes permanently."""
    app = (M3D / "app.js").read_text()
    assert "hasAnc(" in app and "!hasAnc(a,b)" in app and "!hasAnc(b,a)" in app


def test_dock_collapse_dynamic_homebox_and_theme_continuity_are_wired():
    """Issue 1064: collapsible #dock (#td), dynamic homeBox framing, and outer-page theme polarity continuity."""
    html = (M3D / "index.html").read_text()
    app = (M3D / "app.js").read_text()
    css = (M3D / "model3d.css").read_text()
    m3d = (STATIC / "js/m3d.js").read_text()
    shell = (STATIC / "js/shell.js").read_text()
    model = (STATIC / "js/m3dmodel.js").read_text()
    assert 'id="td"' in html and 'aria-expanded="true"' in html
    assert "#app.dc" in css and "--dh:" in css
    assert "dockCollapsed(" in app and "computeHomeBox(" in app and "default3dTheme(" in app and "syncPageTheme(" in app and "setDock(" in app
    assert "pageTheme:" in m3d and "syncM3dTheme" in m3d and "syncM3dTheme()" in shell
    for fn in ("pagePolarity", "default3dTheme", "dockCollapsed", "computeHomeBox"):
        assert f"export function {fn}(" in model


def test_entity_parity_filters_built_services_and_supports_multiple_logins():
    """Issue 1066: 3D scene mirrors 2D built services (including optional ones) and all configured login nodes."""
    app = (M3D / "app.js").read_text()
    model = (STATIC / "js/m3dmodel.js").read_text()
    for fn in ("serviceFilter", "loginPositions", "cableOf", "measuredCables"):
        assert f"function {fn}(" in model
    for sym in ("serviceFilter(", "loginPositions(", "LOGINS", "jirareal", "dcgm", "realgpu"):
        assert sym in app
    for svc in ("s-jira-real", "s-dcgm-exporter", "s-real-gpu"):
        assert svc in model


def test_2d_zoom_pan_lod_breadcrumb_minimap_timeline_and_deep_3d_are_wired():
    """Issue 1057: 2D zoomable map with pan, semantic LOD, breadcrumb, minimap, timeline strip, and deep-zoom 3D bridge."""
    html = (STATIC / "index.html").read_text()
    css = (STATIC / "canvas.css").read_text()
    tv = (STATIC / "js/topoview.js").read_text()
    tp = (STATIC / "js/topoplan.js").read_text()
    m3d = (STATIC / "js/m3d.js").read_text()
    app = (M3D / "app.js").read_text()
    for needle in ('id="t2dcrumb"', 'id="t2d-zin"', 'id="t2d-zout"', 'id="t2d-zfit"', 'id="t2d-deep3d"', 'id="t2dmini"', 'id="t2dminisvg"', 'id="t2dtime"', 'id="t2d-mk"'):
        assert needle in html, needle
    assert not re.search(r"#[0-9a-fA-F]{3,8}\b", tv) and not re.search(r"#[0-9a-fA-F]{3,8}\b", css)
    for cls in (".t2dcrumb", ".t2dzoom", ".t2dmini", ".t2dtime", '[data-lod="0"]', '[data-lod="2"]'):
        assert cls in css, cls
    for sym in ("fitView(", "zoomAt(", "panBy(", "centerOn(", "lodOf(", "breadcrumbOf(", "minimapRect(", "timelineTicks(", "onDeep3d"):
        assert sym in tp, sym
    assert "onDeep3d(" in m3d and "onZoomOutTo2d:" in m3d and "onZoomOutTo2d()" in app


def test_3d_cables_keep_core_clear_of_jacket_and_space_service_bus():
    """Issues 1074 & 1076: front-apron shared plane trunks, island gap, elevated traffic arcs, and clean cable depth separation."""
    app = (M3D / "app.js").read_text()
    model = (STATIC / "js/m3dmodel.js").read_text()
    for fn in ("serviceLayout", "serviceTrunks", "pulseArcPoints", "pulseScaleForDist", "wireLodScale"):
        assert f"export function {fn}(" in model
        assert f"{fn}(" in app
    assert "y=.055" in app and "roundedPath(pts,.7,.145)" in app
    assert "alphaTest" not in app and "depthWrite:false" in app
    assert "TRUNKS" in app and "arcMesh" in app and "geomPts" in app
