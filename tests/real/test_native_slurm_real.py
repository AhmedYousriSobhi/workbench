"""The native Slurm commands an HPC engineer types, run as a user on the login node against the live stack (issue 1041).

`docs/guides/hpc-engineers.md` lists these as working; this module is what backs that claim: a job array, `salloc` with a
step inside it, and one `srun` across two nodes. Jobs are `sleep` or `hostname`; nothing here needs accounting (profile min).
"""
import os
import subprocess
from pathlib import Path

import pytest
import yaml
from helpers import bring_up, release, wait_for

ROOT = Path(__file__).resolve().parents[2]


def login(cmd: str, timeout: int = 90) -> subprocess.CompletedProcess:
    """One shell command as alice on the login node, from /tmp (alice's home may be a shared mount)."""
    return subprocess.run(["docker", "exec", "-u", "alice", "-w", "/tmp", "workbench-login-1", "bash", "-lc", cmd],
                          capture_output=True, text=True, timeout=timeout, check=False)


@pytest.fixture(scope="module")
def cluster():
    os.chdir(ROOT)
    bring_up(yaml.safe_load((ROOT / "sim.yaml").read_text()))
    assert wait_for(lambda: len(login("sinfo -h -N -p cpu -t idle -o %N").stdout.split()) >= 2, timeout=90), "fewer than two idle cpu nodes"
    yield
    login("scancel -u alice")  # leave no job behind for the next module (issue 528)
    release()


def test_a_job_array_runs_one_task_per_index(cluster):
    r = login("sbatch --parsable -p cpu --array=1-3 -o /dev/null --wrap='sleep 60'")
    assert r.returncode == 0, r.stderr
    jid = r.stdout.strip().split(";")[0]
    tasks = lambda: sorted(login(f"squeue -h -r -j {jid} -o %i").stdout.split())
    assert wait_for(lambda: tasks() == [f"{jid}_{i}" for i in (1, 2, 3)], timeout=60), tasks()
    login(f"scancel {jid}")


def test_salloc_then_a_step_runs_on_the_allocated_node(cluster):
    r = login("salloc -N1 -p cpu -t 1 srun hostname -s", timeout=120)
    assert r.returncode == 0, r.stderr
    node = r.stdout.strip().splitlines()[-1]
    assert node.startswith("cn"), r.stdout
    assert "Granted job allocation" in r.stderr


def test_one_srun_spans_two_nodes(cluster):
    r = login("srun -N2 -p cpu -t 1 hostname -s", timeout=120)
    assert r.returncode == 0, r.stderr
    hosts = sorted(set(r.stdout.split()))
    assert len(hosts) == 2 and all(h.startswith("cn") for h in hosts), r.stdout
