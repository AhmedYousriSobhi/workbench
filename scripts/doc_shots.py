"""Documentation images with sample data: the page's own cluster, flow and connection calls are answered locally, so no
cluster is needed. Writes the manual's screenshots (the wiki and the in-page help use the same files) and the README's
the 3D view into docs/manual/img.

    .venv/bin/python scripts/doc_shots.py          # needs `pip install -e '.[browser]'` and `playwright install chromium`

Every image comes as a pair, `NAME-light.png` and `NAME-dark.png` : pages
use the light one (GitHub's default), the README shows both in a `<picture>`. Dark is the page's default theme (Midnight). With no
argument it runs both schemes in turn; `doc_shots.py light` or `dark` runs one. Re-run it after a change to the page's look, then
commit the images."""
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent; OUT = ROOT / "docs/manual/img"
GOV = "closeGov(); render({ok: true, level: 0, mem_available: 9.4 * 2 ** 30, psi_some: 0.3, violations: [], audit: [], lab: null, dry_run: false})"  # a calm governor, whatever the host runs
GL_ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]  # software WebGL for the 3D image
SCHEMES = {"light": "light", "dark": "midnight"}  # file suffix: the page theme it shows
if len(sys.argv) < 2:
    for _scheme in SCHEMES:
        subprocess.run([sys.executable, __file__, _scheme], check=True)
    sys.exit(0)
SCHEME = sys.argv[1]
assert SCHEME in SCHEMES, f"usage: doc_shots.py [{'|'.join(SCHEMES)}]"
nodes = [{"name": n, "kind": "compute", "state": "ok", "label": "Healthy", "temp": 45 + i, "power": "On", "gpus": 0, "bcm": "UP"} for i, n in enumerate(["cn001", "cn002", "cn003", "cn004"])] + \
        [{"name": n, "kind": "gpu", "state": "ok", "label": "Healthy", "temp": 44 + i, "power": "On", "gpus": 8, "gpu_util": 3 + i, "gpus_busy": 0, "bcm": "UP"} for i, n in enumerate(["gpu001", "gpu002"])]
cluster = {"logins": [{"name": "login", "mode": "ssh", "port": 2222, "ip": "10.141.255.254"}, {"name": "login2", "mode": "teleport", "port": None, "ip": "10.141.255.252"}, {"name": "login3", "mode": "both", "port": 2224, "ip": "10.141.255.251"}], "services": {"bmc-farm": True, "bcm-mock": True, "jira-mock": True, "gpu-exporter": True, "teleport": True, "jump": True, "controller": True}, "nodes": nodes,
           "actions": [{"id": "power-off", "label": "Power off", "gpu_only": False}, {"id": "clear", "label": "Clear faults", "gpu_only": False}]}
sys.path.insert(0, str(ROOT))
import yaml

from webui import blast, connections, graph, monitoring
from webui.app import login_url

cluster = {**graph.attach(cluster), "blast": blast.payload()}  # the declared graph and the blast table the page draws from (#312, #315)
SIM = {**yaml.safe_load((ROOT / "sim.yaml").read_text()), "login": ["ssh", "teleport", "both"]}
# Prometheus's scrape targets and slurmctld's stats as a running stack answers them (issue 990): without these the page asks the
# live system, so the images changed with whatever ran on the machine (no Prometheus: no monitoring wires, no slurmdbd wire).
_TARGETS = [{"scrapeUrl": url, "labels": {"job": job}, "health": "up", "lastScrapeDuration": "0.004"} for job, url in
            [("governor", "http://host.docker.internal:9401/metrics"), ("jira-mock", "http://jira-mock:8080/metrics")]
            + [("sim-nodes", f"http://gpu-exporter-farm:9400/metrics?node={n['name']}") for n in nodes]]
MON = monitoring.links(lambda url: {"data": {"activeTargets": _TARGETS}} if "/api/v1/targets" in url else {})
SLURM = {"rpcs": 18342, "threads": 3, "top": [{"type": "REQUEST_NODE_INFO", "count": 6120, "ave_us": 310}, {"type": "REQUEST_PARTITION_INFO", "count": 6098, "ave_us": 95}],
         "dbd": True, "node_states": {n["name"]: "idle" for n in nodes}, "node_reasons": {}, "node_jobs": {}}
