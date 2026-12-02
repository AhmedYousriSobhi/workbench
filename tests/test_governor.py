from governor.core import Governor
from governor.ladder import Ladder
from governor.planner import Group, plan, reversible_first
from governor.signals import GB, Signals, parse_meminfo, parse_psi

CALM = Signals(4 * GB, 0.0, 0.0)


def sig(some=0.0, full=0.0, avail=4 * GB):
    return Signals(int(avail), some, full)


def test_parse_psi_and_meminfo():
    p = parse_psi("some avg10=1.50 avg60=0 avg300=0 total=1\nfull avg10=0.25 avg60=0 avg300=0 total=1\n")
    assert p == {"some": 1.5, "full": 0.25}
    assert parse_meminfo("MemAvailable:    2048 kB\n")["MemAvailable"] == 2048 * 1024


def test_l1_immediate():
    assert Ladder().update(sig(some=12), 0) == 1
    assert Ladder().update(sig(avail=1.5 * GB), 0) == 1


def test_l2_requires_sustain():
    lad = Ladder()
    assert lad.update(sig(some=25), 0) == 1
    assert lad.update(sig(some=25), 9) == 1
    assert lad.update(sig(some=25), 10) == 2


def test_l3_and_l4():
    lad = Ladder()
    lad.update(sig(some=35), 0)
    assert lad.update(sig(some=35), 10) == 3
    assert lad.update(sig(full=6), 11) == 3
    assert lad.update(sig(full=6), 16) == 4
    assert Ladder().update(sig(avail=0.5 * GB), 0) == 4


def test_a_short_stall_does_not_reach_l4_but_a_held_one_does():
    """#286: a JVM start stalls memory for a moment; that is not pressure worth a `docker stop`."""
    lad = Ladder()
    assert lad.update(sig(full=6), 0) == 0
    assert lad.update(sig(full=6), 4) == 0
    assert lad.update(sig(full=1), 5) == 0  # the stall ended before 5 s: the clock starts over
    assert lad.update(sig(full=6), 6) == 0
    assert lad.update(sig(full=6), 11) == 4


def test_l5_when_l4_persists():
    lad = Ladder()
    assert lad.update(sig(avail=0.5 * GB), 0) == 4
    assert lad.update(sig(avail=0.5 * GB), 30) == 5


def test_deescalation_needs_60s_calm_one_step_at_a_time():
    lad = Ladder()
    lad.update(sig(avail=0.5 * GB), 0)  # L4
    assert lad.update(CALM, 20) == 4
    assert lad.update(CALM, 79) == 4
    assert lad.update(CALM, 80) == 3
    assert lad.update(CALM, 139) == 3
    assert lad.update(CALM, 140) == 2


def test_no_flapping_on_brief_calm():
    lad = Ladder()
    lad.update(sig(avail=0.5 * GB), 0)
    lad.update(CALM, 30)
    lad.update(sig(avail=0.5 * GB), 50)  # pressure returns, calm timer resets
    assert lad.update(CALM, 100) == 4


GROUPS = [Group("app", 1), Group("cn1", 4), Group("load", 5), Group("vm", 6, "vm"), Group("k3d", 3)]


def test_plan_lowest_priority_first():
    acts = plan(4, GROUPS)
    stops = [a.target for a in acts if a.verb in ("stop", "save")]
    assert stops == ["vm", "load", "cn1", "k3d"]
    assert [a.verb for a in acts if a.target == "vm"][-1] == "save"
    assert "app" not in {a.target for a in acts}


def test_plan_l5_spares_p0_p1():
    mocks = GROUPS + [Group("mock", 2), Group("gov", 0)]
    targets = {a.target for a in plan(5, mocks) if a.verb == "stop"}
    assert "mock" in targets and "app" not in targets and "gov" not in targets


def test_reversible_before_destructive():
    verbs = [a.verb for a in reversible_first(plan(4, GROUPS))]
    assert verbs.index("stop") > max(i for i, v in enumerate(verbs) if v in ("freeze", "reclaim"))


# --- security watchdog ---------------------------------------------------------------------

class FakeWatchdog:
    def __init__(self, *scans):
        self.scans, self.calls = list(scans), 0

    def scan(self):
        self.calls += 1
        r = self.scans.pop(0)
        if isinstance(r, Exception):
            raise r
        return r


