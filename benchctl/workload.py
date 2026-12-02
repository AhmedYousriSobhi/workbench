"""Submit a job pinned to one node (`benchctl submit`, the node panel's workload buttons; issue 156).

The job is a plain `sleep`, so it holds its CPUs and GPUs for the duration: `squeue` lists it, the node shows allocated and
the GPU exporter shows those GPUs busy (it follows Slurm's allocations). It runs as a simulated user on the login node.

With `work="stress"` (issue 233; `--work stress`, or `jobs: {work: stress}` in sim.yaml) the job runs stress-ng instead, bounded in
time, CPU and memory (sim.yaml `jobs:`; the job script is `job_wrap` of images/login/user_sim.py, one source for the simulator and
`submit`), so the node's load and memory follow the job. The default stays `sleep`."""
import importlib.util
import re
import shlex
from functools import cache
from pathlib import Path

from . import nodes

LOGIN = "workbench-login-1"
USER_RE = re.compile(r"[a-z][a-z0-9_-]{0,15}")
DURATION = (10, 3600)


class WorkloadError(ValueError):
    pass


WORK = ("sleep", "stress")
# sim.yaml `jobs:` (issue 233): what a synthetic job runs and a stress job's bounds. The ranges keep one job small next to a node's job room.
JOBS_DEFAULTS = {"work": "sleep", "mem_mb": 32, "cpu_load": 25, "cpu_workers": 1}
JOBS_RANGES = {"mem_mb": (0, 1024), "cpu_load": (1, 100), "cpu_workers": (1, 8)}


@cache
def _user_sim():
    """images/login/user_sim.py as a module: its `job_wrap` is the job script of both the simulator and `submit`."""
    spec = importlib.util.spec_from_file_location("wb_user_sim", Path(__file__).resolve().parent.parent / "images/login/user_sim.py")
    mod = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    return mod


def jobs_settings(sim: dict) -> dict:
    """sim.yaml `jobs:` over the defaults; one message per bad value."""
    given = sim.get("jobs") or {}
    if not isinstance(given, dict):
        raise WorkloadError("sim.yaml jobs: must be a mapping such as {work: stress, mem_mb: 32}")
    if unknown := sorted(map(str, set(given) - set(JOBS_DEFAULTS))):
        raise WorkloadError(f"sim.yaml jobs: unknown key(s) {', '.join(unknown)}; known: {', '.join(JOBS_DEFAULTS)}")
    out = {**JOBS_DEFAULTS, **given}
    if out["work"] not in WORK:
        raise WorkloadError(f"sim.yaml jobs.work is {out['work']!r}: use {' or '.join(WORK)}")
    for k, (lo, hi) in JOBS_RANGES.items():
        if isinstance(out[k], bool) or not isinstance(out[k], int) or not lo <= out[k] <= hi:
            raise WorkloadError(f"sim.yaml jobs.{k} is {out[k]!r}: use a whole number from {lo} to {hi}")
    return out


def work_of(sim: dict, work: str | None) -> str:
    """The flag when given, else sim.yaml `jobs.work`, else sleep."""
    if work is not None and work not in WORK:
        raise WorkloadError(f"unknown work {work!r}: use {' or '.join(WORK)}")
    return work or jobs_settings(sim)["work"]


