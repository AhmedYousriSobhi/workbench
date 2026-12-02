"""Node states beyond drain/down and a slurmctld outage (issue 999): FAIL, maintenance and plain reservations, controller stop/start.

Hermetic: every docker call goes to a recording runner; nothing reaches a cluster.
"""
from pathlib import Path

import pytest
import yaml

from benchctl import scenario
from benchctl.scenario import SLURMCTLD, Step

SIM = yaml.safe_load(Path("sim.yaml").read_text())


class CP:
    def __init__(self, out="", code=0, err=""):
        self.stdout, self.returncode, self.stderr = out, code, err


def recorder(answer=lambda cmd: CP()):
    calls = []

    def run(cmd):
        calls.append(cmd)
        return answer(cmd)
    return calls, run


def apply(do, answer=lambda cmd: CP(), host=True, **kw):
    calls, run = recorder(answer)
    return scenario.execute(Step(0, "slurm", do), runner=run, poster=lambda u, b: None, host=host, sim=SIM, **kw), calls


def test_fail_sets_the_slurm_fail_state_with_a_reason():
    o, calls = apply({"fail": ["cn001", "cn002"], "reason": "bad DIMM"})
    assert o.status == "ok"
    assert calls == [["docker", "exec", SLURMCTLD, "scontrol", "update", f"nodename={n}", "state=fail", "reason=bad DIMM"] for n in ("cn001", "cn002")]


def test_maint_replaces_its_own_reservation_and_creates_it_with_maint_flags():
    o, calls = apply({"maint": ["cn001", "cn002"], "duration": "90s"})
    assert o.status == "ok"
    assert calls[0] == ["docker", "exec", SLURMCTLD, "scontrol", "delete", "reservationname=workbench_maint"]
    assert calls[-1] == ["docker", "exec", SLURMCTLD, "scontrol", "create", "reservation", "reservationname=workbench_maint", "starttime=now",
                         "duration=2", "users=root", "flags=maint,ignore_jobs", "nodes=cn001,cn002"]  # 90 s rounds up to 2 minutes
    assert not any("workbench_resv" in " ".join(c) for c in calls)


def test_reserve_is_a_plain_reservation_of_an_hour_by_default():
    _, calls = apply({"reserve": ["cn003"]})
    assert calls[-1][-4:] == ["duration=60", "users=root", "flags=ignore_jobs", "nodes=cn003"]
    assert "reservationname=workbench_resv" in calls[-1]


def test_unreserve_deletes_both_and_a_missing_one_is_fine():
    def answer(cmd):
        if "delete" in cmd:
            return CP(code=1, err="some wording")
        return CP("ReservationName=other StartTime=now\n")  # the show: neither of ours is left
    o, calls = apply({"unreserve": True}, answer)
    assert o.status == "ok"
    assert [c[-1] for c in calls if "delete" in c] == ["reservationname=workbench_maint", "reservationname=workbench_resv"]


def test_a_first_maint_on_a_cluster_with_no_reservation_works():
    def answer(cmd):  # the delete fails and the listing may exit 1 with "No reservations in the system"
        if "delete" in cmd:
            return CP(code=1, err="Error deleting the reservation: Invalid reservation name")
        if "show" in cmd:
            return CP("No reservations in the system\n", 1)
        return CP()
    o, calls = apply({"maint": ["cn001"]}, answer)
    assert o.status == "ok" and "create" in calls[-1]


def test_an_unreachable_controller_is_not_taken_for_no_reservation():
    o, _ = apply({"unreserve": True}, lambda cmd: CP(code=1, err="Unable to contact slurm controller (connect failure)"))
    assert o.status == "failed" and "Unable to contact" in o.detail


def test_unreserve_fails_when_the_reservation_is_still_there():
    def answer(cmd):
        if "delete" in cmd:
            return CP(code=1, err="Reservation busy")
        return CP("ReservationName=workbench_maint StartTime=now\n")
    o, _ = apply({"unreserve": True}, answer)
    assert o.status == "failed" and "Reservation busy" in o.detail


def test_a_failed_create_fails_the_step():
    o, _ = apply({"maint": ["cn001"]}, lambda cmd: CP(code=1, err="Requested nodes are busy") if "create" in cmd else CP())
    assert o.status == "failed" and "busy" in o.detail