def _gov_with(wd, interval=15.0):
    import json
    import pathlib
    import tempfile

    from governor.core import Governor
    from governor.ladder import Ladder
    from governor.signals import FileSampler

    f = pathlib.Path(tempfile.mkdtemp()) / "s.json"
    f.write_text(json.dumps({"mem_available": 8 * 1024**3, "psi_some": 0, "psi_full": 0}))
    return Governor(FileSampler(f), Ladder(), [], lambda a: None, True, wd, interval)


def test_watchdog_reports_new_then_resolved_once():
    wd = FakeWatchdog(["a: privileged"], ["a: privileged"], [])
    g = _gov_with(wd)
    g.step(0)
    g.step(16)  # same finding: not repeated
    g.step(32)
    assert [x for x in g.audit if "privileged" in x] == ["SECURITY: a: privileged", "RESOLVED: a: privileged"]
    assert g.violations == set()


def test_watchdog_is_rate_limited_and_status_lists_violations():
    wd = FakeWatchdog(["b: no memory limit"], [])
    g = _gov_with(wd, 15)
    g.step(0)
    g.step(5)  # not due yet
    assert wd.calls == 1
    assert g.handle("status", {})["violations"] == ["b: no memory limit"]


def test_watchdog_failure_is_logged_once_and_not_fatal():
    wd = FakeWatchdog(RuntimeError("docker down"), RuntimeError("docker down"))
    g = _gov_with(wd)
    g.step(0)
    g.step(16)
    assert sum("watchdog unavailable" in x for x in g.audit) == 1


def test_watchdog_skipped_under_pressure():
    from governor.core import Governor

    wd = FakeWatchdog(["x: privileged"])
    g = _gov_with(wd)
    g._watch(0, 3)
    assert wd.calls == 0 and isinstance(g, Governor)
    g._watch(0, 2)
    assert wd.calls == 1


def test_limit_drift_and_scan(tmp_path):
    import json
    import subprocess

    from governor.watchdog import Watchdog, limit_drift

    info = [{"Name": "/c1", "Id": "x", "HostConfig": {"Memory": 100}, "Mounts": []}]
    (tmp_path / "memory.max").write_text("max\n")
    assert "differs" in limit_drift(info, lambda c: tmp_path)[0]
    (tmp_path / "memory.max").write_text("100\n")
    assert limit_drift(info, lambda c: tmp_path) == []
    assert limit_drift(info, lambda c: tmp_path / "gone") == []  # invisible cgroup: skipped

    def fake(cmd, timeout=15):
        out = "id1\n" if cmd[1] == "ps" else json.dumps(info)
        return subprocess.CompletedProcess(cmd, 0, out, "")

    assert Watchdog(fake, lambda c: tmp_path).scan() == []


# --- inventory refresh and annotations -----------------------------------------------------

def test_refresh_adds_and_drops_groups_and_acts_on_newcomers_at_current_level(tmp_path):
    from pathlib import Path

    from governor.core import Governor
    from governor.ladder import Ladder
    from governor.planner import Group
    from governor.signals import FileSampler

    sig = tmp_path / "s.json"
    sig.write_text('{"mem_available": 8589934592, "psi_some": 25, "psi_full": 0}')  # L2: refresh allowed
    inv = [[Group("old", 4)]]
    acted = []

    class Ex:
        def __call__(self, a):
            acted.append(str(a))

        def refresh(self, groups, cgroups):
            self.seen = [g.name for g in groups]

    ex = Ex()
    groups = [Group("old", 4), Group("vm1", 6, "vm")]
    g = Governor(FileSampler(sig), Ladder(), groups, ex, False, None, 15,
                 inventory=lambda: (inv[0], {"x": Path("/nonexistent")}), refresh_interval=5)
    g.step(0)
    assert g.step(11) == 2  # 25% PSI held for the sustain window: L2 throttles P4/P5
    inv[0] = [Group("old", 4), Group("fresh", 5)]
    acted.clear()
    g.step(17)
    assert {gr.name for gr in groups} == {"old", "fresh", "vm1"}  # vm survives: it is configured, not found
    assert set(ex.seen) == {"old", "fresh", "vm1"}
    assert any("fresh" in a for a in acted) and not any("old" in a for a in acted)
    inv[0] = [Group("fresh", 5)]
    g.step(23)
    assert "old" not in g.group_names()
    assert any(m == "inventory: - old" for m in g.audit)


