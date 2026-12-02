# Plan: HPC UX and realism review (issue 998)

Status: outline; sections are filled one commit at a time. Nothing here is built or decided.

## Summary

To be written last: the verdict, the top ten recommendations and the decisions the owner must make.

## How this review was done

**Read:** README, [SPEC](../../SPEC.md), [AGENTS.md](../../AGENTS.md), the architecture pages, the manual, the getting-started
and client-testing guides, the client test worksheet, [progress.yaml](../progress.yaml), the ADR titles and
[ADR 0090](../adr/0090-decision-register-2026-11-19.md), the 59 files in `scenarios/`, the mocks in `components/`, the
generated Slurm configuration code, the committed screenshots in `docs/manual/img/`, and the open issues and PRs on 2026-12-02.

**Not done:** no stack was started, no Docker, no `verify.sh`, no live test, and the monitoring client was not used. Every
finding about the page comes from the screenshots (sample data) and the source; confirm it on the live page.

**Evidence tags:**
- **[repo]** a file in this repository was read; the path is given.
- **[verified]** a primary source (vendor or project documentation, a paper) was read; the URL is given.
- **[reported]** only a search summary or secondary source was read.
- **[judgement]** my experience of running large sites; to be confirmed.

**Severity:** High (a client tested here would learn the wrong behaviour, or the main purpose G5 is not shown to be met),
Medium (a real site shows it and a client is likely to read it), Low (nice to have). **Effort:** S (one PR, about one
session), M (two to four sessions), L (an epic or an owner decision first).

### Two labels on every realism item

The owner's rule is "client evidence first": issue 467 (more Redfish resources) was closed because the monitoring client
asked for none of them, and the worksheet says the client reads four GPU series and has no XID or InfiniBand handling
([worksheet](../guides/client-test-worksheet.md)). So every realism item below carries two labels:

- **Who sees it:** **G5** (a general monitoring client at a real site would observe it), or **G6/G7** (it helps the
  config lab or an agent, not the client test).
- **Feasible:** **yes**, or **constraint** (it needs privilege, a kernel module or real hardware that SPEC rules out;
  listed so nobody proposes it again, not as a gap to close).

### Already settled, not re-proposed here

- Multiple-slurmd and a merged mock hub: rejected ([ADR 0080](../adr/0080-multiple-slurmd-and-mock-hub-rejected.md), issue 457).
- Rootless Docker: rejected (issue 453). The fidelity VM: deferred ([ADR 0033](../adr/0033-defer-the-fidelity-vm.md)).
- More Redfish resources (467), the BCM REST monitoring API (468), kube-state-metrics and DCGM for KWOK (469): closed for lack of client evidence.
- The decisions of [ADR 0090](../adr/0090-decision-register-2026-11-19.md); the web page items of issue 861.
- Work in flight: Redfish conformance (PR 996, issue 230), BMC dialects (issue 997, PR 1000), Slurm FAIL, maintenance
  reservations and a slurmctld outage (issue 999), an `nvidia-smi` stand-in fed by the exporter (issue 1002),
  multiple clusters and per-cluster identity (epic 256), real entities (epic 254), real node_exporter (227), upstream NHC (228),
  stress-ng jobs (233), thousands of KWOK nodes (768).

## 1. UX of the tool itself

Three users: an engineer testing the monitoring client (G5), an ops engineer trying a change in the config lab (G6),
and an AI agent (G7). The agent path is the best served: one short file, one `describe` call, `--json` everywhere, stable
error codes ([AGENTS.md](../../AGENTS.md), SPEC AG-1 to AG-11). The human paths are where the cost is.

### 1.1 First run and time to a first useful result

