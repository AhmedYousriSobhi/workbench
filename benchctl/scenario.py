"""Scenario engine (SPEC C-9): run scenarios/*.yaml against the live stack.

A scenario is `steps` (`at`, `target`, `do`) and optional `expect` assertions. Each step is one HTTP call to a
mock's /sim/inject (or a `scontrol` call in slurmctld). `ramp` steps expand into a series of temperature steps.
Targets the caller cannot run (the page has no Docker) are reported as skipped, not failed.
"""
import base64
import hashlib
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

import yaml

from . import (
    authfaults,
    checks,
    dcgm,
    faultmodel,
    k8s,
    k8sgpu,
    lab_interference,
    netemfaults,
    selectors,
    slurmupgrade,
    topology,
)
from .nodes import hardware_nodes, k8s_node_names

ENDPOINTS = {"gpu-exporter": "http://127.0.0.1:9400/sim/inject", "bmc-farm": "http://127.0.0.1:8000/sim/inject",
             "bcm-mock": "http://127.0.0.1:8081/sim/inject", "jira": "http://127.0.0.1:8080/sim/failure",
             "jira-tickets": "http://127.0.0.1:8080/sim/tickets", "jira-activity": "http://127.0.0.1:8080/sim/activity"}
JIRA_ACTIONS = ("create", "transition", "comment", "fault", "reset")
SLURMCTLD = "workbench-slurmctld-1"
JIRA_PAGE = 500  # tickets per request when a scenario reads the mock
LOGIN = "workbench-login-1"
JIRA_REAL = "workbench-jira-real-1"
JIRA_DB = "workbench-jira-db-1"
JIRA_REAL_URL = "http://127.0.0.1:8083"
JIRA_REAL_MODES = ("outage", "restore", "bad_logins", "clear_logins", "rate_limit", "rate_limit_off", "token_revoke", "token_restore",
                   "proxy_503", "proxy_429", "proxy_slow", "proxy_off")  # real faults on the real Jira (issue 303); proxy_* through benchctl/jira_proxy.py (issue 305)
JIRA_REAL_TICKET_ACTIONS = ("create", "transition", "comment")  # `tickets:` steps on the real Jira go through the REST driver (issue 306)
K8S_PAGE_KEYS = ("down", "up", "cordon", "uncordon", "pod", "delete_pod", "scale")  # the k8s keys the governor plays for the page; mirrors governor.control (issue 386)
HOST_TARGETS = ("slurm", "slurm-upgrade", "ssh", "jira-real", "k8s", "dcgm", "auth", "netem")  # steps that need Docker (or the root governor service, netem) on the host
SSH_STATES = ("down", "up", "hung")
NODE_SSHD_STATES = ("down", "up")
RAMP_STEP_S = 10.0
RAMP_START_C = 50.0
SCENARIOS = Path("scenarios")


class ScenarioError(ValueError):
    pass


def parse_duration(text) -> float:
    """'90s' / '2m' / '1h' / 45 -> seconds."""
    if isinstance(text, (int, float)):
        return float(text)
    m = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*(s|m|h)?\s*", str(text))
    if not m:
        raise ScenarioError(f"bad duration {text!r}")
    return float(m.group(1)) * {"s": 1, "m": 60, "h": 3600, None: 1}[m.group(2)]


@dataclass
class Step:
    at: float
    target: str
    do: dict
    n: int = 0  # the step's number in the scenario file (1-based); fault-model and ramp expansions keep their step's number


@dataclass
class Outcome:
    label: str
    status: str  # ok | failed | skipped
    detail: str = ""


@dataclass
class Report:
    name: str
    steps: list[Outcome] = field(default_factory=list)
    expects: list[Outcome] = field(default_factory=list)
    stopped: bool = False

    @property
    def ok(self) -> bool:
        return all(o.status != "failed" for o in self.steps + self.expects)


def load(name: str, root: Path = SCENARIOS, sim: dict | None = None) -> dict:
    """The scenario file; with `sim`, node selectors (`first gpu node`, benchctl/selectors.py) are replaced by that cluster's names."""
    sc = _load(name, root)
    return selectors.resolve_scenario(sc, sim) if sim is not None else sc


def _load(name: str, root: Path) -> dict:
    path = root / f"{name}.yaml"
    if not path.is_file():  # a reference number works too: SC-02 or sc-2
        m = re.fullmatch(r"(?i)sc-?0*(\d+)", name.strip())
        hit = [s for s in list_all(root) if m and s.get("ref") == f"SC-{int(m.group(1)):02d}"]
        if not hit:
            raise ScenarioError(f"no scenario {name!r} (see: benchctl scenario list)")
        return hit[0]
    return yaml.safe_load(path.read_text())


def summary(sc: dict) -> str:
    """One header line before a run: reference, name, steps, length, what it touches."""
    steps = sc.get("steps", [])
    length = max((parse_duration(s["at"]) for s in steps), default=0)
    targets = ", ".join(sorted({s["target"] for s in steps}))
    return f"{sc.get('ref', '-')} {sc['name']}: {len(steps)} steps, {length:.0f} s, targets {targets}"


def page_support(step: Step) -> str:
    """"" when the Web UI can run the step (it has no Docker: only the governor's Slurm steps), else why not. The same rules as `_apply` with host=False."""
    if step.target == "slurm" and (cli := sorted(set(step.do) & set(SLURM_CLI_KEYS))):
        return f"slurm {', '.join(cli)} steps need the host CLI (benchctl scenario run; the page has no Docker access)"
    if step.target == "switch" or step.target == "slurm" and (set(step.do) & set(DAEMON_KEYS) or set(step.do) & set(SLURM_STATES)):
        return ""
    if step.target == "k8s" and set(step.do) <= set(K8S_PAGE_KEYS):  # the governor's `k8s-step` (issue 386)
        return ""
    if step.target in HOST_TARGETS:
        return f"{step.target} steps need the host CLI (no Docker access in the page)"
    return ""


def preview(sc: dict, sim: dict | None = None) -> dict:
    """What the Test run page shows before Play (issue 509): the timeline as the run will play it, each step and expectation marked
    with whether the page can do it, and the command that runs all of it. Each step also says where it lands on the diagram (`n`,
    its step number in the file; `ids`; `no_part`, why it lands nowhere) and each expectation which part it asserts on (ADR 0086)."""
    steps = [{"at": s.at, "target": s.target, "do": s.do, "page": not (why := page_support(s)), "why": why, "n": s.n, **touch_fields(s, sim)} for s in plan(sc)]
    expects = []
    for e, exp in enumerate(sc.get("expect") or [], 1):
        label, holds, _ = expectation(exp, host=False)
        expects.append({"label": label, "page": holds is not None, "e": e, "ids": expect_touches(exp)})
    return {"name": sc["name"], "ref": sc.get("ref", ""), "description": sc.get("description", ""),
            "length": max((s["at"] for s in steps), default=0), "steps": steps, "expects": expects,
            "cli": f"./scripts/benchctl scenario run {sc['name']}",
            "cli_only": sum(1 for s in steps if not s["page"]) + sum(1 for e in expects if not e["page"])}


def list_all(root: Path = SCENARIOS, sim: dict | None = None) -> list[dict]:
    found = sorted((yaml.safe_load(p.read_text()) for p in root.glob("*.yaml")), key=lambda s: s["name"])
    return [_resolved_or_raw(sc, sim) for sc in found] if sim is not None else found


def _resolved_or_raw(sc: dict, sim: dict) -> dict:
    try:
        return selectors.resolve_scenario(sc, sim)
    except ScenarioError:  # this cluster lacks the kind of node it names (no Kubernetes nodes): listed, but a run says why it cannot play
        return sc


