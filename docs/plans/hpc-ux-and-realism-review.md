# Plan: HPC UX and realism review (issue 998)

Status: proposal for the owner, written 2026-12-02. Nothing here is built or decided; no code, SPEC or ADR was changed.

## Summary

**Verdict.** workbench is broad and honest about what is real: real Slurm, a real Kubernetes control plane, real
Prometheus, fixed addresses, a governor that keeps a 16 GB laptop alive, and an agent interface that is better than most
real tools. Its weak spots are not missing endpoints. They are (1) **failure semantics**: four root-cause faults, one XID,
and scenarios that script the reaction instead of letting Slurm and NHC react; (2) **no oracle**: half the scenarios assert
nothing, and what the client should show lives in a hand-filled worksheet; (3) **verification**: client runs are recorded in issues and
guides, but the progress tracker shows no item at `client`, so G5 coverage cannot be read from it (issue 859 orders the
next client pass second).

**Top ten recommendations** (details and acceptance criteria in section 4):

| # | Recommendation | Priority | Plan item |
|---|---|---|---|
| 1 | Do the client pass of issue 859 before new realism; fix the progress legend so `review` means what the data says | High | Q8, U20 |
| 2 | Make `node-down` let Slurm mark the node `down*` itself instead of a scripted drain; align the worksheet | High | Q1 |
| 3 | Fault catalogue v2 from published failure data: ECC and row remap, XID 13, 48, 74, 94, thermal throttle, PSU, slow MDS | High | N1 |
| 4 | Every scenario asserts something; the page checks read-only expectations through the governor | High | N2 |
| 5 | A per-scenario `observe:` field with the real product's ground truth and a source URL; the worksheet generated from it | High | N3 |
| 6 | One consistent world: BMC power follows GPU power, no random job counts beside Slurm's own | Medium | Q2 |
| 7 | Real workload states and tenancy: `TIMEOUT`, arrays, dependencies, multi-node jobs, accounts with fairshare, GPU TRES always on | Medium | Q3, Q4, N5 |
| 8 | InfiniBand error counters and a gray link fault that never goes down | Medium | Q9 |
| 9 | Ground truth on the page: firing alerts under Needs attention, then a queue panel | Medium | Q5, N6 |
| 10 | Maintenance as a change: reservation (issue 999) plus an Alertmanager silence plus a Jira change ticket | Medium | N4 |

Quick wins Q1 to Q9 cost no memory. Nothing here changes code, SPEC or an ADR: each item waits for the owner, and
section 5 lists the 13 decisions, starting with the one that shapes the rest: is realism judged by what the client reads
today, or by what a real site exposes?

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
| U15 | `node-down` powers the BMC off, then drains the node in Slurm with reason "node down" after 5 s and expects `drain`. A real node that loses power stops answering, and Slurm marks it `DOWN*` (not responding) after `SlurmdTimeout`; nobody drains it. The worksheet row for the same scenario expects the node "down" and notes that the client's parser drops the `*` of `down*`. The scenario and the worksheet disagree, and the scenario teaches the wrong state. | [repo] [node-down.yaml](../../scenarios/node-down.yaml); `benchctl/slurmconf.py` (`SlurmdTimeout` 15, "a frozen node is down* in about 30 s"); [worksheet](../guides/client-test-worksheet.md); [verified] [slurm.conf](https://slurm.schedmd.com/slurm.conf.html) (`ReturnToService`: with 0, the default, a DOWN node stays down until an admin acts; workbench sets 1, so a node that was DOWN for not responding returns when `slurmd` registers again, which matches the scenario's recovery) | High | S, owner decision |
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
| U20 | The progress tracker's legend says `review` means "in an open PR", yet 158 of its 213 items are `review` while three PRs are open (996, 1000, 1001). No item is recorded at the `client` level and 21 are `live`, although client runs are recorded elsewhere (the issue 467 closing note, the "Exercised" rows of [client-testing](../guides/client-testing.md), the [real Jira report](../guides/client-test-report-real-jira.md)); ADR 0090 (858) sets `client` only when a PR states a run. G5 is the main purpose and its coverage cannot be read from the tracker. Issue 859 already orders the client pass second; this finding is the evidence for doing it before new realism work. | [repo] [progress.yaml](../progress.yaml) header and items; `gh pr list` | High | S (legend), M (client pass, issue 859) |
| U21 | Synthetic noise sits beside real data: the exporter publishes `hpc_jobs_running` and `hpc_jobs_pending` as random numbers per node, and the provisioned `hpc-overview` dashboard sums them, while Slurm's own metrics (ADR 0074) give the real counts. A tester comparing Grafana with `squeue` sees two different truths. | [repo] `components/gpu-exporter-farm/exporter.py` (`hpc_jobs_*`), `observability/dashboards/hpc-overview.json` | Medium | S |
| U22 | The BMC's power reading is random (300 to 900 W) and independent of the GPU exporter, which reports 400 to 650 W per busy GPU, so a busy 8-GPU node reports more power on its GPUs alone than its BMC reports for the whole node. | [repo] `components/bmc-farm/bmc.py` (`PowerConsumedWatts`), `components/gpu-exporter-farm/exporter.py` (`DCGM_FI_DEV_POWER_USAGE`) | Medium | S |

