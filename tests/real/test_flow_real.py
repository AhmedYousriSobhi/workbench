"""The live request feed (#74) against the live stack: counters in the real mocks drive the feed and the page's Timeline in a real browser."""
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest
from helpers import wait_for
from test_cluster_real import api, ui  # noqa: F401  (the module-scoped live stack and UI process)

from webui.app import login_url
from webui.flow import STATS

JIRA = "http://127.0.0.1:8080"


def hit_jira(n):
    for _ in range(n):
        urllib.request.urlopen(f"{JIRA}/rest/api/2/search?jql=project%3DOPS", timeout=5).read()


def read_flow(base, token, want, seconds=8):
    """Read the SSE feed until `want(snapshot)` is true; returns every snapshot seen."""
    r = urllib.request.Request(base + "/api/flow", headers={"Authorization": f"Bearer {token}"})
    seen, end = [], time.time() + seconds
    with urllib.request.urlopen(r, timeout=seconds + 2) as resp:
        while time.time() < end:
            line = resp.readline().decode()
            if not line.startswith("data: "):
                continue
            seen.append(json.loads(line[6:]))
            if want(seen):
                break
            hit_jira(3)
    return seen


def test_client_requests_and_fault_buttons_appear_as_events(ui):  # noqa: F811
    base, h, token = ui
    seen = read_flow(base, token, lambda s: any(e["to"] == "jira-mock" for x in s for e in x["events"]))
    jira = [e for x in seen for e in x["events"] if e["to"] == "jira-mock"]
    assert jira and jira[0]["from"] == "clients" and jira[0]["n"] >= 1
    assert seen[-1]["totals"]["jira-mock"] >= 3 and all(seen[-1]["reachable"][svc] for svc in STATS)  # teleport is optional: not in this stack
    # the UI's own polling must not show up as traffic to the BMC or BCM
    assert not any(e["to"] in ("bmc-farm", "bcm-mock") and e["from"] == "clients" for x in seen for e in x["events"])
    api(base, h, "/api/nodes/cn001/overheat", "POST")
    r = urllib.request.Request(base + "/api/flow", headers={"Authorization": f"Bearer {token}"})
    api(base, h, "/api/nodes/cn001/clear", "POST")
    with urllib.request.urlopen(r, timeout=5) as resp:  # fresh stream starts "from now": nothing replayed
        first = json.loads(resp.readline().decode()[6:])
    assert first["events"] == []


def test_real_requests_and_faults_reach_the_timeline_in_a_real_browser(ui, tmp_path):  # noqa: F811
    """Counters in the real mocks drive the page's Timeline (the animated dots went with the old diagram, ADR 0092); a hidden page closes the feed."""
    pytest.importorskip("playwright")
    from playwright.sync_api import sync_playwright
    base, _h, token = ui
    out = Path(os.environ.get("BENCHCTL_SHOT_DIR", tmp_path))
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1100, "height": 900}, bypass_csp=True)
        errors = []
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.add_init_script("window.__WB_TEST = true; try { localStorage.setItem('workbench-m3d', 'off'); sessionStorage.setItem('workbench-tab', 'nodes'); } catch (e) {}")
        page.goto(login_url(base, token))
        page.wait_for_selector(".node[data-node=cn001]")
        page.click("#it-time")  # the Timeline pane: what the page was told, newest first

        def timeline_has(text):
            hit_jira(4)
            return text in page.text_content("#timeline-feed").lower()
        assert wait_for(lambda: timeline_has("requests to"), timeout=15), "no request reached the Timeline"
        page.screenshot(path=str(out / "timeline-requests.png"))
        # a fault button lands in the Timeline as a fault
        page.click("#it-conn")
        page.click(".node[data-node=cn001]")
        page.click("#nodeacts-fault .btn[data-action=fan-fail]")
        page.click("#it-time")
        assert wait_for(lambda: "fault" in page.text_content("#timeline-feed").lower(), timeout=10), "the fault did not reach the Timeline"
        page.click("#it-conn")
        page.click("#nodeacts-fix .btn[data-action=clear]")
        # a hidden page closes the live feed
        page.evaluate("Object.defineProperty(document, 'hidden', {value: true, configurable: true}); document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_timeout(500)
        assert page.evaluate("flowEs === null")
        assert errors == []
        browser.close()


def test_error_answers_are_counted_by_the_live_mocks_and_reach_the_feed(ui):  # noqa: F811
    """#314: an error answer to a client raises `errors` at /sim/stats and arrives as `err` on the dots feed; probes do not."""
    base, _h, token = ui

    def stats():
        return json.loads(urllib.request.urlopen(f"{JIRA}/sim/stats", timeout=5).read())

    before = stats()
    assert "errors" in before  # the rebuilt mock image carries the counter

    def bad():
        try:
            urllib.request.urlopen(f"{JIRA}/rest/api/2/no-such-resource", timeout=5).read()
        except urllib.error.HTTPError:
            pass
    seen = read_flow(base, token, lambda s: (bad(), any(e.get("err") for x in s for e in x["events"] if e["to"] == "jira-mock"))[1], seconds=12)  # errors made while the stream is open (earlier ones are baseline)
    after = stats()
    assert after["errors"] > before["errors"] and after["requests"] > before["requests"]
    assert any(e.get("err") for x in seen for e in x["events"] if e["to"] == "jira-mock")
    assert seen[-1]["errors"]["jira-mock"] >= 1