def plan(sc: dict) -> list[Step]:
    """Steps in time order; a `ramp: {to, over}` step becomes temperature steps every RAMP_STEP_S. Each keeps `n`, its step's number
    in the scenario file, so a page can group the expansions under the step that made them (ADR 0086)."""
    out: list[Step] = []
    for num, raw in enumerate(sc.get("steps", []), 1):
        for s in fault_steps([raw]):
            at, target, do = parse_duration(s["at"]), s["target"], dict(s.get("do") or {})
            ramp = do.pop("ramp", None)
            if ramp:
                over, goal = parse_duration(ramp["over"]), float(str(ramp["to"]).rstrip("C"))
                k = max(1, int(over // RAMP_STEP_S))
                for i in range(1, k + 1):
                    out.append(Step(at + over * i / k, target, {**do, "temp": round(RAMP_START_C + (goal - RAMP_START_C) * i / k, 1)}, num))
            if not ramp or set(do) - {"nodes"}:  # a ramp's own step carries nothing but the node list
                out.append(Step(at, target, do, num))
    return sorted(out, key=lambda s: s.at)



def plan_key(steps: list[Step]) -> str:
    """A short fingerprint of a plan: the CLI and the web page compare it before the page shows a CLI run (ADR 0086 phase 4), so
    a page reading another copy of the scenario or another cluster never puts the CLI's step results on the wrong parts."""
    rows = [[s.at, s.target, s.do, s.n] for s in steps]
    return hashlib.sha256(json.dumps(rows, sort_keys=True, default=str).encode()).hexdigest()[:16]

# ---- Which parts of the Infrastructure architecture a step acts on (ADR 0086) ----
# Ids are the Circuit view's: node names and service ids as in webui/graph.py, and the part ids of the parts the graph does not model
# (slurmctld, slurmdbd, slurmrestd, login, teleport). The page finds a part by data-ent, then data-part; a node in a large pool by its group square.
TARGET_PART = {"bmc-farm": "bmc-farm", "bcm-mock": "bcm-mock", "gpu-exporter": "gpu-exporter", "jira": "jira-mock", "jira-real": "jira-real",
               "dcgm": "dcgm-exporter", "k8s": "k8s-api", "slurm": "slurmctld", "switch": "slurmctld"}
NODE_KEYS = ("nodes", "drain", "down", "resume", "power_off", "power_on", "slurmd_stop", "slurmd_start", "slurmd_restart", "power_down",
             "power_up", "reboot", "up", "cordon", "uncordon", "munge_wrong_key", "munge_restore", "fail", "maint", "reserve")
AUTH_PART = {"slurm_token_ttl": "slurmrestd", "teleport_cert_ttl": "teleport", "teleport_cert_restore": "teleport", "munge_wrong_key": "slurmctld",
             "munge_restore": "slurmctld", "bmc_tls_expired": "bmc-farm", "k8s_cert_expired": "k8s-api",
             "kube_binding_missing": "k8s-api", "kube_impersonation_revoked": "k8s-api", "kube_binding_restore": "k8s-api",
             "teleport_outage": "teleport"}
UPGRADE_PART = {"slurmdbd": "slurmdbd", "slurmctld": "slurmctld", "slurmrestd": "slurmrestd", "login": "login"}


def _step_nodes(do: dict) -> list[str]:
    """Node names a step's `do` names, under any of its keys, in order, once each."""
    names = [n for key in NODE_KEYS if isinstance(do.get(key), list) for n in do[key] if isinstance(n, str)]
    for key in ("submit", "drain", "pod"):  # {submit: {node}}, k8s {drain: {node}}, k8s {pod: {node}}
        if isinstance(do.get(key), dict) and isinstance(do[key].get("node"), str):
            names.append(do[key]["node"])
    return list(dict.fromkeys(names))


def touches(step: Step, sim: dict | None = None) -> dict:
    """{"ids": [...], "why": ""}: the diagram parts one planned step acts on. With no part, `why` says in words why not; never a guess."""
    do, t = step.do or {}, step.target
    nodes = _step_nodes(do)
    if t == "switch":
        if sim is None:
            return {"ids": ["slurmctld"], "why": ""}
        try:
            nodes = topology.nodes_under(sim, do["leaf"])
        except (KeyError, TypeError, ValueError):
            nodes = []
    if t == "auth":
        ids = list(dict.fromkeys(AUTH_PART[k] for k in do if k in AUTH_PART))
    elif t == "slurm-upgrade":
        ids = [UPGRADE_PART[d] for d in do.get("daemons") or [] if d in UPGRADE_PART]
        nodes = [d for d in do.get("daemons") or [] if d not in UPGRADE_PART]
    elif t == "ssh":
        ids = [] if "node_sshd" in do else ["login"]  # node_sshd stops one node's sshd; the rest act on the login node
    elif t == "netem":
        ids = []
        if not nodes:
            return {"ids": [], "why": "it clears the network delay on every node at once, not on one part"}
    elif t in TARGET_PART:
        ids = [TARGET_PART[t]]
    else:
        return {"ids": [], "why": f"the {t} target has no part on the diagram"}
    ids = list(dict.fromkeys(ids + nodes))
    return {"ids": ids, "why": "" if ids else "it names no part of the diagram"}


def expect_touches(exp: dict) -> list[str]:
    """The parts an expectation asserts on: its node, the API server for a pod, or the Jira it searches."""
    (kind, args), = exp.items()
    args = args if isinstance(args, dict) else {}
    if kind.startswith("jira."):
        return ["jira-real" if args.get("target") == "real" else "jira-mock"]
    if kind in ("k8s.pod_status", "k8s.metrics_api"):
        return ["k8s-api"]
    if kind == "storage.mount":
        return ["gpu-exporter", str(args.get("node", "cn001"))]
    return [str(args["node"])] if isinstance(args.get("node"), str) else []


def touch_fields(step: Step, sim: dict | None = None) -> dict:
    """`ids` and `no_part` for a preview or run-state row: where the step lands on the diagram, or why it lands nowhere."""
    hit = touches(step, sim)
    return {"ids": hit["ids"], "no_part": hit["why"]}


def fault_steps(steps: list[dict]) -> list[dict]:
    """The steps with each `fault` step (benchctl/faultmodel.py) replaced by its physical effects."""
    out = []
    for s in steps:
        if s.get("target") != "fault":
            out.append(s)
            continue
        out += [{"at": parse_duration(s["at"]) + delay, "target": target, "do": do} for delay, target, do in faultmodel.effects(s["do"])]
    return out


def validate(sc: dict, sim: dict) -> list[str]:
    """Problems found without touching the stack: unknown targets, nodes or durations."""
    problems = []
    nodes = {n for n, _ in hardware_nodes(sim)}  # Slurm and Kubernetes nodes: both have a BMC and a BCM entry (#385)
    for e, exp in enumerate(sc.get("expect") or [], 1):
        problems += [f"expect {e}: {m}" for m in expect_problems(exp)]
    for i, s in enumerate(sc.get("steps", []), 1):
        try:
            parse_duration(s["at"])
        except (KeyError, ScenarioError):
            problems.append(f"step {i}: bad or missing 'at'")
        t = s.get("target")
        if t in ("jira-tickets", "jira-activity"):  # the endpoint key, not a target: steps say `jira` with `tickets:`
            problems.append(f"step {i}: unknown target {t!r}")
            continue
        if t == "switch":
            problems += [f"step {i}: {m}" for m in topology.switch_problems(s.get("do") or {}, sim)]
            continue
        if t == "fault":
            bad = faultmodel.problems(s.get("do") or {})
            problems += [f"step {i}: {m}" for m in bad]
            problems += [f"step {i}: unknown node {n!r}" for n in (s.get("do") or {}).get("nodes") or [] if n not in nodes] if not bad else []
            continue
        if t not in ENDPOINTS and t not in HOST_TARGETS:
            problems.append(f"step {i}: unknown target {t!r}")
        do = s.get("do") or {}
        if t == "ssh":
            problems += [f"step {i}: {m}" for m in ssh_problems(do)]
        if t == "jira" and "tickets" in do:
            problems += [f"step {i}: {m}" for m in jira_ticket_problems(do["tickets"])]
        if t == "slurm":
            problems += [f"step {i}: {m}" for m in daemon_problems(do) + cli_problems(do)]
        if t == "slurm-upgrade":
            problems += [f"step {i}: {m}" for m in slurmupgrade.problems(do, nodes)]
            continue
        if t == "dcgm" and sum(bool(do.get(v)) for v in ("stop", "start", "restart")) != 1:
            problems.append(f"step {i}: dcgm needs one of stop, start, restart: true")
        if t == "netem":
            problems += [f"step {i}: {m}" for m in netemfaults.problems(do, nodes)]
            continue
        if t == "auth":
            problems += [f"step {i}: {m}" for m in authfaults.problems(do, nodes, {u["name"] for u in sim.get("users", [])})]
            continue
        if t == "k8s":
            problems += [f"step {i}: {m}" for m in k8s.step_problems(do, {n for n, _ in k8s.node_list(sim)})]
        if t == "jira-real" and "tickets" in do:
            problems += [f"step {i}: {m}" for m in jira_ticket_problems(do["tickets"], JIRA_REAL_TICKET_ACTIONS)]
        elif t == "jira-real" and do.get("fault") not in JIRA_REAL_MODES:
            problems.append(f"step {i}: jira-real needs fault: one of {', '.join(JIRA_REAL_MODES)}, or tickets:")
        if t == "k8s":  # its node names are Kubernetes nodes, checked above
            continue
        names = [n for key in ("nodes", "drain", "down", "resume", "power_off", "power_on", "slurmd_stop", "slurmd_start",
                               "slurmd_restart", "power_down", "power_up", "reboot") for n in do.get(key) or []]
        names += [n for key in ("fail", "maint", "reserve") if isinstance(do.get(key), list) for n in do[key]]
        if isinstance(do.get("submit"), dict) and do["submit"].get("node"):
            names.append(do["submit"]["node"])
        problems += [f"step {i}: unknown node {n!r}" for n in names if n not in nodes]
    return problems


def daemon_problems(do: dict) -> list[str]:
    sub = do.get("submit")
    if sub is None:
        return []
    if not isinstance(sub, dict) or not sub.get("node"):
        return ["submit needs a mapping with `node`"]
    return [f"submit: unknown key {k!r}" for k in sorted(set(sub) - SUBMIT_KEYS)]


def jira_ticket_problems(tk, actions=JIRA_ACTIONS) -> list[str]:
    if not isinstance(tk, dict) or tk.get("action") not in actions:
        return [f"jira tickets needs action: one of {', '.join(actions)}"]
    need = {"create": ("summary",), "transition": ("jql", "to"), "comment": ("jql", "body"), "fault": ("node",), "reset": ()}[tk["action"]]
    return [f"jira tickets {tk['action']} needs {k}" for k in need if not tk.get(k)]


SSH_KEYS = ("state", "rotate_host_key", "max_sessions", "reset", "reject_auth", "node_sshd", "nodes")


def ssh_problems(do: dict) -> list[str]:
    out = [f"unknown ssh key {k!r}" for k in do if k not in SSH_KEYS]
    if "node_sshd" in do:
        if do["node_sshd"] not in NODE_SSHD_STATES:
            out.append(f"ssh node_sshd must be one of {', '.join(NODE_SSHD_STATES)}")
        if not do.get("nodes"):
            out.append("ssh node_sshd needs nodes: [..]")
    elif "nodes" in do:
        out.append("ssh nodes only goes with node_sshd")
    if "state" in do and do["state"] not in SSH_STATES:
        out.append(f"ssh state must be one of {', '.join(SSH_STATES)}")
    ms = do.get("max_sessions")
    if "max_sessions" in do and not (isinstance(ms, int) and not isinstance(ms, bool) and ms >= 1):
        out.append("ssh max_sessions must be a whole number of at least 1")
    return out or ([] if do else ["ssh step does nothing"])


SSHD_HUP = "kill -HUP $(cat /run/sshd.pid)"  # sshd re-executes and re-reads its config and host keys; open sessions stay
SSH_SCRIPTS = {
    "rotate_host_key": "rm -f /etc/ssh/ssh_host_ed25519_key /etc/ssh/ssh_host_ed25519_key.pub && "
                       "ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/ssh_host_ed25519_key && " + SSHD_HUP,
    "reset": "install -m 600 /run/workbench/ssh/ssh_host_ed25519_key /etc/ssh/ssh_host_ed25519_key && "
             "rm -f /etc/ssh/ssh_host_ed25519_key.pub && sed -i '/^MaxSessions/d' /etc/ssh/sshd_config && "
             "install -m 644 /run/workbench/ssh/authorized_keys /etc/ssh/authorized_keys && " + SSHD_HUP,
    # sshd reads authorized_keys on every login, so no HUP: only the client's key goes, the login -> node key stays
    "reject_auth": "grep -v -e -id_ed25519 /run/workbench/ssh/authorized_keys > /etc/ssh/authorized_keys",
    "node_sshd_down": "kill $(cat /run/sshd.pid)",
    "node_sshd_up": "[ -f /run/sshd.pid ] && kill -0 $(cat /run/sshd.pid) 2>/dev/null || /usr/sbin/sshd -e",
}


def ssh_commands(do: dict) -> list[list[str]]:
    """The docker commands for one ssh step, in order: the login node's state, then sshd settings inside it."""
    cmds = []
    state = {"down": ["docker", "stop", "-t", "1", LOGIN], "hung": ["docker", "pause", LOGIN]}
    if do.get("reset") or do.get("state") == "up":  # undo a hang and a stop before touching sshd
        cmds += [["docker", "unpause", LOGIN], ["docker", "start", LOGIN]]
    if do.get("state") in state:
        cmds.append(state[do["state"]])
    exec_ = ["docker", "exec", LOGIN, "sh", "-c"]
    if do.get("reset"):
        cmds.append([*exec_, SSH_SCRIPTS["reset"]])
    if do.get("rotate_host_key"):
        cmds.append([*exec_, SSH_SCRIPTS["rotate_host_key"]])
    if do.get("reject_auth"):
        cmds.append([*exec_, SSH_SCRIPTS["reject_auth"]])
    if "node_sshd" in do:  # one node's sshd only; the container, and the login node's own sshd, stay up
        cmds += [["docker", "exec", f"workbench-{n}-1", "sh", "-c", SSH_SCRIPTS[f"node_sshd_{do['node_sshd']}"]] for n in do["nodes"]]
    if "max_sessions" in do:
        n = int(do["max_sessions"])
        cmds.append([*exec_, f"sed -i '/^MaxSessions/d' /etc/ssh/sshd_config && echo 'MaxSessions {n}' >> /etc/ssh/sshd_config && {SSHD_HUP}"])
    return cmds


def post(url: str, body: dict, timeout: float = 10) -> None:
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST")
    urllib.request.urlopen(req, timeout=timeout).close()


HOLD = "/run/workbench/slurmd.hold"  # images/node-base/slurmd-run waits while this file exists
DAEMON_KEYS = ("slurmd_stop", "slurmd_start", "slurmd_restart", "slurmctld_restart", "submit", "cancel")
SUBMIT_KEYS = {"node", "user", "gpus", "duration", "qos"}
SLURM_STATES = {"drain": "drain", "down": "down", "resume": "resume", "power_off": "off", "power_on": "on"}
# Node states beyond drain/down and a controller outage (issue 999, ADR 0006 addendum). Host CLI only: the page's player skips them with a
# reason (the governor's node-state verb is not widened), so a step that holds one must not also hold a key the page plays.
SLURM_CLI_KEYS = ("fail", "maint", "reserve", "unreserve", "slurmctld_stop", "slurmctld_start")
RESERVATIONS = {"maint": ("workbench_maint", "maint,ignore_jobs"), "reserve": ("workbench_resv", "ignore_jobs")}  # key: (name, flags)
RESV_DEFAULT_S, RESV_MAX_S = 3600.0, 86400.0  # a reservation ends by itself after `duration` (default 1 h), so a stopped run heals
CTLD_READY_S = 90.0  # slurmctld_start waits this long for `scontrol ping` to say UP


def disruptive(sc: dict) -> bool:
    """True when a step restarts or stops a Slurm daemon or starts a job: the governor must admit that first (GV-9)."""
    return any(set(s.get("do") or {}) & {*DAEMON_KEYS, "slurmctld_stop", "slurmctld_start"} or s.get("target") == "slurm-upgrade"
               for s in sc.get("steps", []))


def cli_problems(do: dict) -> list[str]:
    """What is wrong with the CLI-only keys of one `slurm` step (issue 999), or []."""
    cli = sorted(set(do) & set(SLURM_CLI_KEYS))
    if not cli:
        return ["slurm duration only goes with maint or reserve"] if "duration" in do else []
    out = []
    if paged := sorted(set(do) & ({*DAEMON_KEYS} | set(SLURM_STATES))):
        out.append(f"slurm {', '.join(cli)} play only from the CLI: put them in a step of their own, not with {', '.join(paged)}")
    for key in ("fail", "maint", "reserve"):
        if key in do and not (isinstance(do[key], list) and do[key]):
            out.append(f"slurm {key} needs a list of nodes")
    for key in ("unreserve", "slurmctld_stop", "slurmctld_start"):
        if key in do and do[key] is not True:
            out.append(f"slurm {key} takes true")
    if do.get("slurmctld_stop") and do.get("slurmctld_start"):
        out.append("slurm slurmctld_stop and slurmctld_start go in different steps")
    if "duration" in do:
        if not ({"maint", "reserve"} & set(do)):
            out.append("slurm duration only goes with maint or reserve")
        else:
            try:
                ok = 60 <= parse_duration(do["duration"]) <= RESV_MAX_S
            except ScenarioError:
                ok = False
            if not ok:
                out.append("slurm duration must be 1m to 24h")
    return out


def reservation_commands(do: dict) -> list[list[str]]:
    """`scontrol create reservation` for `maint` (flags maint,ignore_jobs: sinfo shows `maint`, a job asking for the node pends with
    `ReqNodeNotAvail, May be reserved for other job`) and `reserve` (ignore_jobs: `reserved`). users=root, as SchedMD's maintenance example, so
    no simulated user may use the nodes; it starts now and ends by itself after `duration`. Run after `delete_reservation` of the same name."""
    minutes = -(-int(parse_duration(do.get("duration", RESV_DEFAULT_S))) // 60)
    return [["docker", "exec", SLURMCTLD, "scontrol", "create", "reservation", f"reservationname={name}", "starttime=now",
             f"duration={minutes}", "users=root", f"flags={flags}", f"nodes={','.join(do[key])}"]
            for key, (name, flags) in RESERVATIONS.items() if do.get(key)]


def delete_reservation(name: str, runner) -> str:
    """Delete one reservation; "" when it is gone afterwards (also when there was none), else why not."""
    r = runner(["docker", "exec", SLURMCTLD, "scontrol", "delete", f"reservationname={name}"])
    if r.returncode == 0:
        return ""
    left = runner(["docker", "exec", SLURMCTLD, "scontrol", "-o", "show", "reservation"])  # the delete's error text for "none" is not relied on
    # gone when not listed, and the listing was read: exit 0, or scontrol's "No reservations in the system" (it may exit 1 then); an
    # unreachable controller (empty stdout, error on stderr) is not "gone"
    read = left.returncode == 0 or "No reservations" in left.stdout
    if read and f"ReservationName={name} " not in left.stdout + " ":
        return ""
    return (r.stderr or r.stdout).strip() or f"could not delete reservation {name}"


def controller_up(runner=checks.run) -> bool:
    """slurmctld answers `scontrol ping` (as benchctl/ready.py asks it); a stopped container cannot be asked, so it is not up."""
    r = runner(["docker", "exec", SLURMCTLD, "scontrol", "ping"])
    return r.returncode == 0 and " is UP" in r.stdout


def controller_wait(runner, timeout: float | None = None, sleep=time.sleep, clock=time.monotonic) -> bool:
    end = clock() + (CTLD_READY_S if timeout is None else timeout)
    while not controller_up(runner):
        if clock() >= end:
            return False
        sleep(2)
    return True


def _slurm_cli(do: dict, runner) -> str:
    """The CLI-only Slurm steps, in a safe order: the controller back first, the outage last; "" when all worked."""
    fail = lambda r: (r.stderr or r.stdout).strip() or "failed"
    if do.get("slurmctld_start"):
        r = runner(["docker", "start", SLURMCTLD])
        if r.returncode:
            return f"start slurmctld: {fail(r)}"
        if not controller_wait(runner):
            return f"slurmctld did not answer scontrol ping within {CTLD_READY_S:.0f} s after it was started"
    for n in do.get("fail", []):
        r = runner(["docker", "exec", SLURMCTLD, "scontrol", "update", f"nodename={n}", "state=fail", f"reason={do.get('reason', 'scenario')}"])
        if r.returncode:
            return fail(r)
    for key, (name, _) in RESERVATIONS.items():  # unreserve deletes both; maint/reserve replace their own (a rerun never meets a duplicate)
        if (do.get("unreserve") or do.get(key)) and (bad := delete_reservation(name, runner)):
            return bad
    for cmd in reservation_commands(do):
        r = runner(cmd)
        if r.returncode:
            return fail(r)
    if do.get("slurmctld_stop"):  # slurmctld is the container's main process: the controller is gone until slurmctld_start
        r = runner(["docker", "stop", "-t", "10", SLURMCTLD])
        if r.returncode:
            return f"stop slurmctld: {fail(r)}"
    return ""


def submit_command(sub: dict, sim: dict | None = None) -> list[str]:
    """The same job `benchctl submit` makes (a `sleep` for `duration` s, pinned to `node`, `gpus` GPUs on a GPU node)."""
    from . import workload

    sim = sim or yaml.safe_load(Path("sim.yaml").read_text())
    return workload.command(sim, sub["node"], int(sub.get("gpus", 0)), int(sub.get("duration", 600)), sub.get("user"), qos=sub.get("qos"))


def daemon_commands(do: dict, sim: dict | None = None) -> list[list[str]]:
    """Docker commands for the resilience steps. A stop creates the hold file first so the supervisor does not bring
    slurmd back; `pkill -x slurmd` stops only the daemon (slurmstepd, the job's step process, is a different name).
    `cancel` cancels the jobs of every simulated user of sim.yaml (#834), not only alice's."""
    cmds: list[list[str]] = []
    for n in do.get("slurmd_stop", []):
        c = f"workbench-{n}-1"
        cmds += [["docker", "exec", c, "touch", HOLD], ["docker", "exec", c, "pkill", "-x", "slurmd"]]
    for n in do.get("slurmd_restart", []):  # no hold file: the supervisor starts slurmd again by itself
        cmds.append(["docker", "exec", f"workbench-{n}-1", "pkill", "-x", "slurmd"])
    for n in do.get("slurmd_start", []):
        cmds.append(["docker", "exec", f"workbench-{n}-1", "rm", "-f", HOLD])
    if do.get("slurmctld_restart"):  # slurmctld is the container's main process, so restarting it is restarting the container
        cmds.append(["docker", "restart", "-t", "10", SLURMCTLD])
    if do.get("submit"):
        cmds.append(submit_command(do["submit"]))
    if do.get("cancel"):
        sim = sim or yaml.safe_load(Path("sim.yaml").read_text())
        users = [u["name"] for u in sim.get("users") or []] or ["alice"]
        cmds += [["docker", "exec", SLURMCTLD, "scancel", "--quiet", "-u", user] for user in users]  # scancel -u takes one user, not a list (#849)
    return cmds


def power_commands(do: dict) -> list[list[str]]:
    """Slurm's own power save and reboot (issue 545), asked of the real slurmctld: `power_down` and `power_up` are `scontrol power down|up`
    (POWERED_DOWN, POWERING_UP; the BMC farm is told by SuspendProgram and ResumeProgram), `reboot` is `scontrol reboot ASAP` (the node's
    RebootProgram cycles it through the BMC and restarts slurmd, and it returns to service: nextstate=resume). `power_off` and `power_on`
    stay what they were: a node that dies and is revived behind Slurm's back, as a power cut would."""
    cmds: list[list[str]] = []
    for key, verb in (("power_down", "down"), ("power_up", "up")):
        if do.get(key):
            cmds.append(["docker", "exec", SLURMCTLD, "scontrol", "power", verb, ",".join(do[key])])
    if do.get("reboot"):
        cmds.append(["docker", "exec", SLURMCTLD, "scontrol", "reboot", "ASAP", "nextstate=resume",
                     f"reason={do.get('reason', 'scenario reboot')}", ",".join(do["reboot"])])
    return cmds


def side_effects(step: Step, sim: dict | None = None) -> list[Step]:
    """A power change on the BMC is also a change on the BCM, the GPU exporter and the node itself (and so in Slurm):
    a scenario says it once, as the page's Power off does. `clear` powers the node on again, so it thaws it too. Every
    fault also files, and every recovery resolves, the node's Jira ticket (the mock's `fault` action, #157)."""
    do = step.do
    nodes = do.get("nodes")
    if not nodes or step.target not in ("bmc-farm", "gpu-exporter"):
        return []
    tickets, faults, recovered = [], [], []
    if step.target == "bmc-farm":
        if do.get("power") == "Off":
            faults.append(("power", "BMC power Off"))
        if float(do.get("temp") or 0) >= 85:
            faults.append(("overheat", f"CPU at {do['temp']} C"))
        if int(do.get("fan_fail") or 0) > 0:
            faults.append(("fan", f"{do['fan_fail']} fan(s) failed"))
        if do.get("clear"):
            recovered.append("")  # every kind
        elif do.get("power") == "On":
            recovered.append("power")
    else:
        if int(do.get("xid") or 0) > 0:
            faults.append(("xid", f"XID {do['xid']}"))
        if int(do.get("ib_down") or 0) > 0:
            faults.append(("ib", f"{do['ib_down']} InfiniBand port(s) down"))
        if do.get("nic_flap"):
            faults.append(("nic", "eth0 link flapping"))
        if do.get("clear"):
            recovered += ["xid", "ib", "nic"]
        elif "ib_down" in do and not int(do["ib_down"] or 0):
            recovered.append("ib")
        elif "nic_flap" in do and not do["nic_flap"]:
            recovered.append("nic")
    for n in nodes:
        tickets += [Step(step.at, "jira", {"tickets": {"action": "fault", "node": n, "kind": k, "detail": d}}) for k, d in faults]
        tickets += [Step(step.at, "jira", {"tickets": {"action": "fault", "node": n, "kind": k, "open": False,
                                                      "detail": "The node reports healthy again."}}) for k in recovered]
    on = do.get("power") == "On" or bool(do.get("clear"))
    real = dcgm_steps(step, nodes)
    kube = k8s_node_names(sim if sim is not None else k8s.current_sim())  # a Kubernetes node is NotReady when its machine is off or too hot (#385)
    kn, sn = [n for n in nodes if n in kube], [n for n in nodes if n not in kube]
    kube_steps = []
    if kn and step.target == "bmc-farm":
        if do.get("power") == "Off" or float(do.get("temp") or 0) >= 85:
            kube_steps.append(Step(step.at, "k8s", {"down": kn}))
        elif on:
            kube_steps.append(Step(step.at, "k8s", {"up": kn}))
    if step.target != "bmc-farm" or (do.get("power") != "Off" and not on):
        return [*real, *kube_steps, *tickets]
    return [Step(step.at, "bcm-mock", {"nodes": nodes, "state": "UP" if on else "DOWN"}),
            Step(step.at, "gpu-exporter", {"nodes": nodes, "down": not on}), *real,
            *([Step(step.at, "slurm", {"power_on" if on else "power_off": sn})] if sn else []), *kube_steps, *tickets]


def dcgm_steps(step: Step, nodes: list[str]) -> list[Step]:
    """What a fault or recovery means for the real DCGM exporters (the `dcgm` part, issue 435): a dead node's exporter stops answering and
    comes back with the node; DCGM keeps the last XID until its host engine restarts, so a clear restarts the exporter. A node with no
    real exporter is skipped when the step runs. Needs Docker: the Web UI plays these as skipped."""
    do = step.do
    if step.target == "bmc-farm":
        action = "stop" if do.get("power") == "Off" else "restart" if do.get("clear") else "start" if do.get("power") == "On" else None
    else:
        action = "restart" if do.get("clear") else "stop" if do.get("down") else "start" if "down" in do else None
    return [Step(step.at, "dcgm", {"nodes": nodes, action: True})] if action else []


def _dcgm(step: Step, label: str, runner) -> Outcome:
    """Stop, start or restart the real exporter of each node that has one (SPEC C-22); a node without one needs nothing."""
    sim = k8s.current_sim()
    verb = next(v for v in ("stop", "start", "restart") if step.do.get(v))
    done = 0
    for n in step.do.get("nodes", []):
        if not (c := dcgm.container(sim, n)):
            continue
        r = runner(["docker", verb, *(["-t", "1"] if verb != "start" else []), c])
        if r.returncode and "No such container" not in r.stderr:
            return Outcome(label, "failed", (r.stderr or r.stdout).strip())
        done += r.returncode == 0
    return Outcome(label, "ok", f"{verb} {done} real exporter(s)" if done else "no real exporter on these nodes")


def execute(step: Step, poster=post, runner=checks.run, host: bool = True, slurm=None, daemon=None, sim: dict | None = None, kube=None,
            by: str = "scenario") -> Outcome:
    """Apply one step (and what it implies, see side_effects); the label names what was done, status says whether it worked.

    host=False is for callers without Docker access (the Web UI): `slurm(node, state, reason)` (the governor) takes
    Slurm steps when given, otherwise they are skipped, not attempted; `daemon(do)` -> (done, why not) takes the job and
    daemon steps (DAEMON_KEYS) the same way, and `kube(do)` -> (done, why not) the `k8s` steps of K8S_PAGE_KEYS (issue 386).
    `by` tags the step in a config lab run's interference record: a lab run's own attached scenario says `lab-run`, which does not
    make the run not comparable (issue 554, ADR 0050 addendum).
    """
    main = _apply(step, poster, runner, host, slurm, daemon, kube)
    if main.status != "ok":
        return main
    lab_interference.record(f"scenario step {','.join(sorted(step.do))}", step.target, by)  # issue 554: a lab run is then not comparable, unless by is lab-run
    failed, notes = [], []
    for extra in side_effects(step, sim):
        o = _apply(extra, poster, runner, host, slurm, daemon, kube)
        if extra.target == "jira" and o.status == "failed":  # no Jira in this cluster: a fault is still a fault
            o = Outcome(o.label, "skipped", "no Jira to file the ticket in")
        (failed if o.status == "failed" else notes if o.status == "skipped" else []).append(f"{extra.target}: {o.detail}")
    if failed:
        return Outcome(main.label, "failed", "; ".join(failed))
    return Outcome(main.label, "ok", "; ".join(notes))


def _apply(step: Step, poster, runner, host: bool, slurm, daemon=None, kube=None) -> Outcome:
    label = f"{step.target} {json.dumps(step.do, sort_keys=True)}"
    if step.target == "switch":  # a leaf switch is its nodes: down drains exactly those, up resumes exactly those (issue 543)
        sim = k8s.current_sim()
        if topology.switch_problems(step.do, sim):
            return Outcome(label, "failed", "; ".join(topology.switch_problems(step.do, sim)))
        inner = _apply(Step(step.at, "slurm", topology.switch_step(step.do, sim)), poster, runner, host, slurm, daemon, kube)
        return Outcome(label, inner.status, inner.detail)
    if step.target == "slurm" and not host and set(step.do) & set(SLURM_CLI_KEYS):  # never half-played through the governor (issue 999)
        return Outcome(label, "skipped", page_support(step))
    if step.target == "slurm" and not host and daemon and set(step.do) & set(DAEMON_KEYS):  # no Docker: the governor does it
        ok, detail = daemon(step.do)
        return Outcome(label, "ok" if ok else "skipped", detail)  # a refusal (calm levels only) is not a failure of the scenario
    if step.target == "slurm" and not host and slurm and not set(step.do) & set(DAEMON_KEYS) and set(step.do) & set(SLURM_STATES):  # no Docker: the governor does it
        for key, state in SLURM_STATES.items():
            for n in step.do.get(key, []):
                ok, detail = slurm(n, state, step.do.get("reason"))
                if not ok:
                    return Outcome(label, "skipped", detail)  # a refusal (calm levels only) is not a failure of the scenario
        return Outcome(label, "ok")
    if step.target == "k8s" and not host and kube and set(step.do) <= set(K8S_PAGE_KEYS):  # no Docker: the governor does it (issue 386)
        ok, detail = kube(step.do)
        return Outcome(label, "ok" if ok else "skipped", detail)  # the part being off, or a refusal at a busy level, is not a failure of the scenario
    if step.target in HOST_TARGETS and not host:
        return Outcome(label, "skipped", f"{step.target} steps need the host CLI (no Docker access here)")
    try:
        if step.target == "ssh":
            for cmd in ssh_commands(step.do):
                r = runner(cmd)
                # unpause/start on a container that is already running are expected to complain; only real steps fail
                if r.returncode and cmd[1] not in ("unpause", "start"):
                    return Outcome(label, "failed", (r.stderr or r.stdout).strip())
        elif step.target == "slurm":
            for n in step.do.get("drain", []):
                r = runner(["docker", "exec", SLURMCTLD, "scontrol", "update", f"nodename={n}", "state=drain",
                            f"reason={step.do.get('reason', 'scenario')}"])
                if r.returncode:
                    return Outcome(label, "failed", (r.stderr or r.stdout).strip())
            for n in step.do.get("down", []):
                r = runner(["docker", "exec", SLURMCTLD, "scontrol", "update", f"nodename={n}", "state=down",
                            f"reason={step.do.get('reason', 'scenario')}"])
                if r.returncode:
                    return Outcome(label, "failed", (r.stderr or r.stdout).strip())
            for verb, key in (("pause", "power_off"), ("unpause", "power_on")):
                # the node stops answering (or answers again) and slurmctld notices by itself, as with a dead host
                for n in step.do.get(key, []):
                    r = runner(["docker", verb, f"workbench-{n}-1"])
                    if r.returncode and f"already {verb}d" not in r.stderr and "is not paused" not in r.stderr:
                        return Outcome(label, "failed", (r.stderr or r.stdout).strip())
            for n in step.do.get("resume", []):
                r = runner(["docker", "exec", SLURMCTLD, "scontrol", "update", f"nodename={n}", "state=resume"])
                if r.returncode:
                    return Outcome(label, "failed", (r.stderr or r.stdout).strip())
            for cmd in daemon_commands(step.do):
                r = runner(cmd)
                if r.returncode and cmd[3:4] != ["pkill"]:  # pkill exits 1 when slurmd is already down: that is the goal
                    return Outcome(label, "failed", (r.stderr or r.stdout).strip())
            for cmd in power_commands(step.do):
                r = runner(cmd)
                if r.returncode:
                    return Outcome(label, "failed", (r.stderr or r.stdout).strip())
            if bad := _slurm_cli(step.do, runner):
                return Outcome(label, "failed", bad)
        elif step.target == "slurm-upgrade":
            bad = slurmupgrade.apply(step.do, runner)
            return Outcome(label, "failed", bad) if bad else Outcome(label, "ok")
        elif step.target == "dcgm":
            return _dcgm(step, label, runner)
        elif step.target == "k8s":
            k8s.write_pod(step.do)
            for cmd in k8s.host_commands(step.do):
                r = runner(cmd)
                if r.returncode:
                    return Outcome(label, "failed", (r.stderr or r.stdout).strip()[-300:])
            for args in k8s.step_args(step.do):
                r = runner(k8s.kubectl_cmd(k8s.current_sim(), *args))
                if r.returncode and args[0] != "drain":  # a drain that the disruption budget blocks times out: that is what the step plays
                    return Outcome(label, "failed", (r.stderr or r.stdout).strip()[-300:])
        elif step.target == "jira-real":
            return jira_real_fault(step, label, runner)
        elif step.target == "netem":
            bad = netemfaults.apply(step.do)
            return Outcome(label, "failed", bad) if bad else Outcome(label, "ok")
        elif step.target == "auth":
            bad = authfaults.apply(step.do, runner, poster, k8s.current_sim())
            return Outcome(label, "failed", bad) if bad else Outcome(label, "ok")
        elif step.target == "jira":
            if "tickets" in step.do:  # {tickets: {action: create|transition|comment|reset, ...}}
                poster(ENDPOINTS["jira-tickets"], step.do["tickets"])
            elif "activity" in step.do:  # {activity: {on: true, every: 10}}
                poster(ENDPOINTS["jira-activity"], step.do["activity"])
            else:
                poster(ENDPOINTS["jira"], step.do.get("failure", {"mode": None}))
        else:
            for n in step.do.get("nodes", []):
                poster(ENDPOINTS[step.target], {"node": n, **{k: v for k, v in step.do.items() if k != "nodes"}})
    except urllib.error.HTTPError as e:
        return Outcome(label, "failed", f"{step.target} answered {e.code}")
    except (OSError, KeyError) as e:
        return Outcome(label, "failed", f"{step.target} unreachable or bad step: {e}")
    return Outcome(label, "ok")


def node_state(node: str, runner=checks.run) -> str:
    r = runner(["docker", "exec", SLURMCTLD, "sinfo", "-h", "-N", "-n", node, "-o", "%T"])
    return r.stdout.strip().split("\n")[0] if r.returncode == 0 else ""


def jira_real_fault(step: Step, label: str, runner) -> Outcome:
    """Real faults on the real Jira (no fault proxy, issue 303): `outage` pauses its container (clients time out, as with a
    hung node), `restore` unpauses it, `bad_logins` sends wrong-password logins until Jira's own CAPTCHA lock answers 403
    (the 401 then 403 pattern the Atlassian community reports); `clear_logins` resets the failed-login count (as an admin does in User management)."""
    if "tickets" in step.do:
        return jira_real_tickets(step, label)
    fault = step.do["fault"]
    if fault.startswith("proxy_"):
        return jira_real_proxy(step, label)
    if fault in ("token_revoke", "token_restore"):
        return jira_real_token(step, label)
    if fault in ("outage", "restore"):
        r = runner(["docker", "pause" if fault == "outage" else "unpause", JIRA_REAL])
        if r.returncode and "already" not in r.stderr and "is not paused" not in r.stderr:
            return Outcome(label, "failed", (r.stderr or r.stdout).strip())
        return Outcome(label, "ok")
    if fault == "clear_logins":  # what an admin does in User management ("reset failed login count"): zero it in Jira's own table
        r = runner(["docker", "exec", JIRA_DB, "psql", "-U", "jira", "-d", "jira", "-qc",
                    "update cwd_user_attributes set attribute_value='0' where attribute_name='login.currentFailedCount'"])
        return Outcome(label, "failed", (r.stderr or r.stdout).strip()) if r.returncode else Outcome(label, "ok")
    if fault in ("rate_limit", "rate_limit_off"):
        return jira_real_rate_limit(step, label, runner)
    user, n = str(step.do.get("user", "alice")), int(step.do.get("count", 5))
    for _ in range(n):
        req = urllib.request.Request(f"{JIRA_REAL_URL}/rest/api/2/myself", headers={
            "Authorization": "Basic " + base64.b64encode(f"{user}:wrong-password".encode()).decode()})
        try:
            urllib.request.urlopen(req, timeout=10)
        except urllib.error.HTTPError:
            pass  # 401, then 403 once the CAPTCHA lock is on: both are the goal
        except OSError as e:
            return Outcome(label, "failed", str(e))
    return Outcome(label, "ok")


def jira_real_proxy(step: Step, label: str) -> Outcome:
    """`proxy_503`, `proxy_429`, `proxy_slow` (count, delay, retry_after) fail the next requests that reach the fault proxy
    (127.0.0.1:8084, started with the scenario); `proxy_off` clears it. A client on 127.0.0.1:8083 never meets these (issue 305)."""
    from . import jira_proxy
    fault = step.do["fault"]
    body = None if fault == "proxy_off" else {"mode": fault.removeprefix("proxy_"), **{k: step.do[k] for k in ("count", "delay", "retry_after") if k in step.do}}
    try:
        jira_proxy.shared().fault.set(body)
    except (OSError, ValueError) as e:
        return Outcome(label, "failed", f"fault proxy: {e}")
    return Outcome(label, "ok")


def jira_real_token(step: Step, label: str) -> Outcome:
    """`token_revoke` deletes the user's personal access token in Jira (a client holding it gets a real 401); `token_restore`
    makes a new one and rewrites PAT_<USER> in compose/generated/secrets/jira-real.env (never printed). Default user alice:
    the ticket driver uses admin's token, so it keeps working."""
    from . import jira_real
    user = str(step.do.get("user", "alice"))
    try:
        if step.do["fault"] == "token_revoke":
            n = jira_real.revoke_token(user)
            return Outcome(label, "ok" if n else "skipped", "" if n else f"{user} had no workbench token")
        jira_real.reissue_token(user)
    except (jira_real.JiraRealError, OSError) as e:
        return Outcome(label, "failed", str(e))
    return Outcome(label, "ok")


def real_driver():
    from .jira_driver import JiraDriver
    return JiraDriver.for_target("real")


def jira_real_tickets(step: Step, label: str) -> Outcome:
    """`tickets: {action: create|transition|comment, ...}` on the real Jira through the standard REST API: the same body as the
    mock's `/sim/tickets` (create: summary with {n}, count, labels, priority, description; transition: jql and to; comment: jql and body)."""
    from .jira_driver import JiraError
    tk = step.do["tickets"]
    try:
        drv = real_driver()
        if tk["action"] == "create":
            for n in range(1, min(int(tk.get("count", 1)), 200) + 1):
                drv.create(str(tk["summary"]).replace("{n}", str(n)), description=str(tk.get("description", "")).replace("{n}", str(n)),
                           labels=tk.get("labels") or [], priority=tk.get("priority", "Medium"))
        else:
            for hit in drv.search(str(tk["jql"])):
                if tk["action"] == "comment":
                    drv.comment(hit["key"], str(tk["body"]))
                else:
                    drv.move(hit["key"], tk["to"])
    except JiraError as e:
        return Outcome(label, "failed", str(e))
    except OSError as e:
        return Outcome(label, "failed", f"real Jira unreachable: {e}")
    return Outcome(label, "ok")


def rate_limit_sql(on: bool, capacity: int = 3, fill_rate: int = 1) -> str:
    """Jira's own rate limiting (admin Rate limiting page) set in its tables, then the settings version is bumped so the
    running Jira reloads it (no restart; the reload job runs about once a minute, issue 303)."""
    mode = "ON" if on else "OFF"
    return (f"update \"AO_AC3877_SYSTEM_RL_SETTINGS\" set \"MODE\"='{mode}', \"CAPACITY\"={capacity}, \"FILL_RATE\"={fill_rate}, "
            "\"INTERVAL_FREQUENCY\"=1, \"INTERVAL_TIME_UNIT\"='SECONDS'; "
            "update \"AO_AC3877_SETTINGS_VERSION\" set \"VERSION\"=\"VERSION\"+1;")


def jira_real_rate_limit(step: Step, label: str, runner) -> Outcome:
    on = step.do["fault"] == "rate_limit"
    sql = rate_limit_sql(on, int(step.do.get("capacity", 3)), int(step.do.get("fill_rate", 1)))
    r = runner(["docker", "exec", JIRA_DB, "psql", "-U", "jira", "-d", "jira", "-qc", sql])
    return Outcome(label, "failed", (r.stderr or r.stdout).strip()) if r.returncode else Outcome(label, "ok")


def jira_search(jql: str) -> list[dict]:
    """Every match of `jql` in the mock, all pages (the run's start snapshot must not stop at a page: a stale ticket on a later one would count as new)."""
    out: list[dict] = []
    while True:
        url = (f"http://127.0.0.1:8080/rest/api/2/search?maxResults={JIRA_PAGE}&startAt={len(out)}&fields=status,summary,created&jql="
               + urllib.parse.quote(jql))
        try:
            with urllib.request.urlopen(url, timeout=5) as r:
                page = json.loads(r.read())
            issues, total = page["issues"], int(page.get("total", 0))
        except (OSError, ValueError, KeyError):
            return []
        out += issues
        if not issues or len(out) >= total:
            return out


def storage_mount(node: str, mount: str) -> dict | None:
    """One mount as the exporter farm shows it to `node` (GET /sim/storage), or None when it cannot be read."""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:9400/sim/storage?node={urllib.parse.quote(node)}", timeout=5) as r:
            return next((m for m in json.loads(r.read())["mounts"] if m["path"] == mount), None)
    except (OSError, ValueError, KeyError):
        return None


def storage_holds(args: dict) -> bool:
    """`storage.mount`: the mount is at least `min_used_pct` full, `min_inodes_used_pct` of its inodes used, `stale` (default false) for the
    node, or the user's usage is over the quota (`quota_exceeded: USER`)."""
    m = storage_mount(args.get("node", "cn001"), args["mount"])
    if m is None:
        return False
    if "min_used_pct" in args and m["used"] * 100 < float(args["min_used_pct"]) * m["size"]:
        return False
    if "min_inodes_used_pct" in args and m["files_used"] * 100 < float(args["min_inodes_used_pct"]) * m["files"]:
        return False
    if "quota_exceeded" in args and not (m["quotas"].get(args["quota_exceeded"]) or {}).get("exceeded"):
        return False
    return bool(m["stale"]) == bool(args.get("stale", False))


def jira_labels(labels: list[str], search=None) -> bool:
    """A ticket with all of `labels` exists (through `search` when given, as the run's expectations do, else a count straight from the mock)."""
    jql = "labels = " + " AND labels = ".join(labels)
    if search is not None:
        return bool(search(jql))
    url = "http://127.0.0.1:8080/rest/api/2/search?jql=" + urllib.parse.quote(jql)
    try:
        with urllib.request.urlopen(url, timeout=5) as r:
            return json.loads(r.read())["total"] > 0
    except (OSError, ValueError):
        return False


def real_search(jql: str) -> list[dict]:
    """The same search on the real Jira (an expectation with `target: real`); an expectation that cannot ask does not hold."""
    try:
        return real_driver().search(jql, fields=("summary", "status", "labels", "updated", "created"))
    except Exception:  # noqa: BLE001  JiraError, OSError, a missing setup: the expectation just does not hold
        return []


def jira_target(args: dict) -> str:
    return "real" if args.get("target") == "real" else "mock"


def ticket_id(issue: dict) -> tuple:
    """A ticket's identity for "was it there when the run started": key and `created`. The key alone is not enough: a mock reset
    (`tickets: {action: reset}`) restarts the numbering, so a new OPS-1 must not be taken for the old one."""
    return issue.get("key"), (issue.get("fields") or {}).get("created")


def jira_snapshot(exps: list[dict]) -> dict[str, frozenset]:
    """The tickets that exist now, per Jira (`mock`, `real`) an expectation of the scenario asks. A Jira that cannot be read gives an
    empty set, so every ticket it later shows counts. Taken from the tickets themselves, never from clocks: the mock stamps `created`
    with its own clock to the second, and its JQL `created >=` has minute resolution, so a time cut would let a stale ticket through
    or hide a new one."""
    asked = {jira_target(a) for e in exps for k, a in e.items() if k.startswith("jira.") and isinstance(a, dict)}
    return {t: frozenset(ticket_id(i) for i in (real_search if t == "real" else jira_search)("")) for t in sorted(asked)}


def jira_status(jql: str, status: str, count: int | None = None, search=None) -> bool:
    """Every ticket matching `jql` is in `status` (and, when given, there are exactly `count` of them)."""
    found = (search or jira_search)(jql)
    return bool(found) and all(i["fields"]["status"]["name"] == status for i in found) and count in (None, len(found))


def job_states(node: str, runner=checks.run) -> list[str]:
    r = runner(["docker", "exec", SLURMCTLD, "squeue", "-h", "-w", node, "-o", "%T"])
    return r.stdout.split() if r.returncode == 0 else []


FLAG_NAMES = {"maintenance": "maint"}  # StateComplete word -> the short form `sinfo %T` prints (seen live 2026-12-02)


def node_flags(node: str, runner=checks.run) -> set[str]:
    """The node's base state and every state flag, from `sinfo -O StateComplete` (`idle+maint+reserved`), lower case, without the
    `*`/`~`/`#` markers: `%T` shows `mixed` for a node in a maintenance reservation that still runs jobs, this still shows `maint`."""
    r = runner(["docker", "exec", SLURMCTLD, "sinfo", "-h", "-N", "-n", node, "-O", "StateComplete:200"])
    first = r.stdout.strip().split("\n")[0].strip().lower() if r.returncode == 0 else ""
    flags = {f.strip("*~#!%$@^-") for f in first.split("+") if f.strip("*~#!%$@^-")}
    # StateComplete spells some flags out where `%T` abbreviates them (live run 2026-12-02: `idle+maintenance+reserved`): a scenario
    # names either form.
    return flags | {short for long_, short in FLAG_NAMES.items() if long_ in flags}


def job_reasons(node: str, runner=checks.run) -> list[tuple[str, str]]:
    """(state, reason) of the jobs a scenario's `submit` started for `node` (job name wb-NODE, benchctl/workload.py), pending ones too:
    `squeue -w` lists only jobs allocated to the node, and a pending job has no allocation."""
    r = runner(["docker", "exec", SLURMCTLD, "squeue", "-h", "-n", f"wb-{node}", "-o", "%T|%R"])
    return [tuple(line.split("|", 1)) for line in r.stdout.splitlines() if "|" in line] if r.returncode == 0 else []


def stepd_alive(node: str, runner=checks.run) -> bool:
    return runner(["docker", "exec", f"workbench-{node}-1", "pgrep", "-x", "slurmstepd"]).returncode == 0


def expectation(exp: dict, runner=checks.run, host: bool = True, seen: dict | None = None):
    """(label, holds(), within seconds) for one assertion; holds is None when it cannot be evaluated here. `seen` is the run's
    `jira_snapshot`: the Jira expectations leave out those tickets (a stale ticket of an earlier run never counts)."""
    (kind, args), = exp.items()
    label = f"{kind} {json.dumps({k: v for k, v in args.items() if k != 'within'}, sort_keys=True)}"
    within = parse_duration(args.get("within", "0s"))
    if kind == "slurm.node_state" and host and args.get("flags"):  # `state` is one of the node's state flags (maint, reserved, fail), whatever its base state
        return label, lambda: str(args["state"]).lower() in node_flags(args["node"], runner), within
    if kind == "slurm.node_state" and host:  # a substring of the state (`drain` also matches draining, drained), or the whole of it with `exact: true`
        return label, lambda: (args["state"] == node_state(args["node"], runner) if args.get("exact") else args["state"] in node_state(args["node"], runner)), within
    if kind == "slurm.job_state" and host and "reason" in args:  # a scenario's job for `node` is in `state` with `reason` in its squeue reason
        return label, lambda: any(args["state"] in st and str(args["reason"]).lower() in why.lower() for st, why in job_reasons(args["node"], runner)), within
    if kind == "slurm.job_state" and host:  # a job on `node` is in `state` (RUNNING, PENDING, ...)
        return label, lambda: args["state"] in job_states(args["node"], runner), within
    if kind == "slurm.stepd" and host:  # a slurmstepd runs on `node` (alive: true) or none does (alive: false)
        return label, lambda: stepd_alive(args["node"], runner) == bool(args.get("alive", True)), within
    if kind == "k8s.node_ready" and host:  # the node's Ready condition is `ready` (default true)
        return label, lambda: k8s.node_ready(args["node"], runner) == bool(args.get("ready", True)), within
    if kind == "k8s.pod_status" and host:  # the pod's phase or a container's waiting/terminated reason is `reason`
        return label, lambda: args["reason"] in k8s.pod_reasons(args["namespace"], args["name"], runner).split(), within
    if kind == "k8s.metrics_api" and host:  # the metrics API answers (served: true, default) or does not (503 while metrics-server is stopped)
        return label, lambda: k8s.metrics_api_served(runner) == bool(args.get("served", True)), within
    if kind == "k8s.node_gpus" and host:  # the node's allocatable `resource` (default nvidia.com/gpu) is `allocatable` (issue 766)
        return label, lambda: k8s.node_gpus(args["node"], args.get("resource", "nvidia.com/gpu"), runner) == int(args["allocatable"]), within
    if kind == "k8s.node_kubelet" and host:  # the node's kubelet is newer than, older than or as the API server (skew: newer, older or same)
        return label, lambda: k8s.node_kubelet(args["node"], runner) == k8sgpu.skewed(k8s.version(k8s.current_sim()), args["skew"]), within
    if kind == "k8s.pods_on_node" and host:  # at least `min` (default 1) Running pods matching `selector` on the node
        return label, lambda: (k8s.pods_on_node(args["node"], args["namespace"], args["selector"], runner) or 0) >= int(args.get("min", 1)), within
    if kind == "storage.mount" and host:  # the declared mount is as full, stale or over quota as the scenario made it
        return label, lambda: storage_holds(args), within
    target = jira_target(args)
    old = (seen or {}).get(target, frozenset())
    raw = (lambda q: real_search(q)) if target == "real" else (lambda q: jira_search(q))  # `target: real` asks the real Jira
    search = lambda q: [i for i in raw(q) if ticket_id(i) not in old]
    if kind == "jira.issue_created":
        return label, lambda: jira_labels(args["labels"], search), within
    if kind == "jira.issue_status":
        return label, lambda: jira_status(args["jql"], args["status"], args.get("count"), search), within
    if kind == "jira.issue_count":
        return label, lambda: len(search(args["jql"])) == int(args["count"]), within
    return label, None, within


def expect_window(exp: dict) -> tuple[float, bool]:
    """(after seconds, at_end): when an expectation starts to be watched. From the start by default; `after: 20s` waits until then;
    `at_end: true` waits until every step has been applied. Its `within` counts from that moment."""
    (_, args), = exp.items()
    return parse_duration(args.get("after", "0s")), bool(args.get("at_end"))


def expect_problems(exp) -> list[str]:
    """What is wrong with one `expect` entry, or []: a mapping of one assertion to its arguments, `after`, `within` read as durations,
    `at_end`, `exact` and `flags` as booleans, `after` and `at_end` not together, `exact` and `flags` only on `slurm.node_state`, not together."""
    if not isinstance(exp, dict) or len(exp) != 1 or not isinstance(next(iter(exp.values())), dict):
        return ["each expect is one assertion with its arguments, such as `slurm.node_state: {node: ..., state: ...}`"]
    (kind, args), = exp.items()
    out = []
    for key in ("after", "within"):
        if key in args:
            try:
                parse_duration(args[key])
            except (ScenarioError, ValueError, TypeError):
                out.append(f"{kind}: {key} {args[key]!r} is not a duration such as 20s or 2m")
    out += [f"{kind}: {key} is true or false" for key in ("at_end", "exact", "flags") if key in args and not isinstance(args[key], bool)]
    if "after" in args and args.get("at_end"):
        out.append(f"{kind}: use after or at_end, not both")
    if "exact" in args and kind != "slurm.node_state":
        out.append(f"{kind}: exact only applies to slurm.node_state")
    if "flags" in args and kind != "slurm.node_state":
        out.append(f"{kind}: flags only applies to slurm.node_state")
    if args.get("flags") and args.get("exact"):
        out.append(f"{kind}: use flags or exact, not both")
    return out


def check_expect(exp: dict, factor: float, sleep=time.sleep, clock=time.monotonic, runner=checks.run) -> Outcome:
    """Poll one assertion until it holds or `within` (scaled by the speed factor) runs out."""
    label, holds, within = expectation(exp, runner)
    if holds is None:
        return Outcome(label, "skipped", "cannot be evaluated here")
    deadline = clock() + within / factor
    while not holds():
        if clock() >= deadline:
            return Outcome(label, "failed", "did not hold within the time limit")
        sleep(min(1.0, max(0.0, deadline - clock())))
    return Outcome(label, "ok")


def run(sc: dict, speed: float = 1.0, dilation: float = 1.0, say=print, sleep=time.sleep, clock=time.monotonic,
        poster=post, runner=checks.run, host: bool = True, should_stop=lambda: False,
        on_step=lambda step, outcome: None, on_expect=lambda outcome: None, slurm=None, daemon=None, kube=None,
        on_before=lambda step: None, by: str = "scenario") -> Report:
    """Play the scenario: wait for each step's time (divided by speed x time_dilation) and apply it.

    Every expectation is watched from the start unless it says `after: T` (watched from T) or `at_end: true` (from the moment every
    step has been applied): it passes the moment it holds (even if a later step undoes it) and fails if its `within` (from the
    moment it starts to be watched) runs out first. A resilience check ("the job survived the fault") must say `after`, or it holds
    before the fault. The Jira expectations count only tickets made since the run started.
    """
    factor = max(speed * dilation, 1e-6)
    report = Report(sc["name"])
    if host and any(s["target"] == "jira-real" and str((s.get("do") or {}).get("fault", "")).startswith("proxy_") for s in sc.get("steps", [])):
        from . import jira_proxy
        try:  # up before the first step, so a client can already be pointed at it
            say(f"fault proxy for the real Jira on 127.0.0.1:{jira_proxy.shared().port} (point the client there for the proxy faults)")
        except OSError as e:
            say(f"fault proxy could not start: {e}")
    start = clock()
    exps = sc.get("expect") or []
    seen = jira_snapshot(exps)  # before the first step: what was already in Jira is not this run's
    pending = []  # [label, holds, begin (None until the last step, for at_end), within seconds, deadline once begun]
    for exp in exps:
        label, holds, within = expectation(exp, runner, host, seen)
        if holds is None:
            report.expects.append(Outcome(label, "skipped", "cannot be evaluated here"))
            on_expect(report.expects[-1])
        else:
            after, at_end = expect_window(exp)
            pending.append([label, holds, None if at_end else start + after / factor, within, None])

    def watch() -> None:
        now = clock()
        for item in list(pending):
            label, holds, begin, within, deadline = item
            if begin is None or now < begin:
                continue
            if deadline is None:
                deadline = item[4] = begin + within / factor
            if holds():
                outcome = Outcome(label, "ok")
            elif clock() >= deadline:
                outcome = Outcome(label, "failed", "did not hold within the time limit")
            else:
                continue
            pending.remove(item)
            report.expects.append(outcome)
            on_expect(outcome)
            say(f"expect  {outcome.status:7} {outcome.label}" + (f"  ({outcome.detail})" if outcome.detail else ""))

    def wait_until(t: float) -> None:
        while (left := t - clock()) > 0 and not should_stop():
            sleep(min(left, 1.0))  # short slices so Stop and expectations are noticed promptly
            watch()

    for step in plan(sc):
        wait_until(start + step.at / factor)
        if should_stop():
            report.stopped = True
            return report
        on_before(step)
        outcome = execute(step, poster, runner, host, slurm, daemon, kube=kube, by=by)
        report.steps.append(outcome)
        on_step(step, outcome)
        say(f"[{step.at:6.1f}s] {outcome.status:7} {outcome.label}" + (f"  ({outcome.detail})" if outcome.detail else ""))
        watch()
    for item in pending:
        item[2] = item[2] if item[2] is not None else clock()  # at_end: every step is applied, start watching
    while pending and not should_stop():
        sleep(1.0)
        watch()
    report.stopped = should_stop()
    return report