def test_executor_refresh_opens_new_and_forgets_removed(tmp_path):
    from governor.executors import Executor
    from governor.memlock import MitigationPath
    from governor.planner import Group

    a, b = tmp_path / "a", tmp_path / "b"
    for d in (a, b):
        d.mkdir()
        (d / "cgroup.freeze").write_text("0")
    path = MitigationPath()
    ex = Executor([Group("a", 4)], {"a": a}, path)
    assert path.has(str(a / "cgroup.freeze"))
    ex.refresh([Group("b", 4)], {"b": b})
    assert path.has(str(b / "cgroup.freeze")) and not path.has(str(a / "cgroup.freeze"))


def test_annotator_posts_in_order_and_survives_failures():
    import time

    from governor.annotate import Annotator

    posted = []

    def post(url, token, body):
        if body["text"] == "boom":
            raise OSError("down")
        posted.append((url, token, body["text"], body["tags"]))

    an = Annotator("http://g", "tok", post)
    for t in ("one", "boom", "two"):
        an.emit(t)
    deadline = time.time() + 5
    while len(posted) < 2 and time.time() < deadline:
        time.sleep(0.05)
    an.close()
    assert [p[2] for p in posted] == ["one", "two"]
    assert posted[0][:2] == ("http://g", "tok") and "workbench" in posted[0][3]
    assert an.failed is False  # recovered after the successful post


def test_annotator_paused_holds_events_until_resumed():
    import time

    from governor.annotate import Annotator

    got = []
    an = Annotator("u", "t", lambda u, t, b: got.append(b["text"]))
    an.paused.set()
    an.emit("held")
    time.sleep(0.8)
    assert got == []
    an.paused.clear()
    deadline = time.time() + 5
    while not got and time.time() < deadline:
        time.sleep(0.05)
    an.close()
    assert got == ["held"]


def test_governor_forwards_audit_to_annotator_and_pauses_at_l3():
    from governor.core import Governor
    from governor.ladder import Ladder
    from governor.planner import Group

    class Rec:
        def __init__(self):
            self.texts = []
            self.paused = threading_event()

        def emit(self, t):
            self.texts.append(t)

    def threading_event():
        import threading
        return threading.Event()

    import json
    import pathlib
    import tempfile

    from governor.signals import FileSampler

    f = pathlib.Path(tempfile.mkdtemp()) / "s.json"
    f.write_text(json.dumps({"mem_available": 1, "psi_some": 0, "psi_full": 0}))
    rec = Rec()
    g = Governor(FileSampler(f), Ladder(), [Group("c", 4)], lambda a: None, True, annotator=rec)
    g.step(0)
    assert any(t.startswith("level L0 -> L") for t in rec.texts)
    assert rec.paused.is_set()  # starved host: annotator paused


def _restd(env):
    return {"Name": "/slurmrestd", "HostConfig": {"Memory": 1}, "Mounts": [],
            "Config": {"Env": ["PATH=/bin", *env]}}


def test_slurmrestd_accepted_options_pass_and_are_listed_as_exception():
    from governor.watchdog import accepted_exceptions, container_violations

    c = _restd(["SLURMRESTD_SECURITY=disable_unshare_sysv,disable_unshare_files"])
    assert container_violations([c]) == []
    assert accepted_exceptions([c]) == ["slurmrestd: slurmrestd skips its unshare steps (ADR 0004)"]
    assert accepted_exceptions([_restd([])]) == []


def test_slurmrestd_extra_options_are_violations():
    from governor.watchdog import container_violations

    for bad in ("disable_user_check", "become_user", "disable_unshare_sysv,disable_unshare_filez"):
        got = container_violations([_restd([f"SLURMRESTD_SECURITY={bad}"])])
        assert any("unaccepted options" in g for g in got), bad
    assert container_violations([{"Name": "/x", "HostConfig": {"Memory": 1}}]) == []  # no Config key at all


def _calm_gov(tmp_path, avail=4 * GB, effector=None, dry_run=False):
    import json

    from governor.signals import FileSampler
    f = tmp_path / "s.json"
    f.write_text(json.dumps({"mem_available": int(avail), "psi_some": 0, "psi_full": 0}))
    g = Governor(FileSampler(f), Ladder(), [], lambda a: None, dry_run, effector=effector)
    g.step(0)
    return g, f


