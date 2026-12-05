"""Governor core: ties sampler, ladder, planner and the control commands together."""
import json
import logging
import re
import threading
import time
from collections.abc import Callable

from . import metrics
from .annotate import Annotator
from .capture import Capture
from .control import PLAN_PARTS
from .executors import UserExecutor
from .labrun import LabRun, admission_mb
from .ladder import Ladder
from .netem import USER_MODE_MSG, Netem
from .planner import Action, Group, plan, reversible_first, undo
from .signals import Sampler, Signals, parse_memory_events
from .watchdog import Watchdog

log = logging.getLogger("governor")

Executor = Callable[[Action], None]
Effector = Callable[[list[str]], int]  # runs `benchctl <args>`; returns the exit code
Streamer = Callable[[list[str], Callable[[str], None]], int]  # the same, passing each output line to the callback as it appears (issue 519)
STAGE_PREFIX = "@stage "  # the line `benchctl up` prints for each stage change when WORKBENCH_STAGE_LINES=1

EVENTS_EVERY = 5.0  # seconds between memory.events reads (one small file per container)

ADMIT_FLOOR = int(1.0 * 1024**3)  # MemAvailable that must remain after a start (matches benchctl preflight)
LAB_VALIDATE_MB = 250  # a lab validation one-shot set (P5, ADR 0050: the replay and validation estimate)
JOBS_KEPT = 10  # finished changes `status` keeps besides the unfinished ones (#986)
CHANGE_MAX_LEVEL = 1  # scale/set-profile fork docker; GV-8 forbids that under pressure (L2+)
RUN_EXCLUSIVE = {"scale", "set-profile", "apply-plan", "lab-apply", "lab-restore", "lab-validate", "admit"}  # would change the cluster under a lab run
NODE_IN = re.compile(r"(?:^|-)[a-z]{2,8}[0-9]{3}(?:-|$)")  # a node container (workbench-cn001-1), not a service
INTERFERING = {"node-state", "freeze", "thaw", "stop", "start", "netem-set", "submit-job", "slurm-step", "k8s-step"}  # allowed during a run, recorded


