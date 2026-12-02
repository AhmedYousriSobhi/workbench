"""Bounded stress-ng jobs on the live cluster (issue 233): a job under stress raises its node container's CPU and memory, and a
stress load keeps every node inside its limit (no OOM kill in the node's cgroup, the governor's level not raised by it).

Uses the shared min stack and leaves it as it found it: load off, the test's jobs cancelled."""
import json
import os
import socket
import subprocess
import time
from pathlib import Path

import pytest
import yaml
from helpers import bring_up, release, wait_for

from benchctl import cli, stack, workload
from benchctl.nodes import node_names

ROOT = Path(__file__).resolve().parents[2]
NODE = "cn001"
MB = 1048576


def node_exec(node: str, *cmd: str) -> str:
    r = subprocess.run(["docker", "exec", f"{stack.PROJECT}-{node}-1", *cmd], capture_output=True, text=True, timeout=30, check=False)
    return r.stdout.strip()


def cgroup(node: str, name: str) -> str:
    return node_exec(node, "cat", f"/sys/fs/cgroup/{name}")


def cpu_usec(node: str) -> int:
    return int(next(line.split()[1] for line in cgroup(node, "cpu.stat").splitlines() if line.startswith("usage_usec")))


def oom_kills(node: str) -> int:
    return int(next((line.split()[1] for line in cgroup(node, "memory.events").splitlines() if line.startswith("oom_kill ")), "0"))


def anon(node: str) -> int:
    """Anonymous memory of the node container: what its processes hold, without the page cache the kernel can drop."""
    return int(next(line.split()[1] for line in cgroup(node, "memory.stat").splitlines() if line.startswith("anon ")))


def cpu_share(node: str, seconds: float = 5) -> float:
    """Host cores the node container used on average over `seconds`."""
    a = cpu_usec(node)
    time.sleep(seconds)
    return (cpu_usec(node) - a) / 1e6 / seconds


def gov_level() -> int | None:
    sock = os.environ.get("WORKBENCH_GOV_SOCKET", "/run/workbench/gov.sock")
    try:
        with socket.socket(socket.AF_UNIX) as c:
            c.settimeout(5)
            c.connect(sock)
            c.sendall(b'{"cmd": "status"}\n')
            return int(json.loads(c.makefile().readline())["level"])
    except (OSError, ValueError, KeyError):
        return None


def login(*cmd: str) -> str:
    r = subprocess.run(["docker", "exec", workload.LOGIN, *cmd], capture_output=True, text=True, timeout=30, check=False)
    return r.stdout.strip()


@pytest.fixture(scope="module")
def sim():
    os.chdir(ROOT)
    s = yaml.safe_load((ROOT / "sim.yaml").read_text())
    bring_up(s)
    yield s
    subprocess.run([str(ROOT / "scripts/benchctl"), "load", "off"], check=False, capture_output=True, timeout=60)
    for u in ("alice", "bob"):
        login("scancel", "-u", u)
    release()


def test_the_node_image_has_stress_ng(sim):
    assert node_exec(NODE, "sh", "-c", "command -v stress-ng"), "rebuild node-base: stress-ng is in its apt layer (issue 233)"


def test_a_stress_job_raises_its_nodes_cpu_and_memory_and_ends_on_time(sim):
    from typer.testing import CliRunner

    wait_for(lambda: not node_exec(NODE, "pgrep", "-x", "stress-ng"), timeout=60)  # a quiet node to compare against
    mem0, cpu0 = anon(NODE), cpu_share(NODE)
    out = CliRunner().invoke(cli.app, ["submit", NODE, "--duration", "45", "--cpus", "1", "--work", "stress"])
    assert out.exit_code == 0 and "(stress-ng)" in out.output, out.output
    job = out.output.split("job ")[1].split()[0]
    assert wait_for(lambda: node_exec(NODE, "pgrep", "-x", "stress-ng"), timeout=60), login("squeue", "-j", job)
    time.sleep(5)  # the memory worker touches its pages once, then waits
    mem1, cpu1 = anon(NODE), cpu_share(NODE)
    bound = workload.stress_bounds(sim)["mem_mb"]
    assert mem1 - mem0 >= 8 * MB, (mem0, mem1)  # the job's memory shows in the node container
    assert mem1 - mem0 <= (bound + 16) * MB, (mem0, mem1)  # and stays near its bound (stress-ng's own processes on top)
    assert cpu1 - cpu0 >= 0.1, (cpu0, cpu1)  # one worker at 25 percent by default
    assert cpu1 <= workload.JOBS_DEFAULTS["cpu_workers"] * 1.0 + 0.3, cpu1  # never a busy core per allocated CPU
    assert wait_for(lambda: not node_exec(NODE, "pgrep", "-x", "stress-ng"), timeout=90)  # stress-ng ends with the job's length
    # squeue keeps a finished job for MinJobAge; sacct would need the accounting part, which the min stack has not
    assert wait_for(lambda: login("squeue", "-h", "-t", "all", "-j", job, "-o", "%T") == "COMPLETED", timeout=30), login("squeue", "-h", "-t", "all", "-j", job)


def test_a_stress_load_keeps_every_node_inside_its_limit(sim):
    from typer.testing import CliRunner

    running = set(stack.running_nodes())
    nodes = [n for n, kind in node_names(sim) if kind == "compute" and n in running]
    assert nodes, running
    kills = {n: oom_kills(n) for n in nodes}
    level0 = gov_level()
    out = CliRunner().invoke(cli.app, ["load", "on", "--work", "stress", "--rate", "60", "--duration", "40", "--seed", "1"])
    assert out.exit_code == 0 and "jobs run stress-ng" in out.output, out.output
    peak = {n: 0 for n in nodes}
    end = time.time() + 90
    while time.time() < end:
        for n in nodes:
            peak[n] = max(peak[n], anon(n))
        time.sleep(2)
    assert CliRunner().invoke(cli.app, ["load", "off"]).exit_code == 0
    for n in nodes:
        limit = cgroup(n, "memory.max")
        assert limit == "max" or peak[n] < int(limit) - 16 * MB, (n, peak[n], limit)  # the jobs left room on every node
        assert oom_kills(n) == kills[n], n  # no job ran a node out of memory
    level1 = gov_level()
    if level0 is not None and level1 is not None:
        assert level1 <= max(level0, 1), (level0, level1)  # the stress load did not push the ladder past L1
