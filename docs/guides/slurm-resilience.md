<p align="center"><img src="../assets/art/guide-slurm-resilience-hero.svg" alt="A job process on a node outliving a restarted daemon" width="720"></p>

# Slurm resilience: what a running job does when the daemons change under it

**In 30 seconds:** start a real job, break a Slurm daemon under it, and read a trace of what Slurm logged and what the job did at every step.

## Do it

```bash
./scripts/benchctl up --profile min
./scripts/benchctl scenario run slurmd-restart-mid-job --trace
```

Real Slurm is worth its cost for cases a mock cannot reproduce (ADR 0025). These four scenarios start a real job on a
node and then break something under it, and `--trace` prints what Slurm logged and what the job did at every step.

## Run one

```bash
./scripts/benchctl up --profile min                          # first run after an update rebuilds the node image (slurmd-run)
./scripts/benchctl scenario run slurmd-restart-mid-job --trace
```

| Scenario | What it does | What to learn |
|---|---|---|
| `slurmd-restart-mid-job` | kills `slurmd` on `cn001`, the supervisor starts it again, under a running `sleep` job | does `slurmstepd` survive and the job stay RUNNING |
| `slurmd-disabled-mid-job` | keeps `slurmd` down for 45 s, then starts it | the node turns not-responding, then `down*` after about twice `SlurmdTimeout`, and the job is requeued (a 45 s outage does not keep it; the orphaned `slurmstepd` is gone when `slurmd` returns); the node then returns |
| `slurmctld-restart-mid-job` | restarts the `slurmctld` container with a real job on `cn001` and a simulated GPU job on `gpu001` | the nodes keep the work; slurmctld recovers state from `StateSaveLocation` |
| `drain-mid-job` | drains `cn001` under a 40 s job | the job finishes; the node shows `draining`, then `drained` |
| `slurmctld-outage` | stops the `slurmctld` container for 60 s with a job running on `cn001`, then starts it | every client command fails with `Unable to contact slurm controller`; the node keeps the job; slurmctld comes back from its saved state (CLI only) |
| `slurm-node-states` | puts `cn002` in a maintenance reservation, `cn001` in a plain one, marks `cn003` `FAIL`; all back at 120 s | `sinfo` shows `maint`, `reserved` and `fail`; a job pinned to `cn002` pends with `ReqNodeNotAvail, May be reserved for other job` (CLI only) |

Two job kinds, both made like `benchctl submit` (a `sleep` for `duration` seconds): a **real** job is a process on
`cn001` under a real `slurmstepd`. A **simulated** job is one on `gpu001` with `gpus: 2`: its GPU figures come from
the exporter following the Slurm allocation ([GPU metrics follow Slurm](client-testing.md)). Keep real jobs inside the
governor's memory budget.

The command refuses to start when the governor admits no new work (memory level L2 and above, GV-9) and says so; free memory
and run it again.

## Run one from the web page

Open **Test run**, tick **Slurm trace**, press **Play**. The page has no Docker access (SPEC W-3), so everything
goes through the governor: the job and daemon steps (`slurm-step`, `submit-job`) and the read-only trace
(`slurm-trace`, which runs `benchctl get trace`). Kubernetes steps (`down`, `up`, `cordon`, `uncordon`, `pod`, `delete_pod`, `scale`) go the same way (`k8s-step`); the rest of the `k8s` keys stay CLI only. The governor must have been started with `--workdir` (`benchctl start`
does that); without it the steps show **skipped** and the Slurm trace box is refused with that reason.

The page's trace has one entry per step, shown under the timeline. The text is the same as in the terminal.

The governor does each step in the background. Entry *i* therefore covers everything between running step *i* and running step *i+1* (the last one ends with the run). The first entry appears when the second step starts.

| Need | Command |
|---|---|
| the raw JSON at any time | `./scripts/benchctl get trace --node cn001 --since 60` |
| one step by hand | `benchctl set slurmd cn001 restart\|stop\|start`, `benchctl set slurmctld restart`, `benchctl remove jobs` |