| # | Finding | Evidence | Severity | Effort |
|---|---|---|---|---|
| U1 | Four places explain how to start: the README quick start (three commands), [getting-started](../guides/getting-started.md) (409 lines, which the README's table calls "A 10 minute walk-through"), manual chapter 2 and tutorial 1. A new user cannot tell which one is the path. | [repo] README "Read more" table; `wc -l` of the four pages | Medium | S |
| U2 | The first `start` compiles Slurm from source ("a few minutes", more on a laptop); this is the longest wait before anything is visible. No prebuilt image is published: the README says Slurm "is not redistributed" (ADR 0002). Whether a prebuilt image is allowed is a licence and policy question, not a code one. | [repo] getting-started "The first start is slow"; no `ghcr.io` reference in the repository | Medium | M, owner decision |
| U3 | Good: `plan` answers "will it fit" before a build, `REFUSED` explains itself, and the app's own memory (1024 MB, measured once) is counted. Keep this. | [repo] `benchctl/memory.py` `APP_MB` | none | none |
| U4 | Two lifecycle pairs do nearly the same thing: `start`/`up`(/`apply`) and `stop`/`down`. The guide explains the difference, but every new user has to learn it. | [repo] `benchctl --help` | Low | S (docs) |

### 1.2 CLI grammar and discoverability

| # | Finding | Evidence | Severity | Effort |
|---|---|---|---|---|
| U5 | `benchctl --help` lists 37 commands in one flat panel, in registration order. Typer can group them into panels (Start and stop, Look, Break and fix, Lab, Agents) with no runtime cost; `tests/test_cli_order.py` would change with it. | [repo] `benchctl --help` | Medium | S |
| U6 | Four verbs answer "is this machine and selection OK": `check`, `doctor`, `preflight` and `plan`. `preflight --profile X` and `plan` overlap most. | [repo] `benchctl --help` | Low | S |
| U7 | The grammar `VERB [RESOURCE] [NAME]` (ADR 0015) has exceptions: `scenario run NAME`, `scenario list` (and also `get scenarios`), `load on`, `ssh-key install`, `measure run`, while the lab uses `run lab NAME`. Two forms for one thing teach users to guess. | [repo] `benchctl --help`, `benchctl scenario --help` | Low | S, owner decision (ADR 0015) |
| U8 | There is no `validate scenario FILE`: the `validate` group checks health checks and labs only. A scenario author checks a file with `scenario run --dry-run`, which needs the name to be in `scenarios/`. | [repo] `benchctl validate --help` | Medium | S |

### 1.3 The web page

Issue 861 reviewed the page from the same screenshots. Its status on 2026-12-02, from its comments:

| 861 item | Status |
|---|---|
| A1, A2, A3, A4 (one stack-down message, no ticks when down, one services count, no action chips in the strip) | done (PRs 905, 910, 929; ADR 0089) |
| B2, B4, B5, B6, D1 to D4, E2 | done (PRs 905, 910) |
| B1 (three names: Topology, Infrastructure architecture, Cluster architecture) | open, owner wording; still visible in `web-infrastructure-light.png` |
| C1, C3 (small labels in the classic view, wire labels overlapping) | open, need a look at the live drawing |
| C2 (a "hide parts not in this cluster" switch), E1 (phone navigation) | open, owner decision |

New findings, not in 861:

| # | Finding | Evidence | Severity | Effort |
|---|---|---|---|---|
| U9 | The page has no queue view. Slurm jobs appear only as job ids inside one node's panel and as "0/8 busy" on a card. At a real site the first look is queue depth, pending reasons and partition use; for a tester it is the ground truth the client's Slurm panel should match. | [repo] `webui/static/js/node.js` (Reason and Jobs rows only); `web-infrastructure-light.png` | Medium | M |
| U10 | Firing alerts are not on Overview or under Needs attention. The CLI has `get alerts`, and the page only lists the Prometheus to Alertmanager link. "Did Prometheus fire, and when" is the reference a tester compares the client with. | [repo] `webui/static/js/homemodel.js` (no alert source), `webui/monitoring.py` | Medium | S |
| U11 | A scenario played from the page cannot check its own expectations: the page shows "skipped (CLI only)" and a command to copy. The page is where most testers press Play. | [repo] `web-scenario-running-light.png` | Medium | M, owner decision (W-3) |
| U12 | The page shows what workbench did and what the client called (Client's eye), but not what the client should have shown. That lives in a Markdown worksheet, and many rows say "Decide before the run". | [repo] [worksheet](../guides/client-test-worksheet.md) section 3 | Medium | M |

### 1.4 Scenario authoring

| # | Finding | Evidence | Severity | Effort |
|---|---|---|---|---|
| U13 | Only 30 of the 59 scenarios have an `expect` block, so half of them cannot pass or fail on their own; a tester has to read the timeline to know if the fault landed. | [repo] `grep -c '^expect' scenarios/*.yaml` | High | M |
| U14 | The manual's rule is "inject the cause, assert the reaction" ([manual 6](../manual/06-scenarios.md)), but the fault model has four faults (`gpu-fell-off-bus`, `fan-failure`, `ib-port-down`, `nic-flap`). Most scenarios still script the reaction themselves, for example `drain` in `node-down` and `client-stress`. | [repo] `benchctl/faultmodel.py`, [node-down.yaml](../../scenarios/node-down.yaml), `scenarios/client-stress.yaml` | High | M |
| U15 | `node-down` powers the BMC off, then drains the node in Slurm with reason "node down" after 5 s and expects `drain`. A real node that loses power stops answering, and Slurm marks it `DOWN*` (not responding) after `SlurmdTimeout`; nobody drains it. The worksheet row for the same scenario expects the node "down" and notes that the client's parser drops the `*` of `down*`. The scenario and the worksheet disagree, and the scenario teaches the wrong state. | [repo] [node-down.yaml](../../scenarios/node-down.yaml); `benchctl/slurmconf.py` (`SlurmdTimeout` 15, "a frozen node is down* in about 30 s"); [worksheet](../guides/client-test-worksheet.md); [verified] [slurm.conf](https://slurm.schedmd.com/slurm.conf.html) (`ReturnToService` default 0: a DOWN node stays down until an admin acts) | High | S, owner decision |
| U16 | Selectors (`second cpu node`) and `--dry-run` are good: scenarios survive a change of node counts. Issue 79 (a visual builder) is open; with `validate scenario` (U8) and a template, YAML is enough for this audience [judgement]. | [repo] [manual 6](../manual/06-scenarios.md) | Low | none |

### 1.5 Docs navigation

| # | Finding | Evidence | Severity | Effort |
|---|---|---|---|---|
| U17 | 13 manual chapters, 29 guides, 24 tutorials, 10 agent recipes, 11 architecture pages and 90 ADRs, and no "start here by role" page. Agents have one (AGENTS.md); the client tester and the lab user do not. | [repo] `ls docs/*` | Medium | S |
| U18 | The guide G5 depends on most, [client-testing](../guides/client-testing.md) (522 lines), is still on the `STEP_TODO` list of pages not yet rewritten to one action per line. | [repo] `scripts/check_wiki_shape.py` `STEP_TODO` | Medium | M |
| U19 | SPEC rows mix the requirement with build status and issue history (C-24 alone is several hundred words). A reader cannot tell what MUST hold from what happens to be built. | [repo] [SPEC](../../SPEC.md) C-8, C-24 | Low | M, owner decision |

### 1.6 Confusing or redundant

| # | Finding | Evidence | Severity | Effort |
|---|---|---|---|---|
| U20 | The progress tracker's legend says `review` means "in an open PR", yet 158 of its 213 items are `review` and one PR is open. No item is verified at the `client` level; 21 are `live`. G5 is the main purpose and the tracker cannot show it is met. Issue 859 already orders the client pass second; this finding is the evidence for doing it before new realism work. | [repo] [progress.yaml](../progress.yaml) header and items; `gh pr list` | High | S (legend), M (client pass, issue 859) |
| U21 | Synthetic noise sits beside real data: the exporter publishes `hpc_jobs_running` and `hpc_jobs_pending` as random numbers per node, and the provisioned `hpc-overview` dashboard sums them, while Slurm's own metrics (ADR 0074) give the real counts. A tester comparing Grafana with `squeue` sees two different truths. | [repo] `components/gpu-exporter-farm/exporter.py` (`hpc_jobs_*`), `observability/dashboards/hpc-overview.json` | Medium | S |
| U22 | The BMC's power reading is random (300 to 900 W) and independent of the GPU exporter, which reports 400 to 650 W per busy GPU, so a busy 8-GPU node reports more power on its GPUs alone than its BMC reports for the whole node. | [repo] `components/bmc-farm/bmc.py` (`PowerConsumedWatts`), `components/gpu-exporter-farm/exporter.py` (`DCGM_FI_DEV_POWER_USAGE`) | Medium | S |

## 2. Realism gap against large HPC and AI sites

To be written: Slurm, fabric, storage, GPU health, power and cooling, BMC and BCM, node lifecycle, identity,
observability, Kubernetes AI stacks, security, multi-tenancy, incident and change management.

## 3. What workbench would be better to have and be

To be written: positioning and features within the hard constraints.

## 4. Improvement plan

To be written: quick wins, next, later; each item with acceptance criteria, memory cost, SPEC requirement and owner decision.

## 5. Open questions for the owner

To be written.
