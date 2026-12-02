"""Node states beyond drain/down and a slurmctld outage, on the live min stack (issue 999): FAIL, a maintenance and a plain
reservation, the controller stopped and started. Shared stack: every test puts the cluster back (resume, unreserve, slurmctld up)."""
import os
import subprocess
from pathlib import Path

import pytest
import yaml
from helpers import bring_up, release, wait_for

from benchctl import checks, scenario
from benchctl.scenario import LOGIN, SLURMCTLD, Step

ROOT = Path(__file__).resolve().parents[2]
NODE = "cn003"


def step(do: dict) -> scenario.Outcome:
    return scenario.execute(Step(0, "slurm", do), host=True)


def restore() -> None:
    """Whatever a test did, undone: controller up, reservations gone, the node resumed, the test's jobs cancelled."""
    if not scenario.controller_up():
        step({"slurmctld_start": True})
    step({"unreserve": True})
    checks.run(["docker", "exec", SLURMCTLD, "scontrol", "update", f"nodename={NODE}", "state=resume"])
    jobs = checks.run(["docker", "exec", SLURMCTLD, "squeue", "-h", "-o", "%i %j"]).stdout.split("\n")
    ids = [line.split()[0] for line in jobs if len(line.split()) == 2 and line.split()[1].startswith("wb-")]  # this module's submits
    if ids:
        checks.run(["docker", "exec", SLURMCTLD, "scancel", "--quiet", *ids])


@pytest.fixture(scope="module")
def live():
    os.chdir(ROOT)
    sim = yaml.safe_load((ROOT / "sim.yaml").read_text())
    bring_up(sim)
    assert wait_for(lambda: scenario.node_state(NODE) != "", timeout=40)
    yield sim
    restore()
    release()


@pytest.fixture
def clean(live):
    yield live
    restore()


def test_fail_shows_fail_and_resume_clears_it(clean):
    assert step({"fail": [NODE], "reason": "live test"}).status == "ok"
    assert wait_for(lambda: "fail" in scenario.node_state(NODE), timeout=20), scenario.node_state(NODE)
    assert "fail" in scenario.node_flags(NODE)
    r = checks.run(["docker", "exec", SLURMCTLD, "scontrol", "show", "node", NODE])
    assert "Reason=live test" in r.stdout
    assert step({"resume": [NODE]}).status == "ok"
    assert wait_for(lambda: "fail" not in scenario.node_flags(NODE), timeout=20), scenario.node_flags(NODE)


def test_maintenance_reservation_shows_maint_and_holds_a_pinned_job(clean):
    assert step({"maint": [NODE], "duration": "10m"}).status == "ok"
    assert step({"maint": [NODE], "duration": "10m"}).status == "ok"  # a second one replaces the first: no duplicate-name error
    assert wait_for(lambda: "maint" in scenario.node_flags(NODE), timeout=20), scenario.node_flags(NODE)
    assert "workbench_maint" in checks.run(["docker", "exec", SLURMCTLD, "scontrol", "-o", "show", "reservation"]).stdout
    assert step({"submit": {"node": NODE, "duration": 60}}).status == "ok"
    exp = {"slurm.job_state": {"node": NODE, "state": "PENDING", "reason": "ReqNodeNotAvail"}}  # Slurm 25.11: ReqNodeNotAvail, May be reserved for other job
    _, holds, _ = scenario.expectation(exp)
    assert wait_for(holds, timeout=60), scenario.job_reasons(NODE)
    assert step({"unreserve": True}).status == "ok"
    assert wait_for(lambda: "maint" not in scenario.node_flags(NODE), timeout=20), scenario.node_flags(NODE)
    assert step({"unreserve": True}).status == "ok"  # nothing left to delete is fine


def test_plain_reservation_shows_reserved(clean):
    assert step({"reserve": [NODE], "duration": "10m"}).status == "ok"
    assert wait_for(lambda: "reserved" in scenario.node_flags(NODE), timeout=20), scenario.node_flags(NODE)
    assert step({"unreserve": True}).status == "ok"
    assert wait_for(lambda: "reserved" not in scenario.node_flags(NODE), timeout=20), scenario.node_flags(NODE)


def test_slurmctld_outage_fails_client_commands_then_comes_back(clean):
    assert step({"slurmctld_stop": True}).status == "ok"
    assert not scenario.controller_up()
    r = subprocess.run(["docker", "exec", LOGIN, "squeue"], check=False, capture_output=True, text=True, timeout=60)
    assert r.returncode != 0 and "Unable to contact slurm controller" in r.stderr + r.stdout, (r.stdout, r.stderr)
    assert step({"slurmctld_start": True}).status == "ok"  # waits for scontrol ping
    assert scenario.controller_up()
    assert subprocess.run(["docker", "exec", LOGIN, "squeue"], check=False, capture_output=True, timeout=60).returncode == 0


@pytest.mark.parametrize("name", ["slurm-node-states", "slurmctld-outage"])
def test_the_shipped_scenario_runs_clean_and_leaves_the_cluster_as_it_was(clean, name):
    sc = scenario.load(name, sim=clean)
    rep = scenario.run(sc, say=print)
    assert rep.ok, [o for o in rep.steps + rep.expects if o.status != "ok"]
    assert scenario.controller_up()
    assert "workbench_" not in checks.run(["docker", "exec", SLURMCTLD, "scontrol", "-o", "show", "reservation"]).stdout