## Reading the trace

After each step the trace prints `before:` and `after:` (job states from `squeue`, and per node the `slurmd` and
`slurmstepd` process ids), and between them the new log lines, labelled `slurmctld`, `slurmd` or `slurmstepd`:

```
[  15.0s] ok      slurm {"slurmd_restart": ["cn001"]}
  before: jobs: 7 RUNNING cn001
    cn001: slurmd=7 slurmstepd=112
  log slurmd      cn001   slurmd: Slurmd shutdown completing
  log slurmd      cn001   slurmd: slurmd started on ...
  after:  jobs: 7 RUNNING cn001
    cn001: slurmd=190 slurmstepd=112
```

What to look for:

- **`slurmstepd` pid unchanged** across a `slurmd` restart: the job's step process outlived the daemon. A new pid or `none` means the step died with it.
- **`slurmd` pid changed**: the restart happened. `none` means it is held down (`slurmd-disabled-mid-job`).
- **`slurmctld` lines `Node cn001 not responding`, `set DOWN`** come about 30 s after `slurmd` stops (`SlurmdTimeout=15`).
- **`squeue: no answer from slurmctld`** is expected for a few seconds after `slurmctld_restart`; the jobs return from the saved state.
- **`slurmd` lines `Reattach`/`stepd` after start** show slurmd finding the surviving steps again.

The live test `tests/real/test_slurmresilience_real.py` asserts these on the containers. Where Slurm disagrees with
its documentation the failing message says what was expected and what was seen; the finding is then written below.

## Observed behaviour

First live run (2026-11-13, `./scripts/verify.sh --unit slurmresilience --clean`, started from a stopped stack): **7 passed, 1 skipped in 130 s**, with the test timers on (`SlurmdTimeout` 10, `HealthCheckInterval` 15; see CLAUDE.md). Nothing disagreed with Slurm's documentation, so there is no deviation to record.

What the seven passing tests checked on the containers:

- `slurmd` is not PID 1, so it restarts without the container.
- A `slurmd` restart leaves `slurmstepd` and the job running.
- `slurmd` down for a while marks the node not responding, and it returns with the job.
- A `slurmctld` restart keeps jobs and nodes.
- A simulated GPU job keeps its GPUs busy across a `slurmctld` restart.
- A drain under a running job lets the job finish.
- The shipped scenarios run and trace.

The two slowest were the drain test and the shipped scenarios, about 44 s each; the rest took 12 s or less.

The first run's output did not name the skipped test (since issue 639 `verify.sh` and `real-test.sh` run pytest with `-rs`, and `verify.sh` prints each `SKIPPED file:line: reason` line under the step, so a skip is named). The only skip in the module is the governor test (`test_the_governor_runs_the_steps_and_serves_the_trace_for_the_page`), which skips when no governor answers, so that was the one to check. It has since run: with the root governor service (restarted after the fix in issue 825), `./scripts/verify.sh --unit slurmresilience` passed 6 unit and 8 live tests, including this one, which first failed because the service spawned `benchctl` with the system Python and now passes. To cover it yourself, start a governor with `benchctl start` (no sudo) or use the root service; with neither, `verify.sh` prints the skip and `SKIP-ALL`/`NOTE` lines (issue 818).

## Limits

- ADR 0002 turns cgroups off (`CgroupPlugin=disabled`, `task/none`, `proctrack/linuxproc`): step cleanup and out-of-memory kills differ from a production site, and a step process that escapes tracking is not killed with the job.
- `slurmd` runs under `slurmd-run` (a small supervisor), not as PID 1, so it can restart without the container. Do not stop it any other way: a bare `docker stop` of a node still stops everything, as a power cut would.
- `slurmctld` is the container's main process: restarting it restarts its container, including the helper that follows allocations for the GPU exporter.

