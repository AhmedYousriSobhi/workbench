# ADR 0006: the scenario engine runs in the host CLI, not in a container

Status: accepted (default; revisit with the Web UI)

## Context
SPEC C-9 lists a `scenario-engine` component (P5 container). Its steps must reach the mocks' `/sim/inject`
endpoints and drain Slurm nodes (`scontrol` inside slurmctld). A container would need the Docker socket for the
second part, which the project forbids (CLAUDE.md: containers stay unprivileged, no Docker socket).

## Decision
The engine is `benchctl/scenario.py`, run by `benchctl scenario`. It talks HTTP to the localhost-published inject
ports and uses `docker exec` for `scontrol`, like the rest of `benchctl`. No new container, no new privilege.
The `scenario-engine` entry in the compose catalog stays unbuilt (skipped by `up`).

## Addendum: the placeholders are gone (issue 473)
The `scenario-engine`, `user-sim` and `ticket-bot` catalog entries, their empty `components/` folders, the `scenarios` and `load` parts
and the `--simulation` option are removed; so is the `ticket-bot` scenario target (`gpu-xid-storm` no longer has a ticket-bot step).
Load is the login node's `user_sim.py` (`benchctl load on|off`). Addresses 13 to 15 stay reserved and unused. A future ticket bot runs
on the login node and gets its own issue. Profile budgets fell by the 60 MB the engine's cap used to count.

