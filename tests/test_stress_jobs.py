"""Bounded stress-ng jobs instead of sleep (issue 233): opt-in, bounded in time, CPU and memory, the default unchanged.

The job script is plain sh, so these tests run it with a stand-in `stress-ng` and a fake cgroup folder: no node, no Docker."""
import importlib.util
import json
import random
import subprocess
import sys
from pathlib import Path

import pytest
import yaml
from typer.testing import CliRunner

from benchctl import cli, memory, workload
from benchctl.compose import JOB_MB, SLURMD_MB
from governor import control

ROOT = Path(__file__).resolve().parent.parent
SIM = yaml.safe_load((ROOT / "sim.yaml").read_text())
runner = CliRunner()
MB = 1048576


def user_sim():
    spec = importlib.util.spec_from_file_location("user_sim", ROOT / "images/login/user_sim.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


us = user_sim()


@pytest.fixture
def node(tmp_path):
    """A fake node: `stress-ng` that records its arguments and charges its --vm-bytes to the fake cgroup, as the real one would."""
    bin_ = tmp_path / "bin"
    bin_.mkdir()
    cg = tmp_path / "cg"
    cg.mkdir()
    (cg / "memory.max").write_text(f"{(SLURMD_MB + JOB_MB) * MB}\n")
    (cg / "memory.current").write_text(f"{20 * MB}\n")
    (bin_ / "stress-ng").write_text(
        '#!/bin/sh\necho "$*" >> "$CALLS"\n'
        'b=$(echo "$*" | sed -n "s/.*--vm-bytes \\([0-9]*\\)M.*/\\1/p")\n'
        '[ -n "$b" ] && echo $(( $(cat "$CG/memory.current") + b * 1048576 )) > "$CG/memory.current"\nexit 0\n')
    (bin_ / "stress-ng").chmod(0o755)
    env = {"PATH": f"{bin_}:/usr/bin:/bin", "CALLS": str(tmp_path / "calls"), "CG": str(cg)}
    return {"cg": cg, "env": env, "calls": tmp_path / "calls", "tmp": tmp_path}


def run_job(script: str, env: dict) -> int:
    return subprocess.run(["/bin/sh", "-c", script], env=env, capture_output=True, text=True, timeout=10, check=False).returncode


def vm_mb(call: str) -> int:
    return int(call.split("--vm-bytes ")[1].split("M")[0]) if "--vm-bytes" in call else 0


def test_sleep_stays_the_default_everywhere():
    assert workload.jobs_settings(SIM)["work"] == "sleep" and workload.work_of(SIM, None) == "sleep"
    assert "'--wrap=sleep 120'" in workload.command(SIM, "cn001", duration=120)[-1]
    assert "--work" not in workload.load_on(SIM)[2]
    a, b = random.Random(7), random.Random(7)  # the stress option must not change the arrivals or the sleep jobs
    for _ in range(40):
        assert us.plan(a, {"alice": "", "bob": ""}, 8, 120) == us.plan(b, {"alice": "", "bob": ""}, 8, 120, work="sleep")
    assert us.job_wrap(100) == "sleep 100" and us.job_wrap(100, fails=True) == "sleep 25; exit 1"


def test_a_stress_job_is_bounded_in_time_cpu_and_memory():
    w = us.stress_wrap(300, cpus=8, mem_mb=32, cpu_load=25, cpu_workers=2)
    assert "--timeout 300s" in w and "--cpu 2 --cpu-load 25" in w and "m=32;" in w and "--vm-hang 0" in w
    # a job starts in a directory the user may not write (sbatch from /): stress-ng aborts unless its temp path is writable (live run 2026-12-02)
    assert '--temp-path "${TMPDIR:-/tmp}"' in w
    assert "--oomable" in w and "oom_score_adj" in w and "else sleep 300; fi" in w  # no stress-ng: the job still runs
    assert "--cpu 1 " in us.stress_wrap(60, cpus=1, cpu_workers=4)  # never more workers than the job's CPUs
    fail = us.job_wrap(400, fails=True, work="stress")
    assert "--timeout 100s" in fail and fail.endswith("; exit 1") and us.job_wrap(400, work="stress").endswith("; exit 0")
    cmd = us.plan(random.Random(3), {"alice": ""}, 8, 120, work="stress", stress={"mem_mb": 16, "cpu_load": 10, "cpu_workers": 1})[0]
    wrap = next(a for a in cmd if a.startswith("--wrap="))
    seconds = int(wrap.split("--timeout ")[1].split("s")[0])
    minutes = int(next(a for a in cmd if a.startswith("--time=")).split("=")[1])
    assert seconds < minutes * 60 and "m=16;" in wrap and "--cpu-load 10" in wrap  # stress-ng ends before Slurm's limit


def test_the_job_script_runs_stress_ng_and_cuts_memory_to_the_nodes_free_room(node):
    w = lambda **kw: us.stress_wrap(30, cpus=2, cgroup=str(node["cg"]), **kw)
    assert run_job(w(mem_mb=32), node["env"]) == 0
    assert vm_mb(node["calls"].read_text().splitlines()[-1]) == 32  # 188 MB limit, 20 used: (168 - 32) / 4 = 34 >= 32
    (node["cg"] / "memory.current").write_text(f"{150 * MB}\n")
    run_job(w(mem_mb=32), node["env"])
    assert vm_mb(node["calls"].read_text().splitlines()[-1]) == 0  # (38 - 32) / 4 = 1 MB: CPU only, no memory worker
    (node["cg"] / "memory.current").write_text(f"{100 * MB}\n")
    run_job(w(mem_mb=32), node["env"])
    assert vm_mb(node["calls"].read_text().splitlines()[-1]) == 14  # (88 - 32) / 4
    (node["cg"] / "memory.max").write_text("max\n")
    run_job(w(mem_mb=24), node["env"])
    assert vm_mb(node["calls"].read_text().splitlines()[-1]) == 24  # no container limit to read: the static bound alone
    assert run_job(us.job_wrap(30, fails=True, work="stress", stress={"mem_mb": 8}), node["env"]) == 1


def test_jobs_sharing_a_node_never_fill_it(node):
    """However many stress jobs start on one node, together they stay inside its job room and leave RESERVE_MB free (the ladder's
    side: a node never reaches its limit, so no OOM and no reclaim stall from the jobs)."""
    for _ in range(40):
        run_job(us.stress_wrap(30, cgroup=str(node["cg"]), mem_mb=1024), node["env"])
    used = int((node["cg"] / "memory.current").read_text())
    assert used <= (SLURMD_MB + JOB_MB - us.RESERVE_MB) * MB
    assert sum(vm_mb(c) for c in node["calls"].read_text().splitlines()) <= JOB_MB


def test_without_stress_ng_the_job_sleeps_and_keeps_its_exit_code(tmp_path):
    bin_ = tmp_path / "bin"
    bin_.mkdir()
    (bin_ / "sleep").write_text(f'#!/bin/sh\necho "$1" > {tmp_path}/slept\n')
    (bin_ / "sleep").chmod(0o755)
    env = {"PATH": str(bin_)}  # no stress-ng: an image built before issue 233
    assert run_job(us.job_wrap(80, work="stress"), env) == 0 and (tmp_path / "slept").read_text().strip() == "80"
    assert run_job(us.job_wrap(80, fails=True, work="stress"), env) == 1 and (tmp_path / "slept").read_text().strip() == "20"


def test_memory_per_job_is_a_quarter_of_the_node_job_room_at_most():
    assert workload.stress_bounds(SIM) == {"mem_mb": 32, "cpu_load": 25, "cpu_workers": 1}
    small = {**SIM, "compute": {**SIM["compute"], "job_memory_mb": 64}}
    assert workload.stress_bounds(small)["mem_mb"] == 16 and workload.stress_bounds(small, ("gpu",))["mem_mb"] == 32
    assert workload.stress_bounds({**SIM, "compute": {**SIM["compute"], "job_memory_mb": 0}})["mem_mb"] == 0
    # what stress jobs may hold is inside the node's job room, which the declared per-node cost already counts (G2)
    assert JOB_MB + SLURMD_MB <= memory.PER_NODE_MB["slurmd"]
    with pytest.raises(workload.WorkloadError, match="job_memory_mb"):
        workload.stress_bounds({**SIM, "compute": {**SIM["compute"], "job_memory_mb": -1}})


@pytest.mark.parametrize("jobs,msg", [({"work": "burn"}, "jobs.work"), ({"mem": 1}, "unknown key"), ({"mem_mb": 4096}, "jobs.mem_mb"),
                                      ({"cpu_load": 0}, "jobs.cpu_load"), ({"cpu_workers": True}, "jobs.cpu_workers"), ("stress", "mapping")])
def test_bad_jobs_settings_are_refused_with_one_message(jobs, msg):
    with pytest.raises(workload.WorkloadError, match=msg):
        workload.jobs_settings({**SIM, "jobs": jobs})


def test_the_flag_wins_over_sim_yaml_and_sim_yaml_can_turn_stress_on():
    on = {**SIM, "jobs": {"work": "stress", "mem_mb": 20, "cpu_load": 40}}
    assert workload.work_of(on, None) == "stress" and workload.work_of(on, "sleep") == "sleep"
    assert "stress-ng" in workload.command(on, "cn001", duration=60)[-1] and "stress-ng" not in workload.command(on, "cn001", work="sleep")[-1]
    with pytest.raises(workload.WorkloadError, match="unknown work"):
        workload.work_of(SIM, "burn")
    start = workload.load_on(on)[2]
    assert start[start.index("--work") + 1] == "stress" and start[start.index("--stress-mb") + 1] == "20"
    assert start[start.index("--stress-load") + 1] == "40" and start[start.index("--stress-workers") + 1] == "1"


def test_submit_with_stress_runs_stress_ng_on_the_node_for_the_duration(monkeypatch):
    line = workload.command(SIM, "gpu001", gpus=2, duration=600, cpus=4, work="stress")[-1]
    assert "--timeout 600s" in line and "--gres=gpu:2" in line and "--time=11" in line and "--nodelist=gpu001" in line
    ran = []
    monkeypatch.setattr(cli.stack, "_run", lambda cmd: ran.append(cmd) or type("R", (), {"returncode": 0, "stdout": "42\n", "stderr": ""})())
    out = runner.invoke(cli.app, ["submit", "cn001", "--duration", "60", "--work", "stress"])
    assert out.exit_code == 0 and "job 42 submitted for 60 s (stress-ng)" in out.output and "stress-ng" in ran[-1][-1]
    bad = runner.invoke(cli.app, ["submit", "cn001", "--work", "burn"])
    assert bad.exit_code == 1 and "unknown work" in bad.output


def test_load_on_with_stress_says_the_bounds(monkeypatch):
    ran = []
    monkeypatch.setattr(cli.stack, "_run", lambda cmd: ran.append(cmd) or type("R", (), {"returncode": 0, "stdout": "", "stderr": ""})())
    out = runner.invoke(cli.app, ["load", "on", "--work", "stress"])
    assert out.exit_code == 0 and "jobs run stress-ng: each up to 32 MB" in out.output and "--work" in ran[2]
    plain = runner.invoke(cli.app, ["load", "on"])
    assert plain.exit_code == 0 and "stress-ng" not in plain.output


def test_the_simulator_passes_its_stress_bounds_to_every_job_and_still_pauses_at_l1(tmp_path, monkeypatch):
    """The governor's L1 flag stops stress arrivals as it stops sleep ones (#476); every job submitted carries the bounds given."""
    mod = user_sim()
    flag = tmp_path / "arrivals.paused"
    monkeypatch.setattr(mod, "PAUSED", str(flag))
    monkeypatch.setattr(sys, "argv", ["user-sim", "--seed", "1", "--work", "stress", "--stress-mb", "12", "--stress-load", "15"])
    wraps, paused = [], []

    def fake_run(*cmd):
        if "sbatch" in cmd:
            paused.append(flag.exists())
            wraps.append(next(a for a in cmd if a.startswith("--wrap=")))
        return "0"
    ticks = {"n": 0}

    def fake_sleep(_):
        ticks["n"] += 1
        if ticks["n"] == 6:
            flag.unlink()
        if ticks["n"] > 10:
            raise KeyboardInterrupt
    monkeypatch.setattr(mod, "run", fake_run)
    monkeypatch.setattr(mod.time, "sleep", fake_sleep)
    flag.touch()
    with pytest.raises(KeyboardInterrupt):
        mod.main()
    assert len(wraps) == 5 and not any(paused)
    assert all("stress-ng" in w and "m=12;" in w and "--cpu-load 15" in w for w in wraps)


def test_the_governor_takes_only_a_known_work_for_submit_job():
    d = lambda r: control.dispatch(json.dumps(r).encode(), lambda c, q: {"ok": True}, lambda: {"compute"})
    base = {"cmd": "submit-job", "node": "cn001", "gpus": 0, "duration": 60}
    assert d(base) == {"ok": True} and d({**base, "work": "stress"}) == {"ok": True} and d({**base, "work": "sleep"}) == {"ok": True}
    for bad in ("burn", "stress; rm -rf /", 1, True, ["stress"], ""):
        res = d({**base, "work": bad})
        assert res["ok"] is False and "work: sleep|stress" in res["error"]