def test_admit_approves_when_calm_and_fits(tmp_path):
    g, _ = _calm_gov(tmp_path)
    assert g.handle("admit", {"budget_mb": 1000})["ok"]
    r = g.handle("admit", {"budget_mb": 3500})  # 4 GB - 3500 MB < 1 GB floor
    assert not r["ok"] and "floor" in r["error"]


def test_admit_refused_under_pressure(tmp_path):
    g, f = _calm_gov(tmp_path)
    import json
    f.write_text(json.dumps({"mem_available": 4 * GB, "psi_some": 25, "psi_full": 0}))
    g.step(1)
    g.step(11)  # L2 needs 10 s of sustained pressure
    assert g.ladder.level >= 2
    r = g.handle("admit", {"budget_mb": 1})
    assert not r["ok"] and "L" in r["error"]
    assert not g.handle("scale", {"group": "compute", "n": 3})["ok"]  # GV-8


def test_scale_and_set_profile_run_effector_only_when_calm(tmp_path):
    import threading
    calls, done = [], threading.Event()

    def eff(args):
        calls.append(args)
        done.set()
        return 0

    g, _ = _calm_gov(tmp_path, effector=eff)
    assert g.handle("scale", {"group": "compute", "n": 3})["started"]
    assert done.wait(5) and calls == [["scale", "3"]]
    assert not g.handle("scale", {"group": "gpu", "n": 1})["ok"]
    done.clear()
    g.handle("set-profile", {"profile": "min"})
    assert done.wait(5) and calls[-1] == ["up", "--profile", "min"]
    import time
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and not any("scale=3: done" in a for a in g.audit):
        time.sleep(0.01)  # the effector signals before the governor thread writes its audit line
    assert any("scale=3: done" in a for a in g.audit)


def test_apply_plan_builds_the_benchctl_selection_command(tmp_path):
    import threading
    calls, done = [], threading.Event()
    g, _ = _calm_gov(tmp_path, effector=lambda a: calls.append(a) or done.set() or 0)
    req = {"cpu_nodes": 2, "gpu_nodes": 3, "gpus_per_node": 4, "parts": ["jira", "bmc"]}
    assert g.handle("apply-plan", req)["started"] and done.wait(5)
    assert calls[0][:7] == ["up", "--cpu-nodes", "2", "--gpu-nodes", "3", "--gpus-per-node", "4"]
    assert calls[0][7:9] == ["--app-mb", "0"]
    assert "--with" in calls[0] and calls[0][calls[0].index("jira") - 1] == "--with" and calls[0][calls[0].index("teleport") - 1] == "--without"


def test_scale_dry_run_does_not_execute(tmp_path):
    g, _ = _calm_gov(tmp_path, effector=lambda a: 1 / 0, dry_run=True)
    assert g.handle("scale", {"group": "compute", "n": 2}) == {"ok": True, "dry_run": True}


def test_control_validates_admit():
    from governor.control import dispatch
    assert not dispatch(b'{"cmd":"admit","budget_mb":"x"}', lambda c, r: {"ok": True}, set)["ok"]


def test_metrics_text_and_endpoint(tmp_path):
    import urllib.error
    import urllib.request

    from governor import metrics

    g, _ = _calm_gov(tmp_path)
    g.handle("admit", {"budget_mb": 100})
    g.handle("admit", {"budget_mb": 99999})
    g.step(1)
    text = g.metrics.decode()
    assert "workbench_governor_level 0" in text
    assert f"workbench_host_mem_available_bytes {4 * GB}" in text
    assert 'workbench_governor_admit_total{result="ok"} 1' in text
    assert 'workbench_governor_admit_total{result="refused"} 1' in text
    srv = metrics.serve("127.0.0.1:0", g)
    try:
        port = srv.server_address[1]
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/metrics", timeout=5) as r:
            assert r.status == 200 and b"workbench_governor_level" in r.read()
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/other", timeout=5)
            raise AssertionError("expected 404")
        except urllib.error.HTTPError as e:
            assert e.code == 404
    finally:
        srv.shutdown()