# one batch of traffic for the Circuit image: labelled pills in flight on the SSH, jump, Teleport and bus wires, an error pill (issue 990)
def sample_routes(page, up=True):  # a stack that is down answers neither
    page.route("**/api/monitoring", lambda r: r.fulfill(json={"links": MON if up else []}))
    page.route("**/api/slurm-stats", lambda r: r.fulfill(json={"stats": SLURM if up else None}))
FLOW = """if (flowEs) flowEs.close(); flowSnap = {reachable: {'bmc-farm': true, 'bcm-mock': true, 'jira-mock': true, 'gpu-exporter': true, teleport: true}, totals: {'bmc-farm': 412, 'bcm-mock': 96, 'jira-mock': 31, 'gpu-exporter': 1180, teleport: 7}, errors: {'bmc-farm': 2, 'bcm-mock': 0, 'jira-mock': 0, 'gpu-exporter': 0}, faults: 0};
          recent = [{t: Date.now(), to: 'teleport', n: 3}, {t: Date.now(), to: 'bmc-farm', n: 12}, {t: Date.now(), to: 'gpu-exporter', n: 30}];
          onFlow({level: 0, cursor: 99, events: [{from: 'clients', to: 'teleport', n: 2, label: 'requests', nodes: []}, {from: 'clients', to: 'gpu-exporter', n: 2, label: 'requests', nodes: []}], totals: flowSnap.totals, errors: flowSnap.errors, reachable: flowSnap.reachable});"""

def traffic_route(calls=[0]):  # noqa: B006  sample /api/traffic data whose counts grow between polls, so rates can be measured
    import time as _t

    def row(who, svc, shape, n, ok, ce, se, hist):
        return {"who": who, "service": svc, "shape": shape, "n": n, "ok": ok, "client_error": ce, "server_error": se, "ms": n * 4.0, "hist": hist}

    def answer(route):
        calls[0] += 1
        k, now = calls[0], _t.time()
        streams = [row("python-requests", "bmc-farm", "GET /{id}/redfish/v1/Systems/1", 200 + k * 6, 200 + k * 6, 0, 0, [150 + k * 6, 40, 10, 0, 0, 0, 0, 0, 0]),
                   row("python-requests", "jira-mock", "GET /rest/api/2/search?jql", 90 + k * 2, 80 + k * 2, 0, 10, [20, 30, 20, 10, 5, 3, 2, 0, 0]),
                   row("curl", "bcm-mock", "POST /json cmdevice.getDevices", 40 + k, 40 + k, 0, 0, [40 + k, 0, 0, 0, 0, 0, 0, 0, 0]),
                   row("unknown", "jira-mock", "GET /rest/api/2/serverInfo", 60 + k, 55 + k, 5, 0, [50 + k, 10, 0, 0, 0, 0, 0, 0, 0])]
        recent = [[round(now - 300 + i * 5, 3), "unknown", "jira-mock", "GET /rest/api/2/serverInfo", 200, 3.0] for i in range(60)]
        recent += [[round(now - 300 + i * 30, 3), "python-requests", "bmc-farm", "GET /{id}/redfish/v1/Systems/1", 200, 8.0] for i in range(10)]
        recent += [[round(now - t, 3), "python-requests", "jira-mock", "GET /rest/api/2/search?jql", 503, 600.0] for t in (50, 120, 200)]
        route.fulfill(json={"now": round(now, 3), "edges": [5, 10, 25, 50, 100, 250, 500, 1000], "services": {"bmc-farm": True, "bcm-mock": True, "jira-mock": True},
                            "streams": streams, "recent": sorted(recent) if k == 1 else []})
    return answer