class Governor:
    def __init__(self, sampler: Sampler, ladder: Ladder, groups: list[Group],
                 executor: Executor, dry_run: bool = True, watchdog: Watchdog | None = None,
                 watch_interval: float = 15.0, annotator: Annotator | None = None,
                 inventory: Callable[[], tuple[list[Group], dict]] | None = None,
                 refresh_interval: float = 30.0, effector: Effector | None = None, tracer: Callable | None = None, statser: Callable | None = None, capturer: Callable | None = None, reader: Callable | None = None,
                 streamer: Streamer | None = None, admit_floor: int = ADMIT_FLOOR, lab_exists: Callable[[str], bool] | None = None,
                 lab_status: Callable[[], dict | None] | None = None, netemer: Callable | None = None, labrun: LabRun | None = None):
        self.sampler, self.ladder, self.groups = sampler, ladder, groups
        self.labrun = labrun  # issue 554: the supervised lab run (one at a time); None without --workdir
        self.admit_floor = admit_floor
        self.lab_status = lab_status  # issue 553: the active lab's status block from compose/generated/lab/active.json, or None
        self.lab_exists = lab_exists  # issue 552: does compose/generated/lab/NAME exist in the workdir
        self.executor, self.dry_run = executor, dry_run
        self.signals: Signals | None = None
        self.audit: list[str] = []
        self._changes = 0
        self.counts = {"actions": 0, "action_failures": 0, "admit_ok": 0, "admit_refused": 0}
        self.metrics: bytes = b""  # rendered at the end of each step, served by governor.metrics
        self._lock = threading.RLock()  # guards the state `status` reads; never held while an action runs from step() (ADR 0031)
        self._exec_lock = threading.Lock()  # one container action at a time (a manual `stop` and a plan must not interleave)
        self._change_lock = threading.Lock()  # one `benchctl` stack change at a time: two `up` would rewrite the same files
        self._prev = 0
        self.watchdog, self.watch_interval = watchdog, watch_interval
        self.violations: set[str] = set()
        self._next_watch = 0.0
        self._watch_failed = False
        self.annotator = annotator
        self.effector = effector
        self.streamer = streamer
        self.change: dict | None = None  # the running stack change (else the last), replaced whole on every update so `status` never reads a half-written one
        self.jobs: dict[int, dict] = {}  # every change by job id, queued ones too (#986): the last JOBS_KEPT finished, all unfinished
        self.tracer = tracer
        self.capture = Capture(capturer, lambda: self.ladder.level, self._record) if capturer else None  # on-demand wire capture, one at a time (issue 505)
        self.statser = statser
        self.netem = Netem(netemer, lambda: self.ladder.level, self._record) if netemer else None  # root service only (issue 478, ADR 0056)
        self.reader = reader  # `benchctl get ...` as text, for read-only verbs
        self.inventory, self.refresh_interval = inventory, refresh_interval
        self._next_refresh = refresh_interval
        self._static = [g for g in groups if g.kind == "vm"]  # VMs are configured, not discovered
        self.events: dict[str, dict[str, int]] = {}  # container -> memory.events counters (high, oom, oom_kill), #463
        self._events_seen: dict[str, dict[str, int]] = {}
        self._next_events = 0.0
        self.stopped: set[str] = set()  # stopped by us: gone from `docker ps`, but an operator can still `start` them

    def group_names(self) -> set[str]:
        return {g.name for g in self.groups} | self.stopped

    def _act(self, a: Action) -> None:
        """Run or (dry-run) log one action, recording it in the audit trail (GV-6)."""
        msg = f"{'dry-run: would ' if self.dry_run else ''}{a}"
        log.info(msg)
        with self._lock:
            self._record(msg)
            self.counts["actions"] += 1
        if not self.dry_run:
            try:
                with self._exec_lock:  # slow (docker stop is up to 20 s); `status` needs only `_lock`
                    note = self.executor(a)
                with self._lock:
                    if isinstance(note, str):  # a verb the executor cannot do (rootless mode): say so, GV-6
                        self.counts["actions_skipped"] = self.counts.get("actions_skipped", 0) + 1
                        self._record(f"SKIPPED {a}: {note}")
                    if a.verb in ("stop", "save"):
                        self.stopped.add(a.target)
                    elif a.verb == "start":
                        self.stopped.discard(a.target)
            except Exception as e:  # noqa: BLE001  one failed action must not abort the plan
                log.error("action failed: %s: %s", a, e)
                with self._lock:
                    self.counts["action_failures"] += 1
                    self._record(f"FAILED {a}: {e}")

    def step(self, now: float) -> int:
        """One control cycle: sample, update the ladder, act on level changes."""
        s = self.sampler.sample(now)
        acts: list[Action] = []
        with self._lock:
            self.signals = s
            level = self.ladder.update(s, now)
            if level != self._prev:
                self._record(f"level L{self._prev} -> L{level}")
                acts = undo(self._prev, level, self.groups) if level < self._prev else \
                    reversible_first(plan(level, self.groups))
                self._prev = level
        for a in acts:  # outside the lock: `status` keeps answering while containers are stopped one by one (#342)
            self._act(a)
        self._watch(now, level)
        self._read_events(now, level)
        self._refresh(now, level)
        with self._lock:
            self.metrics = metrics.render(self)
        if self.annotator:
            (self.annotator.paused.set if level >= 3 else self.annotator.paused.clear)()
        return level

    def _read_events(self, now: float, level: int) -> None:
        """Per-container memory.events (GV-2): a rising `high` shows in status and metrics, an `oom_kill` is an audit event.
        Skipped from L3 up: reading allocates, and GV-8 keeps the mitigation path free of it."""
        cgroups = getattr(self.executor, "cgroups", None)
        if not cgroups or level >= 3 or now < self._next_events:
            return
        self._next_events = now + EVENTS_EVERY
        fresh: dict[str, dict[str, int]] = {}
        for name, cg in list(cgroups.items()):
            try:
                fresh[name] = parse_memory_events((cg / "memory.events").read_text())
            except OSError:  # the container went away between refreshes
                continue
        with self._lock:
            for name, now_c in fresh.items():
                was = self._events_seen.get(name)
                if was is not None:
                    for ev, label in (("oom_kill", "OOM KILL"), ("oom", "OOM")):
                        d = now_c.get(ev, 0) - was.get(ev, 0)
                        if d > 0:
                            self._note(f"{label}: {name} (+{d})", logging.WARNING)
            self._events_seen = fresh
            self.events = {n: {k: c.get(k, 0) for k in ("high", "oom", "oom_kill")} for n, c in fresh.items()}

    def _refresh(self, now: float, level: int) -> None:
        """Re-discover containers so late starters are governed. Skipped from L3 up (forks docker)."""
        if not self.inventory or level >= 3 or now < self._next_refresh:
            return
        self._next_refresh = now + self.refresh_interval
        try:
            found, cgroups = self.inventory()
        except Exception as e:  # noqa: BLE001  discovery failure keeps the old inventory
            log.warning("inventory refresh failed: %s", e)
            return
        late: list[Action] = []
        with self._lock:
            known = {g.name for g in self.groups}
            new = [g for g in found if g.name not in known]
            self.stopped -= {g.name for g in new}  # it is running again (started by someone else)
            gone = known - {g.name for g in found} - {g.name for g in self._static}
            if not new and not gone:
                return
            self.groups[:] = self._static + found
            if hasattr(self.executor, "refresh"):
                self.executor.refresh(self.groups, cgroups)
            for g in new:
                self._note(f"inventory: + {g.name} (P{g.prio})")
            for n in sorted(gone):
                self._note(f"inventory: - {n}")
            if level > 0:  # a container that appears mid-incident gets the current level's actions
                late = reversible_first(plan(level, new))
        for a in late:
            self._act(a)

    def _watch(self, now: float, level: int) -> None:
        """Report new/resolved security findings. Skipped from L3 up: it forks `docker`, which must
        not allocate while the host is starving (GV-8)."""
        if not self.watchdog or level >= 3 or now < self._next_watch:
            return
        self._next_watch = now + self.watch_interval
        try:
            found = set(self.watchdog.scan())
            self._watch_failed = False
        except Exception as e:  # noqa: BLE001  monitoring must never take the governor down
            if not self._watch_failed:
                self._note(f"watchdog unavailable: {e}")
            self._watch_failed = True
            return
        with self._lock:
            for v in sorted(found - self.violations):
                self._note(f"SECURITY: {v}", logging.WARNING)
            for v in sorted(self.violations - found):
                self._note(f"RESOLVED: {v}")
            self.violations = found

    def _note(self, msg: str, lvl: int = logging.INFO) -> None:
        log.log(lvl, msg)
        self._record(msg)

    def _record(self, msg: str) -> None:
        self.audit.append(msg)
        del self.audit[:-1000]
        if self.annotator:
            self.annotator.emit(msg)

    def _admit(self, budget_mb: int) -> dict:
        """GV-9: approve a start only when calm (below L2) and it fits in live MemAvailable."""
        if not self.signals:
            return {"ok": False, "error": "no signals yet"}
        level, avail = self.ladder.level, self.signals.mem_available
        left = avail - budget_mb * 1024**2
        if level >= 2:
            why = f"refused: governor at L{level}"
        elif left < self.admit_floor:
            why = f"refused: {budget_mb} MB would leave {left / 1024**3:.1f} GB (floor {self.admit_floor / 1024**3:.1f})"
        else:
            self.counts["admit_ok"] += 1
            self._record(f"admit {budget_mb} MB: ok")
            return {"ok": True}
        self.counts["admit_refused"] += 1
        self._record(f"admit {budget_mb} MB: {why}")
        return {"ok": False, "error": why}

    def _change(self, label: str, args: list[str]) -> dict:
        """Run a stack change (`benchctl ...`) in the background; only calm (L0-L1) and with an effector."""
        if self.ladder.level > CHANGE_MAX_LEVEL:
            return {"ok": False, "error": f"refused at L{self.ladder.level}: stack changes are paused (GV-8)"}
        self._record(f"{'dry-run: would ' if self.dry_run else ''}{label}")
        if self.dry_run or not self.effector:
            return {"ok": True, "dry_run": True}

        self._changes += 1
        tag = f"(#{self._changes} {time.strftime('%H:%M:%S')})"  # two identical changes must not look alike: the page waits for a line it has not seen

        job, queued = self._changes, self._change_busy()  # behind a running change it waits its turn (#341) and says so (#986)
        self._put({"job": job, "label": label, "state": "queued" if queued else "running", "stages": [],
                   "started": None if queued else time.time(), "finished": None}, current=not queued)
        done = [k for k, j in self.jobs.items() if j["state"] in ("done", "failed")]
        for k in done[:-JOBS_KEPT]:
            del self.jobs[k]

        def run() -> None:
            try:
                with self._change_lock:
                    cur = self.jobs.get(job)
                    if cur and cur["state"] == "queued":
                        self._put({**cur, "state": "running", "started": time.time()}, current=True)
                    rc = self.streamer(args, lambda line: self._stage_line(job, line)) if self.streamer else self.effector(args)
            except Exception as e:  # noqa: BLE001
                self._finish(job, False)
                self._record(f"FAILED {label}: {e} {tag}")
                return
            self._finish(job, rc == 0)
            self._record(f"{label}: {'done' if rc == 0 else f'FAILED (exit {rc})'} {tag}")

        threading.Thread(target=run, daemon=True, name="change").start()
        return {"ok": True, "started": True, "job": job}

    def _lab_missing(self, req: dict) -> dict | None:
        """Shared by every lab verb: the named lab must exist on disk (the name pattern was checked by control.lab_args_error)."""
        if self.lab_exists is None or not self.lab_exists(req["name"]):
            return {"ok": False, "error": f"no lab {req['name']} on disk: import it first (benchctl import lab {req['name']} --from DIR)"}
        return None

    def _lab_view(self) -> dict | None:
        """`status`'s `lab`: the marker's block (issue 553) and, while a run is supervised, its progress (ADR 0049's keys: state, percent,
        submitted, running, pending, paused_s; plus the run id, the replay side, paused, comparable, reason). Without a run the block is
        the marker's alone, as before."""
        marker = self.lab_status() if self.lab_status else None
        run = self.labrun.progress() if self.labrun else None
        if run is None:
            return marker
        base = marker or {"name": run["name"], "side": None, "time_scale": 1.0}
        return {**base, **{k: v for k, v in run.items() if k not in ("name", "side")}, "replay_side": run.get("side")}

    def _lab_run_guard(self, cmd: str, req: dict) -> dict | None:
        """While a lab run is preparing, running or recovering (owner decisions, issue 554 round 3): a command that would change the
        cluster under it is refused with one message; an operator's node action (allowed: it is relief) is recorded as interference."""
        remove_jobs = cmd == "slurm-step" and req.get("name") == "cancel-jobs"
        if (why := self.labrun.busy()) and (cmd in RUN_EXCLUSIVE or remove_jobs):
            a = self.labrun.active
            how = "" if a["phase"] == "recovering" else f" (benchctl stop lab {a['name']} ends it)"
            return {"ok": False, "error": f"{why}: {cmd}{' remove-jobs' if remove_jobs else ''} waits for it{how}"}
        on_node = cmd not in ("freeze", "thaw", "stop", "start") or bool(NODE_IN.search(str(req.get("target") or "")))
        if cmd in INTERFERING and on_node:
            self.labrun.interfere(cmd if cmd != "slurm-step" else f"slurm-step {req.get('name')}", req.get("node") or req.get("target"))
        return None

    def _lab_apply_admit(self, req: dict) -> dict | None:
        """GV-9 for `lab-apply` (ADR 0050 addendum): the lab's node count from `benchctl get lab NAME -o json` (read-only), then
        admit `nodes x 13 + 250` MB. Only at L0-L1 (above, `_change` refuses with its own message) and with --workdir."""
        if self.dry_run or not self.reader or self.ladder.level > CHANGE_MAX_LEVEL:
            return None
        try:
            nodes = int(json.loads(self.reader(["get", "lab", req["name"], "-o", "json"]))["scale"]["lab_nodes"])
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "error": f"lab-apply {req['name']}: could not read the lab's plan: {str(e)[:200]}"}
        adm = self.admit_locked(admission_mb(nodes))
        return None if adm.get("ok") else adm

    def admit_locked(self, budget_mb: int) -> dict:
        """`_admit` from outside the lock (the lab run's start, `lab-apply`)."""
        with self._lock:
            return self._admit(budget_mb)

    @staticmethod
    def _job_view(c: dict | None) -> dict | None:
        """One change for `status`: job id, state and stages (name, state, seconds); no timestamps of its own beyond start and end."""
        return None if c is None else {**c, "stages": [{"name": s["name"], "state": s["state"], "secs": s["secs"]} for s in c["stages"]]}

    def _change_view(self) -> dict | None:
        return self._job_view(self.change)

    def _changes_view(self) -> list[dict]:
        """`status`'s `changes` (#986): the kept jobs, oldest first, so a page finds its own job even while another runs or after it ended."""
        return [self._job_view(j) for _, j in sorted(self.jobs.items())]

    def _change_busy(self) -> bool:
        """A change is running or waiting its turn: a lab run or validation must not start under it."""
        return bool(self.change and self.change.get("state") == "running") or any(j["state"] in ("queued", "running") for j in self.jobs.values())

    def _put(self, entry: dict, current: bool = False) -> None:
        """Store a new version of a job; it becomes `change` when it starts (`current`) or already is the current one."""
        with self._lock:
            self.jobs[entry["job"]] = entry
            if current or (self.change and self.change["job"] == entry["job"]):
                self.change = entry

    def _job(self, job: int) -> dict | None:
        return self.jobs.get(job) or (self.change if self.change and self.change["job"] == job else None)

    def _stage_line(self, job: int, line: str) -> None:
        """One output line of change `job`: only `@stage {json}` lines count, anything else is ignored (the log text is not an API)."""
        cur = self._job(job)
        if not line.startswith(STAGE_PREFIX) or not cur:
            return
        try:
            ev = json.loads(line[len(STAGE_PREFIX):])
        except ValueError:
            return
        now = time.time()
        stages = [dict(s) for s in cur["stages"]]
        if isinstance(ev, dict) and isinstance(ev.get("plan"), list) and all(isinstance(n, str) for n in ev["plan"]):
            stages = [{"name": n[:60], "state": "waiting", "secs": None, "at": None} for n in ev["plan"][:20]]
        elif isinstance(ev, dict) and ev.get("state") in ("running", "done"):
            for s in stages:
                if s["name"] == ev.get("stage"):
                    if ev["state"] == "running":
                        s["state"], s["at"] = "running", now
                    else:
                        s["state"], s["secs"] = "done", round(now - (s["at"] or now), 1)
        self._put({**cur, "stages": stages})

    def _finish(self, job: int, ok: bool) -> None:
        cur = self._job(job)
        if not cur:
            return
        stages = [{**s, "state": "failed"} if s["state"] == "running" and not ok else s for s in cur["stages"]]
        self._put({**cur, "stages": stages, "state": "done" if ok else "failed", "finished": time.time()})

    def handle(self, cmd: str, req: dict) -> dict:
        """Control-socket command handler; request already validated by control.dispatch."""
        if self.labrun and (refused := self._lab_run_guard(cmd, req)):
            return refused
        if cmd == "slurm-trace":  # read-only, so allowed at every level, and slow (Docker): the lock is not held
            if not self.tracer:
                return {"ok": False, "error": "no trace without --workdir (the governor runs `benchctl get trace`)"}
            try:
                return {"ok": True, "trace": self.tracer(req["nodes"], float(req["since"]))}
            except Exception as e:  # noqa: BLE001
                return {"ok": False, "error": f"trace failed: {e}"}
        if cmd == "slurm-stats":  # read-only, no arguments; a Docker exec, so not at L3 up (the animation is a luxury) and not under the lock
            if not self.statser:
                return {"ok": False, "error": "no Slurm stats without --workdir (the governor runs `benchctl get slurm-stats`)"}
            if self.ladder.level >= 3:
                return {"ok": False, "error": "paused: memory pressure"}
            try:
                return {"ok": True, "stats": self.statser()}
            except Exception as e:  # noqa: BLE001
                return {"ok": False, "error": f"slurm stats failed: {e}"}
        if cmd == "ticket-bot-get":  # read-only: the settings the running bot was last given
            if not self.reader:
                return {"ok": False, "error": "no ticket bot settings without --workdir (the governor runs `benchctl get ticket-bot`)"}
            try:
                return {"ok": True, "settings": json.loads(self.reader(["get", "ticket-bot"]))}
            except Exception as e:  # noqa: BLE001
                return {"ok": False, "error": f"ticket bot settings failed: {e}"}
        if cmd == "kube-audit":  # a P5 read for the page's per-user Kubernetes counter (issue 384, ADR 0087): a bounded `docker logs`, L0-L1 only
            if not self.reader:
                return {"ok": False, "error": "no Kubernetes audit without --workdir (the governor runs `benchctl get kube-audit`)"}
            if self.dry_run:
                return {"ok": False, "error": "dry run: no Kubernetes audit"}
            if (lvl := self.ladder.level) > 1:
                return {"ok": False, "error": f"paused: memory pressure (L{lvl}); the Kubernetes request counter runs only at L0-L1", "class": "P5"}
            try:
                return {"ok": True, "events": json.loads(self.reader(["get", "kube-audit", "--since", str(float(req.get("since", 0)))]))[:500], "class": "P5"}
            except Exception as e:  # noqa: BLE001
                return {"ok": False, "error": f"kube audit failed: {e}"}
        if cmd in ("capture-start", "capture-read", "capture-stop"):  # a P5 workload: a tcpdump or an audit-log read for the Focused wire panel only
            if not self.capture:
                return {"ok": False, "error": "no capture without --workdir (the governor runs `benchctl get capture`)"}
            if self.dry_run:
                return {"ok": False, "error": "dry run: no capture"}
            return (self.capture.start(req["node"]) if cmd == "capture-start" else self.capture.read(int(req.get("since", 0))) if cmd == "capture-read"
                    else self.capture.stop("stopped by the page"))
        if cmd in ("netem-set", "netem-clear"):  # root service only, bounded, TTL, L0-L1 to set (clear is always allowed); never from the page (W-3)
            if not self.netem:
                return {"ok": False, "error": USER_MODE_MSG}
            if self.dry_run:
                return {"ok": False, "error": "dry run: no netem"}
            return (self.netem.set(req["node"], req.get("delay_ms"), req.get("loss_pct"), req.get("ttl_s")) if cmd == "netem-set"
                    else self.netem.clear(req.get("node")))
        if cmd in ("lab-run", "lab-stop"):  # issue 554: a supervised run; start is L0-L1 and admitted, stop works at every level
            if not self.labrun:
                return {"ok": False, "error": "no lab runs without --workdir (the governor runs `benchctl run lab`)"}
            if cmd == "lab-stop":
                return self.labrun.stop(req["name"], bool(req.get("force", False)))
            if (err := self._lab_missing(req)):
                return err
            if self.dry_run:
                self._record(f"dry-run: would lab-run={req['name']}")
                return {"ok": True, "dry_run": True}
            if self._change_busy():
                return {"ok": False, "error": "a change is already running: wait for it, then start the run"}
            return self.labrun.start(req["name"], bool(req.get("ab", False)), req.get("target_hours"), req.get("seed"), req.get("scenario"))
        if cmd == "lab-apply" and not self._lab_missing(req) and (refused := self._lab_apply_admit(req)):  # slow (a child): not under the lock
            return refused
        if cmd in ("freeze", "thaw", "stop", "start"):  # slow, so not under the lock: it would hold `status` up like a plan does
            self._act(Action(cmd, req["target"], self.ladder.level))
            return {"ok": True}
        with self._lock:
            if cmd == "status":
                s = self.signals
                return {"ok": True, "level": self.ladder.level, "dry_run": self.dry_run,
                        "mode": "user" if isinstance(self.executor, UserExecutor) else "root",
                        "mem_available": s.mem_available if s else None,
                        "psi_some": s.psi_some_avg10 if s else None,
                        "psi_full": s.psi_full_avg10 if s else None,
                        "swap_out_rate": s.swap_out_rate if s else None,
                        "compressed_swap": s.compressed_swap if s else None,
                        "memory_events": {k: sum(e[k] for e in self.events.values()) for k in ("high", "oom", "oom_kill")},
                        "memory_high_top": sorted(((n, e["high"]) for n, e in self.events.items() if e["high"]), key=lambda x: -x[1])[:5],
                        "groups": sorted(self.group_names()),
                        "services": sorted({g.service for g in self.groups if g.service}),  # as of the last inventory refresh
                        "violations": sorted(self.violations),
                        "audit": self.audit[-60:],
                        "change": self._change_view(),
                        "changes": self._changes_view(),
                        "lab": self._lab_view(),
                        "netem": self.netem.status() if self.netem else None}  # None: the user-mode governor offers no netem
            if cmd == "admit":
                return self._admit(req["budget_mb"])
            if cmd == "scale":
                if req["group"] != "compute":
                    return {"ok": False, "error": "only group 'compute' can be scaled"}
                return self._change(f"scale={req['n']}", ["scale", str(req["n"])])
            if cmd == "set-profile":
                return self._change(f"set-profile={req['profile']}", ["up", "--profile", req["profile"]])
            if cmd == "node-state":
                args = ["set", "node", req["node"], req["state"]] + (["--reason", req["reason"]] if req.get("reason") else [])
                return self._change(f"node-state={req['node']}:{req['state']}", args)
            if cmd == "submit-job":
                args = ["submit", req["node"], "--gpus", str(req["gpus"]), "--duration", str(req["duration"])] + (
                    ["--user", req["user"]] if req.get("user") else []) + (["--work", req["work"]] if req.get("work") else [])
                return self._change(f"submit-job={req['node']}:{req['gpus']}gpu", args)
            if cmd == "ticket-bot-set":  # the page's Ticket bot sheet: `benchctl set ticket-bot`, applied by the running bot within one cycle
                args = ["set", "ticket-bot"]
                for k in ("every", "resolve", "ignore", "reopen"):
                    if req.get(k) is not None:
                        args += [f"--{k}", f"{req[k]:g}"]
                return self._change("ticket-bot-set", args)
            if cmd == "refresh-jira-licence":  # the page's button: restart the real Jira, whose test licence counts from its start
                return self._change("refresh-jira-licence", ["refresh", "jira-real-licence"])
            if cmd == "lab-validate":  # issue 552: P5 one-shots (throwaway slurmctld and slurmdbd, promtool, kubectl), one at a time, L0-L1 only
                if (err := self._lab_missing(req)):
                    return err
                if req.get("side", "baseline") != "baseline":
                    return {"ok": False, "error": "the candidate side is not available yet (issue 553)"}
                if self._change_busy():
                    return {"ok": False, "error": "a change is already running: wait for it, one lab run at a time"}
                if self.ladder.level > CHANGE_MAX_LEVEL:
                    return {"ok": False, "error": f"refused at L{self.ladder.level}: lab runs are paused (GV-8)"}
                adm = self._admit(LAB_VALIDATE_MB)
                if not adm.get("ok"):
                    return adm
                return self._change(f"lab-validate={req['name']}", ["validate", "lab", req["name"], "--run-here"])
            if cmd == "slurm-step":
                what = req["name"]
                args = (["set", "slurmd", req["node"], what.removeprefix("slurmd-")] if what.startswith("slurmd-")
                        else ["set", "slurmctld", "restart"] if what == "slurmctld-restart" else ["remove", "jobs"])
                return self._change(f"slurm-step={what}" + (f":{req['node']}" if req.get("node") else ""), args)
            if cmd == "k8s-step":  # issue 386: a scenario's Kubernetes step, validated in control.py and again by benchctl; kubectl runs as the user
                do = req["do"]
                return self._change(f"k8s-step={','.join(sorted(do))}", ["set", "k8s-step", json.dumps(do, sort_keys=True)])
            if cmd in ("lab-apply", "lab-restore"):  # issue 553: only at L0-L1 (in _change), one change at a time, audit-logged there
                if (err := self._lab_missing(req)):
                    return err
                if cmd == "lab-apply":
                    return self._change(f"lab-apply={req['name']}:{req.get('side', 'baseline')}", ["apply", "lab", req["name"], "--side", req.get("side", "baseline"), "--execute"])
                return self._change(f"lab-restore={req['name']}", ["remove", "lab", req["name"], "--execute"])
            if cmd == "apply-plan":
                args = ["up", "--cpu-nodes", str(req["cpu_nodes"]), "--gpu-nodes", str(req["gpu_nodes"]),
                        "--gpus-per-node", str(req["gpus_per_node"]), "--app-mb", "0"]  # the page is used while the app runs
                for part in sorted(PLAN_PARTS):
                    args += ["--with" if part in req["parts"] else "--without", part]
                if req.get("bmc_nodes") is not None:
                    args += ["--bmc-nodes", ",".join(req["bmc_nodes"])]
                if req.get("bmc_groups") is not None:
                    args += ["--bmc-groups", ",".join(req["bmc_groups"])]
                if req.get("bcm_k8s") is not None:
                    args.append("--bcm-k8s" if req["bcm_k8s"] else "--no-bcm-k8s")
                if req.get("controller") is not None:
                    args.append("--controller" if req["controller"] else "--no-controller")
                if req.get("login_nodes") is not None:
                    args += ["--login", ",".join(req["login_nodes"])]
                for key, flag in (("k8s_nodes", "--k8s-nodes"), ("k8s_cpu_nodes", "--k8s-cpu-nodes"), ("dcgm_nodes", "--dcgm-nodes")):
                    if req.get(key) is not None:
                        args += [flag, str(req[key])]
                return self._change(f"apply-plan={req['cpu_nodes']}cpu+{req['gpu_nodes']}gpu", args)
        return {"ok": False, "error": "unhandled"}