def test_node_state_runs_benchctl_set_node(tmp_path):
    import threading
    calls, done = [], threading.Event()
    g, _ = _calm_gov(tmp_path, effector=lambda a: calls.append(a) or done.set() or 0)
    assert g.handle("node-state", {"node": "cn003", "state": "down"})["started"] and done.wait(5)
    for _ in range(100):  # the effector returns before the governor records the result
        if any("node-state=cn003:down: done" in a for a in g.audit):
            break
        threading.Event().wait(0.02)
    assert calls == [["set", "node", "cn003", "down"]] and any("node-state=cn003:down: done" in a for a in g.audit)


def test_submit_job_runs_benchctl_submit(tmp_path):
    import threading
    calls, done = [], threading.Event()
    g, _ = _calm_gov(tmp_path, effector=lambda a: calls.append(a) or done.set() or 0)
    assert g.handle("submit-job", {"node": "gpu001", "gpus": 2, "duration": 300, "user": "bob"})["started"] and done.wait(5)
    assert calls == [["submit", "gpu001", "--gpus", "2", "--duration", "300", "--user", "bob"]]


def test_submit_job_passes_the_work_only_when_asked(tmp_path):  # issue 233
    import threading
    calls, done = [], threading.Event()
    g, _ = _calm_gov(tmp_path, effector=lambda a: calls.append(a) or (len(calls) == 1 and done.set()) or 0)
    assert g.handle("submit-job", {"node": "cn001", "gpus": 0, "duration": 60, "work": "stress"})["started"] and done.wait(5)
    assert calls[0] == ["submit", "cn001", "--gpus", "0", "--duration", "60", "--work", "stress"]


def test_apply_plan_passes_the_bmc_nodes_to_benchctl(tmp_path):
    import threading
    calls, done = [], threading.Event()
    g, _ = _calm_gov(tmp_path, effector=lambda a: calls.append(a) or done.set() or 0)
    req = {"cpu_nodes": 2, "gpu_nodes": 1, "gpus_per_node": 4, "parts": ["bmc"], "bmc_nodes": ["cn001", "gpu001"]}
    assert g.handle("apply-plan", req)["started"] and done.wait(5)
    assert calls[0][-2:] == ["--bmc-nodes", "cn001,gpu001"]


def test_two_identical_changes_leave_different_lines_so_the_page_sees_the_second_finish(tmp_path):
    """The page waits for a done line it has not seen; the same apply twice used to write the same line twice (#202)."""
    import time as _t

    results = iter([0, 1])
    g, _ = _calm_gov(tmp_path, effector=lambda args: next(results))
    for n in (1, 2):
        assert g.handle("scale", {"group": "compute", "n": 3})["started"]
        deadline = _t.time() + 5
        while _t.time() < deadline and len([a for a in g.audit if a.startswith("scale=3:")]) < n:
            _t.sleep(0.02)
    ends = [a for a in g.audit if a.startswith("scale=3:")]
    assert len(ends) == 2 and len(set(ends)) == 2 and ": done (#1 " in ends[0] and ": FAILED (exit 1) (#2 " in ends[1]


def test_status_lists_the_compose_services_of_the_governed_containers(tmp_path):
    g, _ = _calm_gov(tmp_path)
    g.groups[:] = [Group("workbench-cn001-1", 4, service="cn001"), Group("vm1", 5, "vm")]
    assert g.handle("status", {})["services"] == ["cn001"]


def test_overlapping_changes_run_one_at_a_time(tmp_path):
    """Two `benchctl up` at once rewrite the same generated files; a second change waits for the first (#341)."""
    import threading
    import time as _t

    active, peak, finished = [0], [0], threading.Semaphore(0)
    guard = threading.Lock()

    def effector(args):
        with guard:
            active[0] += 1
            peak[0] = max(peak[0], active[0])
        _t.sleep(0.15)
        with guard:
            active[0] -= 1
        finished.release()
        return 0

    g, _ = _calm_gov(tmp_path, effector=effector)
    assert g.handle("scale", {"group": "compute", "n": 2})["started"]
    assert g.handle("scale", {"group": "compute", "n": 3})["started"]
    assert finished.acquire(timeout=5) and finished.acquire(timeout=5)
    assert peak[0] == 1


def test_a_change_that_raises_is_recorded_as_failed_with_its_tag(tmp_path):
    def boom(args):
        raise OSError("docker is gone")

    g, _ = _calm_gov(tmp_path, effector=boom)
    g.handle("scale", {"group": "compute", "n": 2})
    import time as _t
    deadline = _t.time() + 5
    while _t.time() < deadline and not any(a.startswith("FAILED scale=2") for a in g.audit):
        _t.sleep(0.02)
    assert any(a.startswith("FAILED scale=2: docker is gone (#1 ") for a in g.audit)