## Scenario steps

`target: slurm` accepts, besides `drain`, `down`, `resume`, `power_off`, `power_on`:

| `do` key | Effect |
|---|---|
| `submit: {node, user, gpus, duration}` | the job `benchctl submit` makes: `sleep` for `duration` s as that user (default the first in `sim.yaml`), pinned to `node` |
| `cancel: true` | cancel every job of `alice` |
| `slurmd_restart: [nodes]` | kill `slurmd`; the supervisor starts it again |
| `slurmd_stop: [nodes]` / `slurmd_start: [nodes]` | keep it down / let it start |
| `slurmctld_restart: true` | restart the `slurmctld` container |
| `slurmctld_stop: true` / `slurmctld_start: true` | a controller outage: stop the container; start it and wait for `scontrol ping` (CLI only) |
| `fail: [nodes]` | `scontrol update state=FAIL reason=...`; `resume` clears it (CLI only) |
| `maint: [nodes]` / `reserve: [nodes]` / `unreserve: true` | a maintenance (`maint`) or plain (`reserved`) reservation for `users=root`, ending by itself after `duration` (default 1h); `unreserve` deletes both (CLI only) |
| `power_down: [nodes]` / `power_up: [nodes]` / `reboot: [nodes]` | Slurm's own power save and reboot (`scontrol power down|up`, `scontrol reboot ASAP`), through the BMC farm: [power-and-reboot.md](power-and-reboot.md). Not the same as `power_off`/`power_on` above, which kill and revive a node behind Slurm's back |

`expect` adds `slurm.job_state: {node, state, reason, within}` and `slurm.stepd: {node, alive, within}`; `slurm.node_state` takes `flags: true` to match a state flag such as `maint` ([scenarios](../manual/06-scenarios.md)). The CLI-only keys are skipped on the page with a reason. From the page they are done by the governor (see above); with no governor `--workdir` they are skipped.

## Under the hood

<p align="center"><img src="../assets/art/guide-slurm-resilience-diagram.svg" alt="Before and after a slurmd restart: the daemon pid changes, the step process pid and the job state stay" width="720"></p>

> [!HOOD]
> Real Slurm is worth its cost for cases a mock cannot reproduce (ADR 0025). The four scenarios use steps on target `slurm` (`submit`, `slurmd_restart`, `slurmd_stop`, `slurmd_start`, `slurmctld_restart`) and the read-only trace (`benchctl get trace`, `benchctl/slurmtrace.py`) prints `before:` and `after:` with job states and process ids plus the new log lines between them.
> `slurmd` runs under a small supervisor (`slurmd-run`), not as PID 1, so it can restart without its container. The cgroup plugins are off (ADR 0002), so step cleanup and out-of-memory kills differ from a production site.

Source: `benchctl/slurmtrace.py`, `benchctl/scenario.py`, `images/node-base/slurmd-run`, [ADR 0025](../adr/0025-slurm-is-real-the-rest-is-simulated.md), [ADR 0002](../adr/0002-slurm-from-source-no-extra-privileges.md)

## Tips

> [!TIP]
> Read the `slurmstepd` pid first. If it did not change across a `slurmd` restart, the job outlived the daemon.

## If it goes wrong

| Symptom | Try |
|---|---|
| The command refuses to start | the governor admits no new work (L2 and above); free memory and run it again |
| On the page the steps show skipped | the governor was not started with `--workdir`; use `./scripts/benchctl start` |
| `squeue: no answer from slurmctld` | expected for a few seconds after `slurmctld_restart` |
| `Unable to contact slurm controller` after a stopped run of `slurmctld-outage` | the controller is still stopped: run a one-step scenario with `{slurmctld_start: true}`, or `benchctl up` |

## Learn more

- [Power and reboot](power-and-reboot.md)
- [Scenarios](../manual/06-scenarios.md)
- [The governor](../manual/07-governor.md)