def test_slurmctld_stop_stops_the_container_and_start_waits_for_ping():
    o, calls = apply({"slurmctld_stop": True})
    assert o.status == "ok" and calls == [["docker", "stop", "-t", "10", SLURMCTLD]]
    o, calls = apply({"slurmctld_start": True}, lambda cmd: CP("Slurmctld(primary) at slurmctld is UP\n"))
    assert o.status == "ok"
    assert calls == [["docker", "start", SLURMCTLD], ["docker", "exec", SLURMCTLD, "scontrol", "ping"]]


def test_slurmctld_start_fails_when_the_controller_never_answers(monkeypatch):
    monkeypatch.setattr(scenario, "CTLD_READY_S", 0)
    o, _ = apply({"slurmctld_start": True}, lambda cmd: CP(code=1) if "ping" in cmd else CP())
    assert o.status == "failed" and "scontrol ping" in o.detail


def test_controller_wait_polls_until_up():
    t = [0.0]
    answers = iter([CP(code=1), CP("Slurmctld(primary) at x is DOWN\n", 1), CP("Slurmctld(primary) at x is UP\n")])
    assert scenario.controller_wait(lambda c: next(answers), timeout=60, sleep=lambda s: t.__setitem__(0, t[0] + s), clock=lambda: t[0])
    assert t[0] == 4


@pytest.mark.parametrize("do", [{"fail": ["cn001"]}, {"maint": ["cn001"]}, {"reserve": ["cn001"]}, {"unreserve": True},
                                {"slurmctld_stop": True}, {"slurmctld_start": True}])
def test_the_page_skips_each_new_key_with_a_reason_and_never_asks_the_governor(do):
    asked = []
    o, calls = apply(do, host=False, slurm=lambda *a: asked.append(a) or (True, ""), daemon=lambda d: asked.append(d) or (True, ""))
    why = scenario.page_support(Step(0, "slurm", do))
    assert o.status == "skipped" and o.detail == why and "host CLI" in why
    assert not asked and not calls


def test_validate_refuses_mixing_cli_keys_with_page_keys_and_bad_values():
    bad = {"fail": ["cn001"], "resume": ["cn002"]}
    got = scenario.validate({"steps": [{"at": "0s", "target": "slurm", "do": bad}]}, SIM)
    assert got and "step of their own" in got[0]
    for do, text in (({"fail": "cn001"}, "list of nodes"), ({"maint": []}, "list of nodes"), ({"unreserve": "yes"}, "takes true"),
                     ({"slurmctld_stop": True, "slurmctld_start": True}, "different steps"), ({"maint": ["cn001"], "duration": "10s"}, "1m to 24h"),
                     ({"maint": ["cn001"], "duration": "soon"}, "1m to 24h"), ({"duration": "5m", "drain": ["cn001"]}, "only goes with"),
                     ({"fail": ["cn999"]}, "unknown node 'cn999'")):
        got = scenario.validate({"steps": [{"at": "0s", "target": "slurm", "do": do}]}, SIM)
        assert got and any(text in g for g in got), (do, got)
    assert scenario.validate({"steps": [{"at": "0s", "target": "slurm", "do": {"maint": ["cn001"], "duration": "2h", "reason": "x"}}]}, SIM) == []


def test_the_outage_is_disruptive_and_the_reservations_are_not():
    assert scenario.disruptive({"steps": [{"at": "0s", "target": "slurm", "do": {"slurmctld_stop": True}}]})
    assert not scenario.disruptive({"steps": [{"at": "0s", "target": "slurm", "do": {"maint": ["cn001"]}}]})


def test_touches_name_the_nodes_and_the_controller():
    assert scenario.touches(Step(0, "slurm", {"maint": ["cn002"]}))["ids"] == ["slurmctld", "cn002"]
    assert scenario.touches(Step(0, "slurm", {"slurmctld_stop": True}))["ids"] == ["slurmctld"]


# --- expectations ---

def holds(exp, answer):
    _, check, _ = scenario.expectation(exp, lambda cmd: answer(cmd))
    return check()