def test_slurm_step_runs_the_matching_benchctl_command(tmp_path):
    import threading
    for req, want in (({"name": "slurmd-restart", "node": "cn001"}, ["set", "slurmd", "cn001", "restart"]),
                      ({"name": "slurmd-stop", "node": "cn001"}, ["set", "slurmd", "cn001", "stop"]),
                      ({"name": "slurmctld-restart"}, ["set", "slurmctld", "restart"]),
                      ({"name": "cancel-jobs"}, ["remove", "jobs"])):
        calls, done = [], threading.Event()
        g, _ = _calm_gov(tmp_path, effector=lambda a, calls=calls, done=done: calls.append(a) or done.set() or 0)
        assert g.handle("slurm-step", req)["started"] and done.wait(5)
        assert calls == [want]


def test_k8s_step_runs_benchctl_set_k8s_step_with_one_json_argument_and_only_when_calm(tmp_path):
    import threading
    calls, done = [], threading.Event()
    g, _ = _calm_gov(tmp_path, effector=lambda a: calls.append(a) or done.set() or 0)
    do = {"down": ["kcn001"]}
    assert g.handle("k8s-step", {"do": do})["started"] and done.wait(5)
    assert calls == [["set", "k8s-step", '{"down": ["kcn001"]}']]  # one argv element: no shell, no free text
    assert any("k8s-step=down" in a for a in g.audit)
    g.ladder.level = 2
    refused = g.handle("k8s-step", {"do": do})
    assert refused["ok"] is False and "refused at L2" in refused["error"]


def test_slurm_trace_is_read_only_and_needs_a_tracer(tmp_path):
    g, _ = _calm_gov(tmp_path)
    assert g.handle("slurm-trace", {"nodes": [], "since": 1.0})["ok"] is False
    g.tracer = lambda nodes, since: {"jobs": ["(no jobs)"], "nodes": {}, "logs": {}, "asked": [nodes, since]}
    assert g.handle("slurm-trace", {"nodes": ["cn001"], "since": 5})["trace"]["asked"] == [["cn001"], 5.0]
    g.tracer = lambda nodes, since: 1 / 0
    assert "trace failed" in g.handle("slurm-trace", {"nodes": [], "since": 1})["error"]


def test_slurm_stats_is_read_only_needs_a_statser_and_pauses_under_pressure(tmp_path):
    g, _ = _calm_gov(tmp_path)
    assert g.handle("slurm-stats", {})["ok"] is False
    g.statser = lambda: {"rpcs": 7}
    assert g.handle("slurm-stats", {}) == {"ok": True, "stats": {"rpcs": 7}}
    g.ladder.level = 3
    assert "paused" in g.handle("slurm-stats", {})["error"]
    g.ladder.level = 0
    g.statser = lambda: 1 / 0
    assert "slurm stats failed" in g.handle("slurm-stats", {})["error"]


def test_wire_capture_needs_a_capturer_refuses_a_dry_run_and_runs_at_l0_l1_only(tmp_path):
    from governor.capture import Capture
    g, _ = _calm_gov(tmp_path)
    assert "no capture without --workdir" in g.handle("capture-start", {"node": "cn001"})["error"]
    spawned = []

    class P:
        stdout, stderr = iter(()), None

        def terminate(self):
            pass

        def wait(self):
            return 0
    g.capture = Capture(lambda node, s: spawned.append(node) or P(), lambda: g.ladder.level, g._record)
    g.dry_run = True
    assert "dry run" in g.handle("capture-start", {"node": "cn001"})["error"] and not spawned
    g.dry_run = False
    g.ladder.level = 2
    assert "memory pressure" in g.handle("capture-start", {"node": "cn001"})["error"] and not spawned
    g.ladder.level = 1
    assert g.handle("capture-start", {"node": "cn001"})["ok"] is True and spawned == ["cn001"]
    assert g.handle("capture-read", {"since": 0})["class"] == "P5"
    assert g.handle("capture-stop", {})["ok"] is True
    assert any("capture start cn001" in a for a in g.audit)  # recorded in the audit log like every action


