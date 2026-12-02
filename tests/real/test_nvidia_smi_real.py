"""nvidia-smi on a simulated GPU node against the live stack (issue 1002): the monitoring client's job sample, run as a job step."""
import os
import subprocess
from pathlib import Path

import pytest
import yaml
from helpers import bring_up, exporter_up, release, wait_for

ROOT = Path(__file__).resolve().parents[2]
QUERY = "index,name,utilization.gpu,memory.used,memory.total,temperature.gpu"


def login(*cmd: str) -> subprocess.CompletedProcess:
    return subprocess.run(["docker", "exec", "-u", "alice", "workbench-login-1", *cmd], capture_output=True, text=True, timeout=90, check=False)


@pytest.fixture(scope="module")
def job():
    os.chdir(ROOT)
    bring_up(yaml.safe_load((ROOT / "sim.yaml").read_text()))
    assert wait_for(lambda: "gpu001" in login("sinfo", "-h", "-N", "-p", "gpu", "-t", "idle", "-o", "%N").stdout, timeout=90)
    assert wait_for(exporter_up, timeout=60), "the GPU exporter never answered"
    r = login("sbatch", "--parsable", "-D", "/tmp", "--wrap=sleep 120", "-p", "gpu", "--nodelist=gpu001", "--gres=gpu:2")
    assert r.returncode == 0, r.stderr
    jid = r.stdout.strip().split(";")[0]
    assert wait_for(lambda: login("squeue", "-h", "-j", jid, "-o", "%T").stdout.strip() == "RUNNING", timeout=60)
    yield jid
    login("scancel", jid)  # the job must not keep gpu001 busy for the next module (issue 528)
    release()


def test_the_clients_job_sample_lists_the_jobs_gpus(job):
    """What the client runs when a site has no DCGM: one nvidia-smi per node of the job, as an overlapping step."""
    cmd = (f"srun --jobid={job} --overlap --whole --nodes=1 --ntasks-per-node=1 sh -c 'h=$(hostname -s); "
           f"nvidia-smi --query-gpu={QUERY} --format=csv,noheader,nounits | sed \"s/^/$h, /\"'")
    def sample():
        r = login("bash", "-lc", cmd)
        return r, [ln.split(", ") for ln in r.stdout.strip().splitlines()]
    r, lines = sample()
    assert r.returncode == 0 and len(lines) == 2, (r.stdout, r.stderr)  # the job's two GPUs, not the node's eight
    assert all(ln[0] == "gpu001" and len(ln) == 7 and ln[2] == "NVIDIA H200" for ln in lines), lines
    # the exporter learns which GPUs a job holds from the allocation feed every few seconds: busy follows shortly after RUNNING
    assert wait_for(lambda: all(int(ln[3]) >= 70 for ln in sample()[1]), timeout=30), sample()[1]


def test_a_cpu_node_has_no_driver(job):
    r = subprocess.run(["docker", "exec", "workbench-cn001-1", "nvidia-smi", "-L"], capture_output=True, text=True, check=False)
    assert r.returncode == 9 and "couldn't communicate with the NVIDIA driver" in r.stdout