## 2. Realism gap against large HPC and AI sites

What large AI sites report about their failures sets the priority. Meta's Llama 3 run had 466 job interruptions in a
54-day snapshot, 419 of them unexpected, and about 78% of those were attributed to confirmed or suspected hardware;
faulty GPUs and GPU HBM3 memory were the two largest categories ([Llama 3 paper, section 3.3.4](https://arxiv.org/html/2407.21783v3)) [verified].
NCSA's study of Delta (11.7 million GPU hours) reports H100 uncorrectable memory errors about 3.2 times as often as A100
per GPU, with row remapping handling most of them ([arXiv 2503.11901](https://arxiv.org/abs/2503.11901v3)) [reported].
Microsoft's SuperBench found 10.36% of Azure AI nodes defective over two years; the paper targets "gray failures"
that degrade a node without taking it down ([USENIX ATC 2024](https://www.usenix.org/conference/atc24/presentation/xiong)) [reported].

So for an AI cluster the realism that matters most is the **failure semantics**: which fault, which signals, which state
change, in which order. Breadth of endpoints comes second. That is also where workbench is thinnest
([faultmodel.py](../../benchctl/faultmodel.py) has four faults).

Each table: the gap, what a real site exposes, what workbench does today, the two labels (who sees it; feasible), severity and effort.

### 2.1 Slurm

| # | Gap | Real site | Workbench today | Sees / feasible | Sev. | Effort |
|---|---|---|---|---|---|---|
| R1 | Power loss semantics | A node that stops answering goes `DOWN*` after `SlurmdTimeout` ; with `ReturnToService=0` (the default) it stays down until an admin acts, with 1 (what workbench sets, and many sites) it returns when `slurmd` registers again ([slurm.conf](https://slurm.schedmd.com/slurm.conf.html)) [verified] | `node-down` drains by hand (U15); the governor's `node-state off` (freeze) already makes Slurm see the outage itself | G5 / yes | High | S |
| R2 | Job end states | sacct shows `TIMEOUT`, `OUT_OF_MEMORY`, `NODE_FAIL`, `PREEMPTED`, `REQUEUED`, arrays and dependencies; a monitoring client's job views depend on them [judgement] | personas give `COMPLETED`, `FAILED` (exit 1) and `CANCELLED`; preemption exists through QOS; no arrays, dependencies, multi-node or time-limit jobs ([user_sim.py](../../images/login/user_sim.py)) | G5 / yes, except `OUT_OF_MEMORY` (needs cgroup enforcement: constraint) | Medium | S |
| R3 | GPU accounting | `gres/gpu` is not in the default `AccountingStorageTRES`; sites add it to get GPU hours in sacct and sreport ([slurm.conf](https://slurm.schedmd.com/slurm.conf.html)) [verified] | added only when a QOS sets `max_gpus_per_user` ([qos.py](../../benchctl/qos.py)) | G5 and G6 / yes | Medium | S |
| R4 | Tenancy | hundreds of accounts in a tree, fairshare (`sshare`), per-account limits [judgement] | two users, `alice` and `bob`, one admin group ([sim.yaml](../../sim.yaml)) | G5 and G6 / yes | Medium | S |
| R5 | Queue scale | thousands of pending jobs are normal; parsers and pollers must cope [judgement] | the simulator caps pending jobs at 20 (`MAX_PENDING`) | G5 / yes, memory to measure | Medium | S |
| R6 | Accounting history | sacct and sreport over 7 and 30 days | history starts at `up`; MariaDB is on a capped tmpfs (C-11); roadmap 69 lists "sacct history over 1/7/30 days" unticked | G5 / yes, method is an owner decision | Medium | M |
| R7 | Maintenance and node flags | reservations with `MAINT`, `FAIL`, a controller outage ([reservations](https://slurm.schedmd.com/reservations.html)) | in flight in issue 999 | G5 / yes | (999) | (999) |
| R8 | Site policy plugins | `job_submit/lua` rejects or rewrites jobs; `Licenses=` gives `Licenses` pending reasons; burst buffers ([burst buffer guide](https://slurm.schedmd.com/burst_buffer.html)) [verified] | none | G6 (the lab imports policy) / yes; `job_submit/lua` needs Slurm built with Lua | Low | M |
| R9 | Heterogeneous jobs, federation | het jobs need no plugin ([heterogeneous jobs](https://slurm.schedmd.com/heterogeneous_jobs.html)); federation needs several clusters and one slurmdbd ([federation](https://slurm.schedmd.com/federation.html)) [verified] | het jobs possible but never submitted; federation waits for epic 256 (spike 241) | G5 low / yes | Low | S (het) |
| R10 | Energy accounting | `AcctGatherEnergyType` plugins read NVML, IPMI, RAPL or the XCC ([acct_gather.conf](https://slurm.schedmd.com/acct_gather.conf.html)) [verified] | none: there is no real sensor | G5 only if the client reads `ConsumedEnergy` / constraint | Low | none |
| R11 | Containment | `pam_slurm_adopt` refuses SSH to a node without a job and needs `PrologFlags=Contain` and the cgroup plugins ([pam_slurm_adopt](https://slurm.schedmd.com/pam_slurm_adopt.html)) [verified] | `TaskPlugin=task/none`, `proctrack/linuxproc` ([slurmconf.py](../../benchctl/slurmconf.py)) | G5 (SSH to a node) / constraint for the real module; the visible refusal could be imitated in sshd [judgement] | Low | M |

### 2.2 GPU health

| # | Gap | Real site | Workbench today | Sees / feasible | Sev. | Effort |
|---|---|---|---|---|---|---|
| R12 | XID taxonomy | NVIDIA's triage guide treats XIDs differently: 13 (often the application), 31, 43, 45, 48 (double-bit ECC), 61 to 64 (row remapping events), 74 (NVLink), 79 (off the bus: drain), 92, 94 and 95 (contained and uncontained ECC) ([GPU node triage](https://docs.nvidia.com/deploy/gpu-debug-guidelines/gpu-node-triage.html)) [verified] | one XID, 79; NHC drains on any XID | G5 (drain reason, BMC event text) / yes | High | M |
| R13 | ECC and row remapping | row remap pending and failed, ECC counters; "reboot for row remapping to activate" (same guide) [verified] | not modelled | G5 if the client reads them; G6 for NHC policy / yes | Medium | S |
| R14 | Exporter series | the real exporter's default set at the pinned tag (4.4.2-4.7.0) has 26 series: clocks, memory temperature, energy, PCIe replays, row remap, NVLink bandwidth, profiling ratios ([default-counters.csv at that tag](https://github.com/NVIDIA/dcgm-exporter/blob/4.4.2-4.7.0/etc/default-counters.csv)) [verified] | the default hand-written exporter serves six DCGM series, random within ranges that follow Slurm's allocations (busy or idle); the opt-in `dcgm` part (C-22) serves the genuine set for the first N GPU nodes | G5 (four series read today) / yes | Low | S to M |
| R15 | Upstream rename | the exporter's `main` branch renames the defaults with units (`DCGM_FI_DEV_GPU_TEMP_CELSIUS`, `..._UTIL_RATIO`); the pinned tag uses the classic names [verified, both files read on 2026-12-02]. Which release ships the rename I do not know | classic names everywhere | G5 (a client that hard-codes names breaks) / yes | Medium (watch) | S |
| R16 | Health and diagnostics | `dcgmi health` watches (PCIe, memory, InfoROM, thermal and power, NVLink, driver, ConnectX) and `dcgmi diag -r 1..3` ([DCGM feature overview](https://docs.nvidia.com/datacenter/dcgm/latest/user-guide/feature-overview.html)) [verified] | the `dcgmi` client talks to the opt-in exporter's host engine (C-22) | G6 / yes | Low | M |

### 2.3 Fabric

| # | Gap | Real site | Workbench today | Sees / feasible | Sev. | Effort |
|---|---|---|---|---|---|---|
| R17 | InfiniBand counters | node_exporter's `infiniband` collector is on by default ([node_exporter](https://github.com/prometheus/node_exporter)) [verified]; NVIDIA's operations guide watches Link Down (fail when above 1, check the peer and that it was not a reboot) and symbol BER after FEC ([IB cluster operations](https://networking-docs.nvidia.com/ibclusteropmainguide/Operations+Procedures)) [verified] | only `node_infiniband_state_id` (up or down) and Ethernet carrier changes | G5 (if the client graphs fabric) / yes | Medium | S |
| R18 | Gray link failure | a link that stays Active while its error counters climb and jobs slow down (SuperBench's "gray failure") | a port is either up or down | G5 / yes | Medium | S |
| R19 | Fabric managers | UFM telemetry and events ([UFM telemetry](https://docs.nvidia.com/networking/display/ufmtelemetryumv1231/prometheus+endpoint+support)) [reported]; NVSwitch SXID messages from Fabric Manager (triage guide) [verified] | none; `topology.conf` and `switch-leaf-down` exist (ADR 0053) | G5 unknown / yes as a mock | Low | M, owner decision |

### 2.4 Storage

| # | Gap | Real site | Workbench today | Sees / feasible | Sev. | Effort |
|---|---|---|---|---|---|---|
| R20 | OST imbalance | `lfs df` per OST and MDT, a full or inactive OST while the filesystem has room (Lustre manual 23.1.1) ([Lustre manual](https://doc.lustre.org/lustre_manual.xhtml)) [verified, table of contents] | every OST gets an equal share of the used space ([fakefs.py](../../images/node-base/fakefs.py)) | G5 (an `lfs df` reader) / yes | Medium | S |
| R21 | Job I/O | Lustre jobstats per job id (manual 12.2) [verified, table of contents]; Slurm `acct_gather_filesystem/lustre` ([acct_gather.conf](https://slurm.schedmd.com/acct_gather.conf.html)) [verified] | none | G6 / partly (no real Lustre: C-11) | Low | M |
| R22 | Quota kinds | user, group and project quotas | `lfs quota -u` only ([fakefs.py](../../images/node-base/fakefs.py)) | G5 / yes | Low | S |
| R23 | Metadata slowness | a slow MDS makes `ls` and job starts hang without any error [judgement] | `stale-mount` fails fast; no slow path | G5 / yes | Medium | S |

### 2.5 Power, cooling and the BMC

| # | Gap | Real site | Workbench today | Sees / feasible | Sev. | Effort |
|---|---|---|---|---|---|---|
| R24 | Consistent power | node power is the sum of its parts; GPU power and BMC power agree | random and independent (U22) | G5 / yes | Medium | S |
| R25 | Power and cooling hardware | PSU redundancy lost, power capping, liquid cooling (Redfish `CoolingUnit`, `LeakDetection` since release 2023.1, [Redfish 2023.1 overview](https://www.dmtf.org/sites/default/files/Redfish_Release_2023.1_Overview.pdf)) [reported] | fans, temperature ramp and power state only | G5 unknown (issue 467 rule) / yes | Low | M, owner decision |
| R26 | Firmware drift | nodes on different BIOS, BMC and driver versions after a partial update [judgement] | every node has BMC 2.4.0 and BIOS 1.0.0 ([bmc.py](../../components/bmc-farm/bmc.py) `FIRMWARE`) | G5 (inventory views) / yes | Low | S |

### 2.6 BCM and node lifecycle

| # | Gap | Real site | Workbench today | Sees / feasible | Sev. | Effort |
|---|---|---|---|---|---|---|
| R27 | Provisioning | nodes pick up a software image from a provisioner; `imageupdate` pushes changes without a reboot; images can be locked ([BCM image management](https://docs.nvidia.com/base-command-manager/product-manuals/11/admin/softwareimagemanagement), [DGX BaseOS on BCM](https://docs.nvidia.com/dgx/baseos-on-bcm-install-guide/managing-images-bcm.html)) [reported] | `cmsh` lists devices, status, categories, job queue and health checks; state is UP or DOWN only (C-4) | G5 (the client reads `cmsh` status) / yes | Medium | M, owner decision (exact status names from the BCM manual first) |
| R28 | Reprovision as a fault | a node reinstalls: BCM status changes, the BMC power-cycles, Slurm marks it down and back [judgement] | none | G5 / yes | Medium | S after R27 |

### 2.7 Identity, observability, Kubernetes, security, tenancy, change

| # | Gap | Real site | Workbench today | Sees / feasible | Sev. | Effort |
|---|---|---|---|---|---|---|
| R29 | Directory identity | LDAP or AD through SSSD; "user unknown" and slow logins when it fails [judgement] | local users from `sim.yaml`; design in epic 256, issue 246 | G5 / yes | (246) | (246) |
| R30 | Logs | XIDs are first seen as kernel log lines (the triage flow starts from "Xid messages from system logs") [verified]; sites aggregate node logs (NERSC's OMNI ingests logs and metrics, [paper](https://datacenters.lbl.gov/sites/default/files/Collecting%2C%20Monitoring%2C%20and%20Analyzing%20Facility%20and%20Systems%20Data%20at%20the%20National%20Energy%20Research%20Scientific%20Computing%20Center.pdf)) [reported] | no node writes an `NVRM: Xid` line anywhere; no log store | G5 (a client that greps logs over SSH) / yes | Medium | S (log lines), M (a log store) |
| R31 | Alert routing | severities, routes per team, inhibition (a down node silences its GPU alerts), silences for maintenance ([Alertmanager configuration](https://prometheus.io/docs/alerting/latest/configuration/)) [judgement on site practice] | seven rules, every alert to the Jira mock (ADR 0071, 0072) | G5 (alert and ticket noise) / yes | Medium | S |
| R32 | GPU Operator objects | the operator's validator, device plugin, DCGM exporter and MIG manager run as pods and DaemonSets; a broken driver shows as unready operator pods ([GPU Operator](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/24.9.1/index.html)) [reported] | GPU Feature Discovery labels, DRA slices and MIG scenarios on KWOK; no operator objects | G5 (the client lists DaemonSets) / yes | Medium | S |
| R33 | Burn-in jobs | NCCL tests and DCGM diagnostics after maintenance ([nccl-tests](https://github.com/NVIDIA/nccl-tests)) [judgement on practice] | none; Kubeflow MPIJob waits in issue 390 | G5 low / yes as fixtures | Low | S |
| R34 | Change management | a maintenance window is a reservation, a silence and a change ticket together; a client should show "maintenance", not "outage" [judgement] | issue 999 adds the reservation only; nothing ties it to Alertmanager or Jira | G5 / yes | Medium | M |
| R35 | Security posture | sites audit SSH and Slurm authentication and patch levels [judgement] | expiry and auth faults exist (ADR 0052); containers stay unprivileged | G5 low / yes | Low | none now |

## 3. What workbench would be better to have and be

### 3.1 Positioning: from "a cluster on a laptop" to "a test oracle for HPC monitoring clients"

workbench already does the hard part: real Slurm, real Kubernetes control plane, real Prometheus, fixed addresses, a
governor that keeps a 16 GB laptop alive. What a tester still has to supply by hand is the **oracle**: what the client
should have shown, and when. Today that lives in a worksheet whose rows often say "Decide before the run" (U12).

The most valuable step is to make each scenario carry its own ground truth, in the real product's terms:

- **What changes, in which tool's words:** for example `sinfo` state `down*` with reason "Not responding", the BMC's
  `PowerState Off`, the `cmsh` status, the alert name, the Jira ticket.
- **By when:** the bound that follows from the real timers (`SlurmdTimeout`, `HealthCheckInterval`, the scrape and
  evaluation intervals), not a guess.
- **From which source:** a link to the vendor or project documentation that says so.

That turns the worksheet into an export (AG-10 `export test-report` already holds the run's facts) and gives every client,
not only one, the same reference. It also keeps the "never fit workbench to one client" rule: the ground truth is the real
product's behaviour, written down once.

### 3.2 Realism by failure semantics, not by surface breadth

The published failure data (section 2) says AI clusters lose most time to GPU, HBM and fabric faults, many of them gray.
workbench's surfaces (SSH, Slurm, Redfish, DCGM series, cmsh, Jira) are broad enough for G5; its fault catalogue is not.
A fault catalogue of about fifteen root causes, each applying every physical effect at once (the ADR 0006 fault model),
gives more test value per MB than any new endpoint: every entry costs no memory.

### 3.3 One consistent world

A monitoring client correlates sources. Random, independent values break that: BMC power against GPU power (U22),
random job counts against Slurm's (U21), equal OST fill (R20), identical firmware (R26). One rule would fix the class:
**every number a mock serves is derived from shared state** (the inventory, Slurm allocations, injected faults), and
randomness only adds jitter around it. The inventory file (ADR 0051) is the natural home.

### 3.4 Show the fidelity tier of every part

Epic 474 set the principle "mock, real on K nodes, real everywhere". Make the tier visible: in `describe workbench --json`,
in the page's part pop-up and in the client-testing table, so a tester knows whether a mismatch is a client bug or a
workbench gap without reading ADR 0025.

### 3.5 Scale without containers (an owner decision)

A client meets thousands of nodes at a real site. ADR 0080 rejected multiple-slurmd and asks to revisit only when a test
needs more than about 64 nodes. A different lever exists: nodes declared in `slurm.conf` that are powered down by Slurm's
power saving are shown with `~` in `sinfo` and are "neither pinged nor able to register while powered down"
([power save guide](https://slurm.schedmd.com/power_save.html)) [verified]. A few hundred such nodes would cost no
container [judgement: slurmctld memory must be measured]. It is realistic (large sites power idle nodes down) but those
nodes could never run a job, so it is a scale illusion for parsers, not a capacity. It touches ADR 0080's revisit
trigger and needs the owner.

### 3.6 What workbench should not become

- A general HPC emulator for operator training. Every surface should still answer "would a monitoring client read this?"
- A second production: the config lab (G6) must stay small, time-boxed and never connected to production (NF-9).
- A web app that hides the CLI: the page should show ground truth and run scenarios; deep work stays in `benchctl` and the docs.

## 4. Improvement plan

Each item names the findings it closes, its acceptance criteria, its memory cost on the 16 GB host, the SPEC requirement it
touches and whether the owner must decide first. Memory figures come from `benchctl/memory.py` (`MEASURED_MB`, measured
2026-11-05); anything new is marked as an estimate with the `benchctl measure` step that would confirm it.

Before any of it: the client pass that issue 859 already orders second (U20). New realism is worth less while the tracker cannot
show which items were exercised against the monitoring client.

### 4.1 Quick wins (one PR each, no memory)

| # | Item | Acceptance criteria | Memory | SPEC | Owner |
|---|---|---|---|---|---|
| Q1 | `node-down` tells the truth (U15, R1) | The power-off makes Slurm detect the outage (the governor's `node-state off` freeze, or stopping `slurmd` with the BMC off); the expectation is `down` within 2 x `SlurmdTimeout` plus a margin; the worksheet row and `client-stress` agree; a `tests/real` test asserts it on the container | 0 | C-9, G5 | **yes**: it changes what a shipped scenario asserts |
| Q2 | One consistent world, first slice (U21, U22, R24) | BMC `PowerConsumedWatts` = a base load plus the node's GPU power from shared state; `hpc_jobs_*` derived from the Slurm allocations the exporter already follows, or removed and the `hpc-overview` dashboard moved to Slurm's own metrics; a unit test checks BMC power against the GPU sum | 0 | C-3, C-6, C-7 | no, unless a client reads `hpc_jobs_*` |
| Q3 | GPU hours always accounted (R3) | With the accounting part, `AccountingStorageTRES` includes `gres/gpu`; `sacct -o AllocTRES` shows `gres/gpu=N` for a GPU job in a live run | 0 | C-1 | no |
| Q4 | Real job end states (R2, R9) | Personas add jobs that hit their time limit (`TIMEOUT`), arrays, a dependency chain, a two-node job and a heterogeneous job, with rates in `sim.yaml`; a live run shows each state in `sacct` | 0 (same caps) | C-8 | **yes**: C-8 says the rates are not yet confirmed |
| Q5 | Firing alerts under Needs attention (U10) | One entry per firing alert name, read by the page's backend from Alertmanager over localhost HTTP (no Docker, W-3); nothing shown when Prometheus is off (W-10); `ui_shots.py` still passes the one-screen check | 0 (page stays under 50 MB) | W-5, W-10, W-12 | no |
| Q6 | Grouped `--help` and `validate scenario FILE` (U5, U8) | `benchctl --help` shows panels; `tests/test_cli_order.py` updated; `validate scenario FILE` runs the scenario validator on any path, one line per problem, exit 1 on a problem | 0 | section 7, ADR 0015 | panels no; the new verb **yes** (SPEC section 7 lists every verb) |
| Q7 | Start here by role (U1, U17) | One page with three rows (client tester, lab user, agent), each with at most five links in order; the README's "10 minute walk-through" points at tutorial 1, or getting-started is cut to match the label | 0 | none | no |
| Q8 | An honest progress legend (U20) | The legend says what `review` means today (merged, not yet verified live), or the items are re-statused; `python -m benchctl.progress --unverified` output is linked from issue 859 | 0 | ADR 0090 (858) | **yes**: vocabulary |
| Q9 | InfiniBand error counters and a gray link fault (R17, R18) | The exporter adds node_exporter-style port error counters (names checked against node_exporter's `infiniband` collector source first); fault `ib-link-degraded`: counters climb, the port stays Active; one rule; a scenario with `expect` | 0 | C-6, C-7, C-9 | **yes**: client evidence rule |

### 4.2 Next (two to four sessions each)

| # | Item | Acceptance criteria | Memory | SPEC | Owner |
|---|---|---|---|---|---|
| N1 | Fault catalogue v2 (U14, R12, R13, R23) | Faults with every effect applied together: `gpu-ecc-dbe` (XID 48 and row remap pending; NHC drains with a "reboot to remap" reason), `gpu-contained-ecc` (XID 94: the job fails, the node stays), `gpu-app-xid13` (no drain), `nvlink-error` (XID 74), `gpu-thermal-throttle` (clocks fall, no XID), `psu-redundancy-lost` (Redfish), `mds-slow`; each with inject and clear, a scenario with `expect`, a row in manual chapter 6 citing NVIDIA's triage guide | 0 | C-9, C-6, C-3, C-15 | **yes**: which faults first |
| N2 | Every scenario asserts; the page checks (U13, U11) | All 59 scenarios have `expect`, or `expect: none` with a reason that `validate` accepts; the page evaluates the read-only expectations (`slurm.node_state`, `jira.*`, `k8s.*`) through existing governor read verbs, never Docker | 0 | C-9, W-3, W-6 | **yes** for the page part (W-3) |
| N3 | Ground truth per scenario, `observe:` (U12, 3.1) | An optional list per scenario: source (`sinfo`, Redfish, `cmsh`, alert, ticket), what it says, within how long, and a reference URL; shown on the Test run page and in `export test-report`; the worksheet's "should show" column is generated from it; JSON schema and contract version bumped | 0 | C-9, AG-10, G5 | **yes**: a new scenario field |
| N4 | Maintenance window end to end (R34), after issue 999 | Scenario `maintenance-window`: a `MAINT` reservation, an Alertmanager silence on the same nodes, a Jira change ticket, drain, reboot, resume, the silence ends; expectations: no alert ticket during the window, the change ticket closed after it | 0 | C-5, C-7, C-9 | **yes**: the scenario engine calls Alertmanager's API |
| N5 | Tenancy and queue scale (R4, R5) | `sim.yaml` generates N accounts with M users each, fairshare and limits (`sshare` shows them); `load on` takes a pending-job bound above 20; `benchctl measure` of slurmctld with 1,000 and 5,000 pending jobs recorded in the memory guide | users about 0; slurmctld growth unknown (41 MB measured idle): measure | section 3, C-8, GV-9 | **yes**: defaults and the bound |
| N6 | A queue panel (U9) | Per partition: nodes by state, running and pending jobs, the top pending reasons; from an extended `slurm-stats` read through the governor; fits 1280 x 800 with six nodes (W-12); a `ui_shots.py` check | 0 (page under 50 MB) | W-12, W-17k, W-3 | **yes**: one-screen layout |
| N7 | Storage that misbehaves like Lustre (R20, R22, R23) | Per-OST fill from `sim.yaml` (skew, one OST full or inactive), `lfs quota -g` and `-p`, `mds-slow` making `ls` and `lfs df` block for a set time; scenarios with `expect` | 0 | C-11 | **yes** (C-11) |
| N8 | GPU Operator objects on KWOK (R32, R33) | Operator namespace fixtures: device plugin, DCGM exporter and validator DaemonSets with KWOK pods; a fault where one node's validator crash-loops and `nvidia.com/gpu` allocatable drops to 0; an NCCL-test Job fixture | etcd objects only (etcd measured at 130 MB, at its cap): measure | C-2 | **yes** (ADR 0034 scope) |
| N9 | Node log lines (R30) | Each GPU fault also writes the kernel line a real node shows (the `NVRM: Xid` shape taken from NVIDIA's documentation, not invented) to a bounded file on the node, readable over SSH | a few MB of files per node, not RAM unless on tmpfs [judgement] | C-6, C-15 | **yes**: line formats need sources |

### 4.3 Later (decision first, or larger)

| # | Item | Acceptance criteria | Memory | SPEC | Owner |
|---|---|---|---|---|---|
| L1 | Accounting history (R6) | `sacct -S now-30days` returns jobs and `sreport cluster utilization` is not empty after `up`, through a high-dilation replay of a synthetic trace (Slurm's own API) rather than SQL writes | MariaDB is on a 100 MB tmpfs (C-11; 204 MB measured working set): may need a larger cap | C-1, C-11 | **yes** |
| L2 | Scale illusion with powered-down nodes (3.5) | `sim.yaml` declares N phantom nodes in their own partition; `sinfo` shows them `idle~`; no job can ever land there; slurmctld memory measured at N = 200 and 1,000 | slurmctld growth: measure | C-1, ADR 0080 | **yes** |
| L3 | BCM node lifecycle (R26, R27, R28) | `cmsh` device status shows provisioning states (names from the BCM administrator manual), `softwareimage; list`, a firmware-drift fault, a `reprovision` fault that power-cycles the BMC and takes the Slurm node down and back | 0 (bcm-mock 12 MB measured) | C-4, C-3 | **yes**: client evidence |
| L4 | Alert routing (R31) | Generated Alertmanager configuration with severity routes, inhibition (a down node silences its GPU alerts) and a second receiver | 0 (Alertmanager 20 MB, an estimate) | C-7 | **yes** |
| L5 | Site policy in the lab (R8) | `import lab` takes `job_submit.lua` and `Licenses=`; Slurm built with Lua (image size measured); `validate lab` runs the script | image size only | C-24, C-1 | **yes** |
| L6 | Power and cooling depth (R25) | Only with a captured client request (issue 467 rule): PSU, power cap, `CoolingUnit` and `LeakDetection` resources | 0 | C-3 | **yes** |
| L7 | DCGM name dialect (R15) | When an exporter release ships unit-suffixed names, the hand-written exporter offers `classic` or `units` names; the client-testing table says which a site may run | 0 | C-6 | **yes** |
| L8 | A prebuilt node image (U2) | A published image cuts the first start to a pull; or the docs state the build time honestly per machine class | 0 RAM; registry storage | NF-5, ADR 0002 | **yes**: licence and policy |

## 5. Open questions for the owner

Each question says what I know, what I do not, and my recommendation.

1. **Which rule decides realism work?** Issue 467 was closed because the monitoring client asked for nothing more; G5 also
   says the client is general-purpose and workbench must behave like the real service. Half of section 2 depends on which
   rule wins. *Recommendation:* client evidence for new endpoints and resources; real-product semantics for faults and
   states on surfaces the client already reads (the R1, R12, R17 kind).
2. **`node-down` (Q1):** may the shipped scenario change from a scripted drain to Slurm's own `down*`? The worksheet already
   expects "down". *Recommendation:* yes, and keep a separate `drain-mid-job` for the drain path.
3. **Which new faults first (N1, Q9)?** I do not know which of them the client would show. *Recommendation:* `gpu-ecc-dbe`,
   `ib-link-degraded` and `gpu-thermal-throttle` first: they match the largest failure classes in the Llama 3 and Delta data.
4. **May the page evaluate expectations (N2)** through the governor's existing read verbs? It widens what the page asks
   the governor, not its privilege (W-3). *Recommendation:* yes, read-only expectations only.
5. **A new scenario field `observe:` (N3)** with the real product's ground truth and a source URL per line. It changes SPEC
   C-9 and the JSON contract. *Recommendation:* yes; it is the step from cluster to test oracle (3.1).
6. **Tenancy and queue scale defaults (N5):** how many accounts and users, and what pending-job bound? *Recommendation:*
   6 accounts, 40 users, a bound of 2,000 pending jobs, all after a `benchctl measure` of slurmctld.
7. **Accounting history (L1):** is a high-dilation replay at `up` acceptable, and may MariaDB's tmpfs cap grow?
   *Recommendation:* replay only through Slurm's own commands; never write SQL into slurmdbd's tables.
8. **Phantom powered-down nodes (L2)** against ADR 0080's revisit rule. *Recommendation:* a spike that measures slurmctld
   at 200 and 1,000 declared nodes, then decide.
9. **A prebuilt image (L8):** is publishing a node image with Slurm binaries acceptable under ADR 0002 and the licence?
   I do not know the owner's reason for "not redistributed". *Recommendation:* decide explicitly and record it in ADR 0002.
10. **DCGM names (R15, L7):** the exporter's `main` branch renames its default series with units; the pinned 4.4.2-4.7.0
    tag does not. *Recommendation:* watch the releases; act when a tagged release ships it.
11. **Grammar (U7):** should `run scenario NAME` become the canonical form with `scenario run` kept as an alias (ADR 0015)?
    *Recommendation:* yes, with the alias kept for good.
12. **Progress vocabulary (Q8):** keep `review` for "merged, not verified live", or rename it? *Recommendation:* rename to
    `built` so the legend and the data agree.
13. **Names on the page (861 B1):** still open; `web-infrastructure-light.png` shows Topology, Infrastructure architecture
    and Cluster architecture on one screen. *Recommendation:* "Topology" for the diagram everywhere and "Build cluster" for the sheet.