def test_refresh_jira_licence_runs_the_benchctl_refresh(tmp_path):
    import threading
    calls, done = [], threading.Event()
    g, _ = _calm_gov(tmp_path, effector=lambda a: calls.append(a) or done.set() or 0)
    assert g.handle("refresh-jira-licence", {})["started"] and done.wait(5)
    assert calls[-1] == ["refresh", "jira-real-licence"]


def test_status_answers_while_a_plan_with_slow_actions_runs(tmp_path):
    """A container stop takes up to 20 s; the page asks `status` every second and must not see the governor as gone (#342)."""
    import json
    import threading
    import time as _t

    from governor.signals import FileSampler
    f = tmp_path / "s.json"
    f.write_text(json.dumps({"mem_available": 4 * GB, "psi_some": 0, "psi_full": 0}))
    in_action, release = threading.Event(), threading.Event()

    def slow(a):
        in_action.set()
        release.wait(10)

    g = Governor(FileSampler(f), Ladder(), [Group("c1", 2), Group("c2", 2)], slow, dry_run=False)
    g.step(0)
    f.write_text(json.dumps({"mem_available": 1 * GB, "psi_some": 80, "psi_full": 40}))  # pressure: a plan follows
    t = threading.Thread(target=lambda: [g.step(x) for x in (1, 10, 20, 30, 40, 50)], daemon=True)
    t.start()
    try:
        assert in_action.wait(5), "no action started"
        t0 = _t.monotonic()
        st = g.handle("status", {})
        assert st["ok"] and _t.monotonic() - t0 < 1  # answered while an action is still running
        assert any("level L0" in line for line in st["audit"])
        t0 = _t.monotonic()
        assert g.handle("admit", {"budget_mb": 10})["ok"] in (True, False) and _t.monotonic() - t0 < 1
    finally:
        release.set()
        t.join(10)


def test_a_change_reports_a_job_id_and_its_stages_in_status(tmp_path):
    """Issue 519: the page reads status.change for its own job; log wording is not consulted."""
    import json
    import threading
    release, seen = threading.Event(), threading.Event()

    def streamer(args, on_line):
        on_line("starting something noisy")  # ordinary output is ignored
        on_line('@stage {"plan": ["Build images", "Nodes"]}')
        on_line('@stage {"stage": "Build images", "state": "running"}')
        on_line('@stage {"stage": "Build images", "state": "done"}')
        on_line('@stage {"stage": "Nodes", "state": "running"}')
        on_line("@stage not json")  # a bad line is dropped, not fatal
        seen.set()
        release.wait(5)
        return 1  # the change then fails while Nodes is still running

    g, _ = _calm_gov(tmp_path, effector=lambda a: 0)
    g.streamer = streamer
    r = g.handle("scale", {"group": "compute", "n": 2})
    assert r["started"] and r["job"] == 1
    assert seen.wait(5)
    ch = g.handle("status", {})["change"]
    assert ch["job"] == 1 and ch["state"] == "running"
    assert [(s["name"], s["state"]) for s in ch["stages"]] == [("Build images", "done"), ("Nodes", "running")]
    json.dumps(ch)  # status must serialise
    release.set()
    for _ in range(100):
        if g.change["state"] != "running":
            break
        threading.Event().wait(0.05)
    ch = g.handle("status", {})["change"]
    assert ch["state"] == "failed" and ch["stages"][1]["state"] == "failed" and ch["stages"][0]["state"] == "done"
    assert ch["finished"] is not None and g.audit[-1].endswith(")") and "FAILED (exit 1)" in g.audit[-1]


def test_status_has_no_change_before_one_runs(tmp_path):
    g, _ = _calm_gov(tmp_path)
    assert g.handle("status", {})["change"] is None