## Addendum: personas, failures and a daily rhythm (issue 680)
`user_sim.py` gets three opt-in behaviours, all inside the one process on the login node (no container, no extra memory): `--personas`
(the `persona:` label of each `sim.yaml` user picks a job mix: GPU share, GPUs, CPUs, length, a peak hour; some jobs end with exit 1 and some
are `scancel`led by their owner), and `--day SECONDS` (a pure `rhythm(hour, peak)` multiplies the arrival rate, one simulated day lasting
SECONDS real seconds; `benchctl load on --personas --day 600`). Without them nothing changes. The 20-pending cap stays, the cancel list is
capped at 40, and the governor's L1 flag still pauses arrivals. The mix, rhythm and plan are pure functions of a seeded RNG and the hour, so
unit tests need no cluster. A persona unknown to the table gets the default mix. The ticket bot is a separate issue (#681).

## Addendum: the ticket bot (issue 681)
The ticket bot is a second small script on the login node, `images/login/ticket_bot.py`, started by `benchctl load on --tickets` the way the demo client is (copied in with `docker cp`, so no rebuild; no container, no extra memory beyond a stdlib process). It talks only to jira-mock over REST (comments, transitions, assignee, search; no new endpoint), never to a real Jira. It is a separate process from `user_sim.py` because it does no Slurm work and must be switchable alone. Decisions are a pure `Bot.step` over a seeded RNG, so tests need no cluster; the rhythm curve is the same as the simulator's (a test keeps them equal). Flows and rate (assign, start, comment, resolve after N seconds, some unassigned, some reopened; one action per 120 s) are the research recommendation, not yet confirmed by the owner, and are settings.

## Consequences
- The Web UI (W-3: governor socket only) cannot run the engine itself. Options when the UI is built: the UI
  backend runs scenarios in-process as the unprivileged `workbench` user (only the HTTP targets), or the governor
  gains a narrow `scenario` socket command. Decided in the UI issue.
- Slurm steps need a user in the `docker` group, same as `benchctl up`.

## Revisit when
Steps need something only a long-running service can do (schedules, concurrent scenarios).

## Addendum: user simulation scope (issue 683)
Decided 2026-11-14: personas, failure behaviour and a daily rhythm run in the existing simulator process (no new
container, same concurrency cap), tracked in issue 680. The ticket bot is a separate issue, 681. Neither is built yet.

## Addendum: node selectors, a fault model, expect coverage (issue 470)
Decided 2026-11-14. Three changes to the scenario language, all inside `benchctl/scenario.py` and two small modules, no new process:
- **Selectors** (`benchctl/selectors.py`): a scenario names nodes as `first gpu node`, `second cpu node`, `any 2 gpu nodes`, `all gpu nodes` (`gpu`, `cpu`,
  `k8s gpu`, `k8s cpu`), alone in a list or in braces inside a text. They are resolved against `sim.yaml` when the CLI or the page loads the scenario
  (`scenario.load(name, sim=...)`); "any N" is the first N, so runs repeat. Too few nodes of a kind is an `invalid:` error from `--dry-run`. A test fails
  when a shipped scenario writes a node name in `steps` or `expect`; free text such as `description` may. A selector is resolved only as a whole value or in braces; a bare phrase inside a longer string (a Jira `jql`) is sent literally, so write `labels = {second cpu node}` (resolving free text would turn prose into node names); `test_no_selector_phrase_survives_resolution_in_any_shipped_scenario` fails when one remains after resolution on the default, 2-cpu and 0-gpu clusters (issue 772).
- **Fault model** (`benchctl/faultmodel.py`): a `fault` step (`inject: NAME` or `clear: NAME`, `nodes`) expands in `plan()` into the physical effects of one
  fault (exporter and DCGM, Redfish event log, BMC), so a scenario injects the root cause and asserts what the cluster does (NHC drains, `node_watch` and the
  engine's fault side effects file the ticket) instead of scripting the reaction. The expansion yields ordinary steps, so the timeline, the page preview and
  the side effects need no change. Shipped: `gpu-fell-off-bus`, `fan-failure`, `ib-port-down`, `nic-flap`. `gpu-xid-storm` now injects only the cause and asserts
  both drains and the ticket. The BCM mock has no health-check state, so no fault writes there.
- **Expect coverage**: `fan-failure` and `gpu-xid-storm` assert the ticket the fault files (and the drains, for the GPU fault). Scenarios with no `expect` stay listed in
  `tests/test_scenario.py` (`NO_EXPECT`, with a reason each, a list that can only shrink), among them faults felt by the client only (Jira and SSH faults, expired
  certificates and tokens) and `preempt-burst` and `reboot-asap`, whose observable state the owner has not yet named (issue 732).

## Addendum: expectations are relative to the run (issues 833, 836, 839)
Decided 2026-11-16. `run()` used to watch every `expect` from the start and pass it the first moment it held, so a check that something survived a fault
passed before the fault, and a Jira check passed on tickets left by an earlier run.
- **Window**: `after: T` starts watching at T, `at_end: true` once every step has been applied; `within` counts from that moment (backward compatible: both
  default to the start). `after` alone is one look. `validate` checks the arguments (`expect_problems`); it did not look at `expect` before.
- **Exact state**: `exact: true` on `slurm.node_state` compares the whole `sinfo %T` state; the default stays a substring, so the shipped scenarios that
  say `drain` are unchanged.
- **Jira, tickets of this run only**: before the first step the engine lists the tickets of each Jira an expectation asks (mock or `target: real`) and the
  Jira expectations skip those. Chosen over a reset step (the mock has `tickets: {action: reset}`, the real Jira does not, and a reset would delete what the
  client under test already holds) and over a run-start timestamp (the mock stamps `created` to the second and its JQL `created >=` has minute resolution,
  and the host and the mock are two clocks). Identity is key plus `created`, because a reset restarts the keys. A Jira that cannot be read at the start gives
  an empty snapshot.
- **Survive scenarios**: SC-19, SC-21, SC-44 and SC-39 assert after the fault. SC-20 asserts what happens (`down*` after `SlurmdTimeout`, job requeued), not
  that the job survives.

## Addendum: bounded stress-ng jobs (issue 233)
Decided 2026-12-02 (autonomous session; the defaults below are open to the owner's review). A synthetic job can run `stress-ng` instead of `sleep`,
so a node's CPU and memory follow its jobs, not only its Slurm state. **Opt-in; the default stays `sleep`.**
- **Switch**: `benchctl load on --work stress` and `benchctl submit NODE --work stress`; or `jobs: {work: stress}` in `sim.yaml`, which the flag
  overrides (`--work sleep`). The governor's `submit-job` takes an optional `work`, `sleep` or `stress` only (SPEC 4a, W-3), and passes `--work` on;
  the page sends none yet, so its jobs follow `sim.yaml`.
- **One job script**: `job_wrap`/`stress_wrap` in `images/login/user_sim.py` (stdlib, copied in with `docker cp`, so no rebuild of the login node).
  `benchctl/workload.py` loads that file for `submit`, so the simulator and `submit` cannot drift.
- **Time**: `stress-ng --timeout` is the job's own length, which is under its `--time` (minutes rounded up plus one or two), so Slurm never has to
  kill it. A failing persona job runs a quarter of its length, then exits 1, as with `sleep`; a stress job that ends on its own exits 0.
- **CPU**: `min(cpus, cpu_workers)` workers at `cpu_load` percent; defaults 1 worker at 25%, so a job costs at most a quarter of a host core. The
  node containers have no CPU limit and about 12 jobs run at once at the default rate and length, so a worker per allocated CPU at 100% would
  saturate the workstation and slow the client under test. `cpu_load` 1 to 100, `cpu_workers` 1 to 8.
- **Memory**: one `--vm` worker that touches its pages once and then waits (`--vm-hang 0`: memory without a second busy core). Its size is the
  smallest of `mem_mb` (default 32, 0 to 1024), a quarter of the node's `job_memory_mb` (default 128; checked in `benchctl`), and, read by the job
  when it starts, a quarter of what the node container has free above 32 MB (`memory.max - memory.current` of its own cgroup). Jobs sharing a
  node each take a quarter of what is left, so together they never fill it; under 4 MB the job runs its CPU worker only. The node's job room is
  already in its limit and in the declared per-node cost (`memory.PER_NODE_MB["slurmd"]`), so stress jobs stay inside the profile budget (G2).
  No `--mem` is added to `sbatch`: that would change scheduling for every job.
- **Ladder**: the governor watches host memory and PSI; stress memory stays inside node limits that admission already counted, and no node
  reaches its limit (no OOM, no reclaim stall), so the default bounds do not raise the level. Should a node still run out, the job has raised
  its own `oom_score_adj` to 1000 and runs `--oomable`, so the kernel kills the stress worker, not slurmd, and it does not restart. At L1 the
  simulator still stops new arrivals (the flag, issue 476); at L2+ the governor freezes containers, stress jobs with them.
- **Old images**: `stress-ng` is in `images/node-base`'s single apt layer (ADR 0014 addendum). A node built before it has no `stress-ng`; the job
  then sleeps for its length, so `--work stress` never breaks the queue. The image size it adds (its Ubuntu package depends on a few graphics libraries) is not measured yet; it costs disk, not memory.
- **Not done**: `time_dilation` (C-13) is not applied to the simulator's job lengths, as before; scenario `submit:` steps and the page's Workload
  card have no `work` choice of their own yet (they follow `sim.yaml` `jobs.work`). Unit-tested with a stand-in `stress-ng` and a fake cgroup (it charges only `--vm-bytes`: that stress-ng's own processes fit in the 32 MB
  reserve is checked only by the live test); `tests/real/test_stress_jobs_real.py` is written and not run; the image with stress-ng is not built in this change.