def stress_bounds(sim: dict, kinds: tuple[str, ...] = ("compute",)) -> dict:
    """A stress job's bounds on nodes of these kinds: sim.yaml `jobs:`, with memory at most a quarter of the smallest node job room
    (`compute|gpu.job_memory_mb`: what a node container may hold above slurmd, inside its limit and the profile budget, G2)."""
    from .compose import JobMemoryError, job_memory_mb

    cfg = jobs_settings(sim)
    try:
        room = min(job_memory_mb(sim, k) for k in kinds)
    except JobMemoryError as e:
        raise WorkloadError(str(e)) from e
    return {"mem_mb": min(cfg["mem_mb"], room // 4), "cpu_load": cfg["cpu_load"], "cpu_workers": cfg["cpu_workers"]}


def describe_stress(b: dict) -> str:
    """One line for the CLI: what each stress job may take."""
    return (f"jobs run stress-ng: each up to {b['mem_mb']} MB (less on a fuller node) and {b['cpu_workers']} CPU worker(s) "
            f"at {b['cpu_load']}%")


def command(sim: dict, node: str, gpus: int = 0, duration: int = 300, user: str | None = None, cpus: int = 1,
            qos: str | None = None, work: str | None = None) -> list[str]:
    """The `docker exec ... sbatch` for one job on `node`; raises WorkloadError for anything the cluster cannot honour."""
    kinds = dict(nodes.node_names(sim))
    if node not in kinds:
        raise WorkloadError(f"unknown node {node!r}: {', '.join(kinds)}")
    users = [u["name"] for u in sim.get("users", [])]
    user = user or (users[0] if users else "alice")
    if not USER_RE.fullmatch(user) or (users and user not in users):
        raise WorkloadError(f"unknown user {user!r}: sim.yaml has {', '.join(users)}")
    if not DURATION[0] <= duration <= DURATION[1]:
        raise WorkloadError(f"duration must be {DURATION[0]} to {DURATION[1]} seconds")
    per_node = sim.get("gpu", {}).get("gpus_per_node", 0) if kinds[node] == "gpu" else 1 if kinds[node] == "real-gpu" else 0
    if not 0 <= gpus <= per_node:
        raise WorkloadError(f"{node} has {per_node} GPU(s); asked for {gpus}")
    if not 1 <= cpus <= 64:
        raise WorkloadError("cpus must be 1 to 64")
    declared = {q["name"] for q in sim.get("qos") or []} | {"normal"}
    if qos is not None and qos not in declared:  # issue 544: a QOS the cluster has (sim.yaml `qos:`; normal is built in)
        raise WorkloadError(f"unknown qos {qos!r}: {', '.join(sorted(declared))}")
    # --output/--error: the working directory here is /, which a user cannot write, so a default slurm-N.out fails the job at launch
    part = "real-gpu" if kinds[node] == "real-gpu" else "gpu" if kinds[node] == "gpu" else "cpu"
    work = work_of(sim, work)
    wrap = (_user_sim().job_wrap(duration, work=work, cpus=cpus, stress=stress_bounds(sim, (kinds[node],)))
            if work == "stress" else f"sleep {duration}")
    args = ["sbatch", "--parsable", f"--nodelist={node}", f"--partition={part}", f"--cpus-per-task={cpus}",
            f"--job-name=wb-{node}", f"--time={duration // 60 + 1}", "--output=/dev/null", "--error=/dev/null", *([f"--gres=gpu:{gpus}"] if gpus else []),
            *([f"--qos={qos}"] if qos else []),
            f"--wrap={wrap}"]
    return ["docker", "exec", "-u", user, LOGIN, "bash", "-lc", shlex.join(args)]


SIM_SCRIPT = "images/login/user_sim.py"
SIM_PATH = "/usr/local/bin/user-sim"
MOCK_SCRIPT = "images/login/mock_sim.py"
MOCK_PATH = "/usr/local/bin/mock-sim"
TICKET_SCRIPT = "images/login/ticket_bot.py"
TICKET_PATH = "/usr/local/bin/ticket-bot"


def load_on(sim: dict, rate: float = 6, duration: float = 120, seed: int | None = None, personas: bool = False,
            day: float = 0, work: str | None = None) -> list[list[str]]:
    """Commands that (re)start the user simulator on the login node. The script is copied in first, so a cluster built before
    it existed needs no rebuild."""
    if not 0.1 <= rate <= 120:
        raise WorkloadError("rate must be 0.1 to 120 jobs per minute")
    if not 5 <= duration <= 3600:
        raise WorkloadError("duration must be 5 to 3600 seconds")
    if day and not 60 <= day <= 86400:
        raise WorkloadError("day must be 60 to 86400 seconds (0: no daily rhythm)")
    users = ",".join(u["name"] + (f":{u['persona']}" if personas and u.get("persona") else "") for u in sim.get("users", [])) or "alice,bob"
    gpus = sim.get("gpu", {}).get("gpus_per_node", 0) if sim.get("gpu", {}).get("nodes") else 0
    stress: list[str] = []
    if work_of(sim, work) == "stress":  # one bound for both partitions: the smaller node job room
        b = stress_bounds(sim, ("compute", "gpu") if gpus else ("compute",))
        stress = ["--work", "stress", "--stress-mb", str(b["mem_mb"]), "--stress-load", str(b["cpu_load"]),
                  "--stress-workers", str(b["cpu_workers"])]
    return [["docker", "cp", SIM_SCRIPT, f"{LOGIN}:{SIM_PATH}"], load_off(),
            ["docker", "exec", "-d", LOGIN, "python3", SIM_PATH, "--rate", f"{rate:g}", "--duration", f"{duration:g}", *stress, "--users", users,
             "--gpus", str(gpus), *(["--personas"] if personas else []), *(["--day", f"{day:g}"] if day else []), *(["--seed", str(seed)] if seed is not None else [])]]


def load_off() -> list[str]:
    return ["docker", "exec", LOGIN, "pkill", "-f", SIM_PATH]


def mocks_on(sim: dict, rate: float = 30) -> list[list[str]]:
    """Commands that (re)start the demo client for the mocks on the login node (issue 650): the calls a monitoring client makes to
    jira-mock, bcm-mock and bmc-farm, so the Traffic tab has counted requests. Copied in first, so no rebuild is needed."""
    if not 1 <= rate <= 600:
        raise WorkloadError("mock rate must be 1 to 600 requests per minute")
    names = [n for n, kind in nodes.node_names(sim) if kind == "compute"][:3] or [n for n, _ in nodes.node_names(sim)][:1] or ["cn001"]
    return [["docker", "cp", MOCK_SCRIPT, f"{LOGIN}:{MOCK_PATH}"], mocks_off(),
            ["docker", "exec", "-d", LOGIN, "python3", MOCK_PATH, "--rate", f"{rate:g}", "--nodes", ",".join(names)]]


def mocks_off() -> list[str]:
    return ["docker", "exec", LOGIN, "pkill", "-f", MOCK_PATH]


def tickets_on(every: float = 120, resolve_after: float = 600, day: float = 0, seed: int | None = None) -> list[list[str]]:
    """Commands that (re)start the ticket bot on the login node (issue 681): fake engineers assign, work, comment on and resolve
    the alert tickets in jira-mock (never a real Jira), one action about every `every` seconds. Copied in first, so no rebuild."""
    if not 10 <= every <= 3600:
        raise WorkloadError("ticket interval must be 10 to 3600 seconds")
    if not 10 <= resolve_after <= 86400:
        raise WorkloadError("ticket resolve time must be 10 to 86400 seconds")
    if day and not 60 <= day <= 86400:
        raise WorkloadError("day must be 60 to 86400 seconds (0: no daily rhythm)")
    return [["docker", "cp", TICKET_SCRIPT, f"{LOGIN}:{TICKET_PATH}"], tickets_off(),
            ["docker", "exec", "-d", LOGIN, "python3", TICKET_PATH, "--every", f"{every:g}", "--resolve-after", f"{resolve_after:g}",
             *(["--day", f"{day:g}"] if day else []), *(["--seed", str(seed)] if seed is not None else [])]]


def tickets_off() -> list[str]:
    return ["docker", "exec", LOGIN, "pkill", "-f", TICKET_PATH]


TICKET_SETTINGS = "/tmp/ticketbot.json"  # the bot reads it every cycle (images/login/ticket_bot.py, issue 728)
TICKET_KEYS = {"every": (10, 3600), "resolve_after": (10, 86400), "ignore": (0, 1), "reopen": (0, 1)}


def ticket_settings_set(**changes: float | None) -> list[str]:
    """The command that merges the given settings into the running bot's file; a value of None is left alone."""
    import json
    given = {k: v for k, v in changes.items() if v is not None}
    if not given:
        raise WorkloadError("give at least one of --every, --resolve, --ignore, --reopen")
    for k, v in given.items():
        lo, hi = TICKET_KEYS[k]
        if not lo <= v <= hi:
            raise WorkloadError(f"{k.replace('_', '-')} must be {lo:g} to {hi:g}")
    script = ("import json,sys;p=sys.argv[1];d={}\ntry: d=json.load(open(p))\nexcept Exception: pass\n"
              "d.update(json.loads(sys.argv[2]));json.dump(d,open(p,'w'));print(json.dumps(d))")
    return ["docker", "exec", LOGIN, "python3", "-c", script, TICKET_SETTINGS, json.dumps(given)]


def ticket_settings_get() -> list[str]:
    return ["docker", "exec", LOGIN, "sh", "-c", f"cat {TICKET_SETTINGS} 2>/dev/null || echo '{{}}'"]