def capture_route():  # sample /api/capture answers: a few Slurm messages and one the parser cannot read
    import time as _t

    def answer(route):
        url, now = route.request.url, _t.time()
        if url.endswith(("/api/capture/start", "/api/capture/stop")):
            return route.fulfill(json={"ok": True, "node": "gpu001", "seconds": 300, "running": False})
        base = {"peer": "10.141.255.1", "peer_name": "slurmctld", "port": 6818, "version": 11520, "flags": 0}
        msgs = [{**base, "t": now - 6, "dir": "in", "size": 120, "type": "REQUEST_PING", "type_id": 1008, "kind": "request", "latency_ms": None, "body_length": 8},
                {**base, "t": now - 5.99, "dir": "out", "size": 70, "type": "RESPONSE_SLURM_RC", "type_id": 8001, "kind": "response", "latency_ms": 9.5, "body_length": 4},
                {**base, "t": now - 3, "dir": "out", "size": 940, "type": "MESSAGE_NODE_REGISTRATION_STATUS", "type_id": 1002, "kind": "message", "latency_ms": None, "port": 6817, "body_length": 900},
                {"t": now - 1, "dir": "in", "peer": "10.141.0.9", "peer_name": "login", "port": 6818, "size": 63, "type": "unknown", "type_id": None, "kind": "unknown", "latency_ms": None, "note": "the header does not parse as a Slurm 26.05.5 message"}]
        route.fulfill(json={"ok": True, "running": True, "node": "gpu001", "messages": msgs, "next": 4, "ended": None, "error": None, "seconds_left": 262, "class": "P5"})
    return answer