def test_node_state_with_flags_reads_state_complete_whatever_the_base_state():
    seen = []
    ans = lambda cmd: seen.append(cmd) or CP("mixed+maint+reserved          \nmixed+maint+reserved\n")
    assert holds({"slurm.node_state": {"node": "cn002", "state": "maint", "flags": True}}, ans)
    assert seen[0] == ["docker", "exec", SLURMCTLD, "sinfo", "-h", "-N", "-n", "cn002", "-O", "StateComplete:200"]
    assert holds({"slurm.node_state": {"node": "cn002", "state": "MAINT", "flags": True}}, ans)
    assert not holds({"slurm.node_state": {"node": "cn002", "state": "fail", "flags": True}}, ans)
    assert not holds({"slurm.node_state": {"node": "cn002", "state": "mai", "flags": True}}, ans)  # a whole flag, not a substring
    assert holds({"slurm.node_state": {"node": "cn003", "state": "fail", "flags": True}}, lambda c: CP("IDLE+FAIL*\n"))  # markers and case do not matter
    assert not holds({"slurm.node_state": {"node": "cn003", "state": "fail", "flags": True}}, lambda c: CP(code=1))  # cannot ask: not there
    assert not holds({"slurm.node_state": {"node": "cn002", "state": "maint"}}, lambda c: CP("mixed\n"))  # %T alone shows the base state


def test_flags_is_checked_like_exact():
    p = scenario.expect_problems
    assert p({"slurm.node_state": {"node": "cn001", "state": "maint", "flags": True}}) == []
    assert "true or false" in p({"slurm.node_state": {"node": "cn001", "state": "maint", "flags": "yes"}})[0]
    assert "not both" in p({"slurm.node_state": {"node": "cn001", "state": "maint", "flags": True, "exact": True}})[-1]
    assert "only applies to slurm.node_state" in p({"slurm.stepd": {"node": "cn001", "flags": True}})[0]


def test_job_state_with_a_reason_finds_a_pending_job_by_its_name():
    seen = []
    ans = lambda cmd: seen.append(cmd) or CP("PENDING|(ReqNodeNotAvail, May be reserved for other job)\nRUNNING|cn002\n")
    # the reason Slurm 25.11 gives a job pinned to a node in a maintenance reservation (live run 2026-12-02); matched case-insensitively
    assert holds({"slurm.job_state": {"node": "cn002", "state": "PENDING", "reason": "reqnodenotavail"}}, ans)
    assert seen[0] == ["docker", "exec", SLURMCTLD, "squeue", "-h", "-n", "wb-cn002", "-o", "%T|%R"]
    assert not holds({"slurm.job_state": {"node": "cn002", "state": "RUNNING", "reason": "maintenance"}}, ans)
    assert not holds({"slurm.job_state": {"node": "cn002", "state": "PENDING", "reason": "x"}}, lambda c: CP(code=1))


def test_controller_up_follows_scontrol_ping():
    assert scenario.controller_up(lambda c: CP("Slurmctld(primary) at slurmctld is UP\n"))
    assert not scenario.controller_up(lambda c: CP("Slurmctld(primary) at slurmctld is DOWN\n", 1))
    assert not scenario.controller_up(lambda c: CP(code=1, err="Error response from daemon: container is not running"))


def test_the_shipped_scenarios_validate_and_use_selectors():
    for name in ("slurm-node-states", "slurmctld-outage"):
        sc = scenario.load(name, sim=SIM)
        assert scenario.validate(sc, SIM) == [], name
        assert all(not s["page"] for s in scenario.preview(sc)["steps"] if set(s["do"]) & set(scenario.SLURM_CLI_KEYS))
    keys = {k for s in scenario.load("slurm-node-states")["steps"] for k in s["do"]}
    assert {"fail", "maint", "reserve", "unreserve", "resume"} <= keys
    assert scenario.disruptive(scenario.load("slurmctld-outage"))


def test_node_flags_read_the_spelled_out_maintenance_flag_as_maint():
    """Live run 2026-12-02: `sinfo -O StateComplete` printed `IDLE+MAINTENANCE+RESERVED` where `%T` prints `maint`."""
    import subprocess

    out = subprocess.CompletedProcess([], 0, "IDLE+MAINTENANCE+RESERVED   \n", "")
    flags = scenario.node_flags("cn002", runner=lambda cmd: out)
    assert {"maint", "maintenance", "reserved", "idle"} <= flags
