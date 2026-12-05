<p align="center"><img src="../assets/art/10-reference-hero.svg" alt="The command grammar as three chips: verb, resource, name" width="720"></p>

# 10. Reference

**In 30 seconds:** every command is `benchctl VERB [RESOURCE] [NAME]`. This page lists each verb, flag and file. Look here when you know what you want and need the exact spelling.

## The command: `benchctl`

One command, one grammar, like `kubectl`: **`benchctl VERB [RESOURCE] [NAME] [flags]`**.

Run it as `./scripts/benchctl` (no activation needed), or as `benchctl` once the venv is active.

**Tab completion** covers verbs, resources, node and service names, profiles, scenarios, users, parts, `-o` formats and `-l`/`--sort-by` keys.
- Install it once, with no sudo: `benchctl completion install`. Then open a new terminal. `benchctl start` offers it too.
- Undo it: `benchctl completion remove`.
- Print the script: `benchctl completion bash|zsh|fish`.

A wrong profile, node or scenario gets one message with `Did you mean` and the valid values.

What each verb does not do, exit codes, and what to use in a script: [the verbs guide](../guides/benchctl-verbs.md).

| Verb | Does |
|---|---|
| `submit NODE [--gpus N] [--cpus N] [--duration S] [--user U] [--work sleep\|stress]` | submit a `sleep` job pinned to the node as a simulated user (the node panel's Workload buttons, through the governor); `squeue` lists it and its GPUs show busy. `--work stress` runs bounded `stress-ng` instead, so the node's CPU and memory follow the job (`sim.yaml` `jobs:`, see the client-testing guide) |
| `load on [--rate N] [--duration S] [--seed N] [--personas] [--day S] [--work sleep\|stress] [--mocks] [--mock-rate N] [--tickets] [--ticket-every S] [--ticket-resolve S]` / `load off` | simulated users (`alice`, `bob`) submit cpu jobs and GPU jobs at random (Poisson arrivals, default 6 a minute, about 2 min each) so `squeue` and the node states have a live queue; off by default. `--personas` adds persona job mixes with failing and cancelled jobs, `--day S` a daily rhythm over a simulated day of S seconds, `--work stress` bounded `stress-ng` CPU and memory in every job instead of `sleep` (see the client-testing guide). `--mocks` also starts a demo client on the login node that calls Jira, BCM and the BMC farm (default 30 requests a minute, its own User-Agent `workbench-demo-client`), so the Traffic tab's links and the request river have counted requests; `--tickets` also starts the ticket bot: fake engineers assign, work, comment on and resolve the alert tickets in jira-mock (never a real Jira), one action about every 120 s, some left unassigned and some reopened (see the client-testing guide); `load off` stops all |
| `set jira-activity on|off [--every S] [--seed N]` | the Jira mock's background team: moves tickets along the workflow, comments, reassigns, reopens, files new ones (on by default, about every 45 s) |
| `remove teleport-state [-y]` | forget the Teleport cluster (data and saved identity); see [Keep or reset the Teleport cluster](04-nodes-and-shells.md#keep-or-reset-the-teleport-cluster) |
| `get checks` / `add check NAME ...` / `set check NAME ...` / `remove check NAME` / `validate checks` / `reload checks` | add, change, remove, validate and deliver the node health checks; see [NHC checks](../guides/nhc-checks.md) |
| `set node NAME off|on|down|resume` | `off`/`on` do what the page's Power off/on do: the BMC, BCM and GPU metrics follow and the container freezes or thaws so Slurm detects it down or back by itself (through the governor); `down`/`resume` set the Slurm state by hand |
| `start [--profile P | --with PART ... | --ticketing jira --hardware bmc,bcm ... | --addons]` | machine check, venv, governor (as you), cluster, web page; default profile `min`; category flags `--workload --accounting --monitoring --ticketing --hardware --access --simulation` and `--addons` (every optional part) build a selection ([guide](../guides/choose-workbench.md#parts-by-category)); also on `up`, `apply`, `plan`; `--login MODE,MODE...` sets the login nodes ([guide](04-nodes-and-shells.md#login-nodes-how-many-and-how-each-one-lets-you-in)) |
| `stop` | stop the web page, the cluster and your own governor |
| `open` | print the login link, open a browser if there is a display |
| `get nodes\|services\|profiles\|scenarios\|workbench [--json \| -o json\|name] [-l SEL] [--sort-by COL] [-w]` | list what exists, filter (`-l kind=gpu`), sort, redraw; `nodes` shows every node `sim.yaml` defines and its state (`absent` = not started) |
| `get endpoints\|faults\|traffic [--json]` | where to connect and where each credential lives; what is wrong now (nodes, expired certificates or tokens, a Jira failure mode); who called which mock |
| `describe workbench [--json]` / `get alerts` / `wait ready\|node-state\|alert\|scenario` | one-call overview for an agent; Prometheus alerts; block until something is true (exit 0 met, 1 timeout, 2 precondition) |
| `serve mcp` | serve the verbs to an AI agent over MCP (stdio); needs `pip install -e '.[mcp]'` |
| `BENCHCTL_AGENT=1 benchctl ...` | agent mode: one-line coded errors, `--yes` required for destructive verbs, logs in a file; see the verbs guide |
| `describe node NAME [--json]` | everything known about one node: container, Slurm, jobs, GPUs busy/idle, BMC |
| `ssh [USER@]NODE [-- CMD]` | `benchctl ssh cn001`: a root shell on the node (docker exec). `benchctl ssh alice@cn001`: a real SSH login as that simulated user, through the first login node that takes a key (not for a Teleport-only cluster: use `tsh`). A command after `--` runs instead of a shell |
| `exec NODE [-u USER] [-- CMD]` | shell on a node, or one command: `benchctl exec gpu001 -- ls /dev/workbench-gpu0` (the GPUs are simulated; `nvidia-smi` is a stand-in fed by the GPU metrics) |
| `logs NODE [-f] [--tail N]` | container log of a node or service |
| `plan [selection]` | estimate the memory a workbench needs against free memory; exit 1 if it does not fit ([guide](../guides/choose-workbench.md)) |
| `up --profile P` | pre-flight, governor admission, ordered start (default profile `std`) |
| `down [-n] [-y]` | stop and remove the `workbench` project only; asks first in a terminal, `-n` only lists |
| `scale N [--profile P] [-n] [-y]` | change the compute node count; asks before removing nodes in a terminal, `-n` only says what would change |
| `up --cpu-nodes N --gpu-nodes N [--gpus-per-node N] [--with PART] [--without PART] [-f FILE]` | the same by selection: estimate first, build only if it fits |
| `apply -f FILE` | build the workbench a file describes |
| `scenario list` / `scenario run NAME|SC-nn [--speed N] [--dry-run] [--json]` | list scenarios; play one, exit 1 on failure |
| `export profile [-o FILE] [--bmc] [--user U] [--name N] [--format ID] [--configured]` | write the running cluster as a client profile file (also the page's **⇩ Export** button) ([guide](../guides/export-profile.md)) |
| `export test-report [RUN] [--json] [-o FILE]` | a report of the page's last scenario run, to attach to a bug report: Markdown, or `--json` (the page's **Markdown** and **JSON** buttons make a similar report; the command adds the node states, faults and alerts as at export and cleans paths and addresses out of messages) ([guide](../guides/client-testing.md#attach-a-test-report-to-a-bug-report)) |
| `ssh-key install\|remove` | put the login key under `~/.ssh` for clients that only read there |
| `status [--socket S]` | governor level, signals, recent actions, then whether the cluster and the web page run |
| `check` | machine check before building (OS, RAM, disk, Docker, ports); exit 1 if not ready |
| `doctor` | host prerequisites and container safety; exit 1 on any failure |
| `preflight --profile P` | would this profile fit in free memory now |
| `diag [--out F]` | masked diagnostics tarball |
| `compose --profile P` | generate `compose/generated/docker-compose.yml` |
| `benchctl measure run LABEL [--duration S] [--interval S]` | sample memory to `docs/measurements/` |
| `benchctl measure app --match NAME [--pid N] [--duration S] [--save]` | measure the app under test (PSS of all its processes): peak, typical, suggested `--app-mb`; `--save` keeps it as this machine's reserve |
| `benchctl measure report IDLE [LOADED]` | markdown table with suggested budgets |

`benchctl COMMAND --help` shows the exact flags. All the planned verbs of ADR 0015 now exist.

## Scripts

| Script | Does |
|---|---|
| `scripts/sync_wiki.py --out DIR \| --push` | generate the GitHub Wiki from `docs/`, or sync it to the wiki repository ([how](../guides/github-wiki.md)) |
| `scripts/check-machine.sh` | stdlib-only machine check, before any build |
| `scripts/install-governor.sh [--uninstall\|--print\|--with-oomd\|--oomd-only\|--without-oomd\|--print-oomd]` | optional root governor service and systemd-oomd backstop (sudo) |
| `scripts/install-hooks.sh` | git hooks for contributors (no sudo) |
| `scripts/validate.sh` | lint, tests, privacy scan: run before every commit |
| `scripts/verify.sh [--changed [BASE] [--explain]] [--full [--with-jira]] [--serial] [--trust-ci] [--revalidate] [--skip-browser] [--unit NAME [--clean]] [--install-nightly [HH:MM] \| --remove-nightly]` | validate (in the background next to the live tests; skipped when it passed for this exact tree) plus real-host tests, with seconds per step and a `SLOW` line. `--changed` before a PR to `dev`, `--full --with-jira` before `dev` to `main` and nightly |
| `scripts/impact.py [--explain]` | which live-test modules a change reaches (`tests/real/impact.yaml`); an unmatched path selects all |
| `scripts/real-test.sh` | real-host tests |
| `scripts/ui_shots.py [OUTDIR]` | screenshots and checks of the web page |
| `node --test "webui/tests/js/*.test.mjs"` | the web page's JavaScript tests (Node 22 or newer; `validate.sh` runs them) |
| `scripts/check-privacy.sh` | scan for personal data before publishing |
| `scripts/check-identity.sh` | refuse a wrong or placeholder git identity before a commit or push |

## Other entry points

| Command | Does |
|---|---|
| `.venv/bin/python -m webui [port]` | the web page (default 8088) |
| `http://127.0.0.1:8088/help/` | these pages inside the web page, with search (needs the login) |
| `python -m governor [flags]` | the governor (`--dry-run`, `--once`, `--user-mode`, `--socket`, `--metrics-addr`, `--grafana-url`, `--thresholds`, `--sim`, `--no-psi-trigger`, `--workdir`, `--refresh-interval`, `--no-watchdog`) |
| `fidelity-vm/bin/up.sh`, `down.sh` | the deferred VM scaffold (ADR 0033) |

## Ports (127.0.0.1, except 9401)

| Port | What |
|---|---|
| 8088 | web page |
| 8080 | jira-mock |
| 8081 | bcm-mock |
| 8000 | bmc-farm (Redfish, `/sim/inject`) |
| 9400 | gpu-exporter-farm |
| 3000 | Grafana (admin / admin) |
| 9090 | Prometheus |
| 9093 | Alertmanager |
| 9401 | governor `/metrics` (on the docker bridge address, so Prometheus can scrape it) |

## Environment variables

| Variable | Used by | Meaning |
|---|---|---|
| `BENCHCTL_UI_PORT` | `benchctl start` | web page port (default 8088); when a page already runs on another port, `start` restarts it on this one |
| `BENCHCTL_GOVERNOR` | `benchctl start` | `auto`, `user`, `system` or `off` |
| `WORKBENCH_GOV_SOCKET` | `benchctl`, web page | governor socket path override |
| `WORKBENCH_GRAFANA_TOKEN` | governor | token for annotations (set by `benchctl start`; never put it in files) |
| `COV_FLOOR`, `PYLIBS` | `validate.sh` | coverage floor, tool directory |

## Files and directories

| Path | What |
|---|---|
| `sim.yaml`, `profiles/` | topology and profiles |
| `scenarios/` | fault scripts |
| `compose/generated/` | generated compose file, secrets, `ui.pid`, `ui.log`, `governor.log` (not committed) |
| `docs/measurements/` | memory measurements (not committed) |
| `docs/adr/` | decision records |
| `/run/workbench/gov.sock` | root governor socket; the rootless one is under `$XDG_RUNTIME_DIR/workbench/` |

## Container names

`workbench-<service>-1`: `slurmctld`, `slurmrestd`, `mariadb`, `slurmdbd`, `bmc-farm`, `bcm-mock`, `jira-mock`,
and one per node (`cn001`, `gpu001`, ...).

## Glossary (short; the full list is [chapter 12](12-glossary.md))

| Term | Meaning |
|---|---|
| Profile | a named set of components with a memory budget |
| Governor | the host process that protects memory |
| PSI | Linux pressure stall information; the governor's main signal |
| Level L0-L5 | the governor's escalation ladder |
| Class P0-P6 | container priority; the highest number is acted on first |
| Scenario | a named, timed list of faults |
| Mock | a program that imitates one service's API |
| Fidelity VM | deferred (ADR 0033) |

## Learn more

- [Which command do I use?](11-which-command.md)
- [The verbs guide](../guides/benchctl-verbs.md)
- [Glossary](12-glossary.md)