port = 8199
proc = subprocess.Popen([sys.executable, "-m", "webui", str(port)], cwd=ROOT, stdout=subprocess.PIPE, text=True)
try:
    base_url = proc.stdout.readline().split("UI: ")[1].strip().removesuffix("/login")
    ui_token = (ROOT / "compose/generated/secrets/ui_token").read_text().strip()  # a one-time code, no token in the URL (#466)
    with sync_playwright() as p:
        b = p.chromium.launch()
        gl = p.chromium.launch(args=GL_ARGS)
        pg = b.new_page(viewport={"width": 1280, "height": 900}, color_scheme=SCHEME)
        pg.add_init_script("window.__WB_TEST = true; try { localStorage.setItem('workbench-m3d', 'off'); localStorage.setItem('workbench-theme', '" + SCHEMES[SCHEME] + "'); sessionStorage.getItem('workbench-tab') || sessionStorage.setItem('workbench-tab', 'nodes'); } catch (e) {}")  # exposes the page modules as globals (webui/static/js/testhook.js)
        pg.route("**/api/cluster", lambda r: r.fulfill(json=cluster)); sample_routes(pg)
        pg.route("**/api/flow*", lambda r: r.abort())
        pg.route("**/api/connections", lambda r: r.fulfill(json={"entities": connections.entities(SIM)}))
        def settings(r):
            j = r.fetch().json(); j["logins"]["now"] = ["ssh", "teleport", "both"]; r.fulfill(json=j)
        pg.route("**/api/settings", settings)
        pg.goto(login_url(base_url, ui_token)); pg.wait_for_selector("#nodes-compute .node"); pg.wait_for_timeout(1200)
        pg.evaluate(GOV); pg.evaluate(FLOW)  # a calm governor, whatever the host runs: no banner in the manual's images
        pg.wait_for_timeout(500)
        pg.screenshot(path=str(OUT / f"web-topology-list-{SCHEME}.png"))
        pg.evaluate("document.getElementById('vw-2d').click()"); pg.wait_for_timeout(500)  # the 2D map, a unit selected
        pg.evaluate("document.querySelector('#t2dmap .pi[data-kind=gpu]').dispatchEvent(new MouseEvent('click', {bubbles: true}))"); pg.wait_for_timeout(400)
        pg.screenshot(path=str(OUT / f"web-topology-2d-{SCHEME}.png"))
        pg.evaluate("document.getElementById('t2d-x').click(); document.activeElement.blur()")  # the connections: lanes, live packets and counts (issue 1055)
        pg.evaluate("""onFlow({level: 0, cursor: 120, totals: {}, errors: {}, reachable: {}, events: [{from: 'clients', to: 'bmc-farm', n: 12, err: 0}, {from: 'clients', to: 'gpu-exporter', n: 30},
            {from: 'clients', to: 'jira-mock', n: 6, err: 2}, {from: 'clients', to: 'ssh:login', n: 2}, {from: 'jump', to: 'hop:login3', n: 1}, {from: 'clients', to: 'teleport', n: 3}]})""")
        pg.wait_for_timeout(650)
        pg.screenshot(path=str(OUT / f"web-topology-links-{SCHEME}.png"), animations="disabled")
        pg.evaluate("document.getElementById('vw-list').click()"); pg.wait_for_timeout(300)
        gp = gl.new_page(viewport={"width": 1280, "height": 900}, color_scheme=SCHEME)  # the 3D view, in a browser with software WebGL
        gp.add_init_script("window.__WB_TEST = true; try { localStorage.setItem('workbench-m3d', 'on'); localStorage.setItem('workbench-theme', '" + SCHEMES[SCHEME] + "'); sessionStorage.setItem('workbench-tab', 'nodes'); } catch (e) {}")
        gp.route("**/api/cluster", lambda r: r.fulfill(json=cluster)); sample_routes(gp); gp.route("**/api/flow*", lambda r: r.abort())
        gp.route("**/api/connections", lambda r: r.fulfill(json={"entities": connections.entities(SIM)})); gp.route("**/api/settings", settings)
        gp.goto(login_url(base_url, ui_token))
        ready = "(() => { const h = document.getElementById('m3dhost'), w = document.getElementById('m3dwrap'); return !!(h && h.shadowRoot && h.shadowRoot.querySelector('canvas')) && !w.dataset.busy && !w.hidden; })()"
        for _ in range(180):  # polled with evaluate: the page's CSP forbids the eval behind wait_for_function
            if gp.evaluate(ready):
                break
            gp.wait_for_timeout(500)
        gp.evaluate(GOV); gp.wait_for_timeout(8000); gp.mouse.move(700, 560); gp.wait_for_timeout(500)  # a calm governor; the scene settles
        gp.screenshot(path=str(OUT / f"web-topology-3d-{SCHEME}.png"), timeout=120000, animations="disabled"); gp.close()
        pg.click("#tb-conn"); pg.wait_for_selector("#conn-rows tr td code"); pg.wait_for_timeout(300)
        pg.locator("#conn-rows tr[data-id='teleport']").scroll_into_view_if_needed()
        pg.evaluate("document.querySelector('#conn-rows tr[data-id=teleport]').classList.add('focus')")
        pg.evaluate("document.querySelector('#conn-rows tr[data-id=teleport]').classList.remove('focus')")
        pg.screenshot(path=str(OUT / f"web-teleport-connection-{SCHEME}.png"))
        pg.evaluate("document.querySelector('#conn-rows tr[data-id=login2]').classList.add('focus'); window.scrollTo(0, 0)")
        pg.screenshot(path=str(OUT / f"web-login-connections-{SCHEME}.png"))
        pg.click("#tb-nodes"); pg.click("#menubtn"); pg.click("#planbtn"); pg.wait_for_selector("#pl-parts input"); pg.wait_for_timeout(800)
        pg.screenshot(path=str(OUT / f"web-cluster-architecture-{SCHEME}.png"))
        pg.locator("#pl-logins").scroll_into_view_if_needed(); pg.wait_for_timeout(300)
        pg.screenshot(path=str(OUT / f"web-login-nodes-{SCHEME}.png"))
        from PIL import Image

        # the rest of the manual's web screenshots: the phone layout, the node panel, a running scenario, the stopped stack and the help
        from benchctl import scenario as scn
        def sample_page(width, height, cl=None, flow=True):
            q = b.new_page(viewport={"width": width, "height": height}, color_scheme=SCHEME)
            q.add_init_script("window.__WB_TEST = true; try { localStorage.setItem('workbench-m3d', 'off'); localStorage.setItem('workbench-theme', '" + SCHEMES[SCHEME] + "'); sessionStorage.setItem('workbench-tab', 'nodes'); } catch (e) {}")
            q.route("**/api/cluster", lambda r: r.fulfill(json=cl or cluster)); q.route("**/api/flow*", lambda r: r.abort()); sample_routes(q, any((cl or cluster)["services"].values()))
            q.route("**/api/connections", lambda r: r.fulfill(json={"entities": connections.entities(SIM)})); q.route("**/api/settings", settings)
            q.route("**/api/nodes/*", lambda r: r.fulfill(json={"ip": "10.141.0.2", "bmc_ip": "10.148.0.2", "text": "cn002: powered off, BMC reports DOWN"}) if r.request.method == "GET" else r.abort())
            q.goto(login_url(base_url, ui_token)); q.wait_for_selector("#attn"); q.wait_for_timeout(1500)
            q.evaluate(GOV)
            if flow: q.evaluate(FLOW)
            q.wait_for_timeout(400)
            return q
        def save(path):  # a flat-colour image: keep the file small (budget 300 KB, tests/test_docs.py)
            im = Image.open(path).convert("RGB")
            if path.stat().st_size > 250 * 1024:
                im.quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(path, optimize=True)
        phone = sample_page(390, 844); phone.screenshot(path=str(OUT / f"web-phone-{SCHEME}.png"))  # one phone screen (390x844), not the whole page: a 6x tall strip looks nothing like the tool (#701)
        save(OUT / f"web-phone-{SCHEME}.png"); phone.close()
        off = {**cluster, "nodes": [{**n, "state": "down", "label": "Powered off", "power": "Off", "temp": 18, "bcm": "DOWN"} if n["name"] == "cn002" else n for n in cluster["nodes"]]}
        pg2 = sample_page(1280, 900, off); pg2.evaluate("showNode('cn002')"); pg2.wait_for_selector("#nodepane:not([hidden])"); pg2.wait_for_timeout(600)
        pg2.screenshot(path=str(OUT / f"web-node-powered-off-{SCHEME}.png"))
        pg2.locator("#nodeacts-fault").locator("xpath=ancestor::div[contains(@class,'np-card')]").screenshot(path=str(OUT / f"web-fault-actions-{SCHEME}.png")); pg2.close()
        pv = blast.preview(scn.load("node-down", ROOT / "scenarios", SIM), SIM)  # with each step's declared blast, as the page's endpoint answers
        def run_state(applied):  # the run state GET /api/scenarios/run reports, `applied` steps in (ADR 0086: step numbers, diagram ids, times)
            return {"running": True, "name": "node-down", "speed": 1.0, "stopped": False, "ok": None, "trace": None, "expects": [], "started": 1763200000.0, "elapsed": 7.0,
                    "plan_expects": [{k: x[k] for k in ("e", "label", "ids", "page")} for x in pv["expects"]],
                    "steps": [{**{k: x[k] for k in ("at", "target", "do", "n", "ids", "no_part", "page", "blast", "blast_caption")}, "status": "ok" if i < applied else "pending", "detail": "",
                               "t": x["at"] if i < applied else None} for i, x in enumerate(pv["steps"])]}
        state = run_state(2)
        pg3 = sample_page(1280, 900); pg3.route("**/api/scenarios/run", lambda r: r.fulfill(json=state)); pg3.click("#tb-run"); pg3.evaluate("poll()"); pg3.wait_for_selector("#timeline li"); pg3.wait_for_timeout(1500)
        pg3.screenshot(path=str(OUT / f"web-scenario-running-{SCHEME}.png")); pg3.close()
        down = {**cluster, "nodes": [], "services": {k: False for k in cluster["services"]}}
        pg4 = sample_page(1280, 700, down, flow=False); pg4.wait_for_timeout(800); pg4.screenshot(path=str(OUT / f"web-stack-down-{SCHEME}.png")); pg4.close()
        pg5 = b.new_page(viewport={"width": 1180, "height": 760}, color_scheme=SCHEME); pg5.goto(login_url(base_url, ui_token)); pg5.goto(base_url + "/help/manual/11-which-command"); pg5.wait_for_timeout(500)
        pg5.screenshot(path=str(OUT / f"web-help-{SCHEME}.png")); pg5.close()
        for f in OUT.glob("web-topology-3d-*.png"):  # the 3D image is a photo-like render: keep it inside the size budget
            save(f)
        gl.close(); b.close()
finally:
    proc.terminate()