def test_netem_is_root_service_only_bounded_and_l0_l1(tmp_path):
    """Issue 478, ADR 0056: no netemer (user mode, or no root) refuses with the install script; a dry run refuses; set only at L0-L1; clear always."""
    from governor import control
    from governor.netem import USER_MODE_MSG
    g, _ = _calm_gov(tmp_path)
    r = control.dispatch(b'{"cmd":"netem-set","node":"cn001","delay_ms":10,"ttl_s":5}', g.handle, g.group_names)
    assert r == {"ok": False, "error": USER_MODE_MSG} and "install-governor.sh" in USER_MODE_MSG
    assert g.handle("status", {})["netem"] is None
    calls = []
    g.netem = __import__("governor.netem", fromlist=["Netem"]).Netem(lambda c: calls.append(c) or (1, "", "x"), lambda: g.ladder.level, g._record)
    g.dry_run = True
    assert "dry run" in g.handle("netem-set", {"node": "cn001", "delay_ms": 10, "ttl_s": 5})["error"] and not calls
    g.dry_run = False
    g.ladder.level = 2
    assert "L0-L1" in g.handle("netem-set", {"node": "cn001", "delay_ms": 10, "ttl_s": 5})["error"] and not calls
    assert g.handle("netem-clear", {})["ok"] is True  # clearing is allowed under pressure
    assert g.handle("status", {})["netem"] == []


def test_ticket_bot_verbs_validate_and_run(tmp_path):
    import json as _json
    import threading

    from governor import control
    g, _ = _calm_gov(tmp_path)
    assert g.handle("ticket-bot-get", {})["ok"] is False                       # no workdir
    g.reader = lambda argv: '{"every": 30}'
    assert g.handle("ticket-bot-get", {}) == {"ok": True, "settings": {"every": 30}}
    g.reader = lambda argv: "not json"
    assert "failed" in g.handle("ticket-bot-get", {})["error"]

    def ask(req):
        return control.dispatch(_json.dumps(req).encode(), g.handle, lambda: set())
    for bad in ({}, {"every": 5}, {"every": "10"}, {"ignore": 2}, {"reopen": True}, {"every": 10, "resolve": 1e9}):
        assert ask({"cmd": "ticket-bot-set", **bad})["ok"] is False, bad
    calls, done = [], threading.Event()
    g.effector = lambda a: calls.append(a) or done.set() or 0
    assert ask({"cmd": "ticket-bot-set", "every": 10, "resolve": 30, "ignore": 0.5})["ok"] is True
    assert done.wait(5) and calls == [["set", "ticket-bot", "--every", "10", "--resolve", "30", "--ignore", "0.5"]]


def test_a_queued_change_does_not_hide_the_running_one(tmp_path):
    """#986: a second change waits behind the first (#341); status keeps showing the first as `change` and lists both in `changes`."""
    import threading
    release, started = threading.Event(), threading.Event()

    def streamer(args, on_line):
        if args == ["scale", "2"]:
            on_line('@stage {"plan": ["Nodes"]}')
            on_line('@stage {"stage": "Nodes", "state": "running"}')
            started.set()
            release.wait(5)
        return 0

    g, _ = _calm_gov(tmp_path, effector=lambda a: 0)
    g.streamer = streamer
    assert g.handle("scale", {"group": "compute", "n": 2})["job"] == 1 and started.wait(5)
    assert g.handle("node-state", {"node": "cn001", "state": "on"})["job"] == 2
    st = g.handle("status", {})
    assert st["change"]["job"] == 1 and st["change"]["state"] == "running" and st["change"]["stages"][0]["state"] == "running"
    assert [(c["job"], c["state"]) for c in st["changes"]] == [(1, "running"), (2, "queued")]
    assert st["changes"][1]["started"] is None
    assert g._change_busy()  # what lab-run and lab-validate check before they start
    release.set()
    for _ in range(100):
        if [c["state"] for c in g.handle("status", {})["changes"]] == ["done", "done"]:
            break
        threading.Event().wait(0.05)
    st = g.handle("status", {})
    assert [(c["job"], c["state"]) for c in st["changes"]] == [(1, "done"), (2, "done")]
    assert st["change"]["job"] == 2 and st["changes"][1]["started"] is not None and not g._change_busy()


def test_status_keeps_the_last_ten_finished_changes(tmp_path):
    from governor import core

    g, _ = _calm_gov(tmp_path, effector=lambda a: 0)
    for i in range(core.JOBS_KEPT + 5):
        g.jobs[i + 1] = {"job": i + 1, "label": "x", "state": "done", "stages": [], "started": 0, "finished": 1}
    g._changes = core.JOBS_KEPT + 5
    g.handle("node-state", {"node": "cn001", "state": "on"})
    jobs = [c["job"] for c in g.handle("status", {})["changes"]]
    assert len(jobs) <= core.JOBS_KEPT + 1 and jobs[-1] == core.JOBS_KEPT + 6
