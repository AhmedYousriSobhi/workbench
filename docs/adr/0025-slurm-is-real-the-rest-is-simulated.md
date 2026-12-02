# ADR 0025: Slurm runs as real daemons; what is real, what is simulated, and what it costs

Status: accepted (records a decision taken in ADR 0002 and ADR 0003; issue 218)

## Context
workbench is the test target for a desktop HPC monitoring client (SPEC G5). That client runs `squeue`, `sinfo` and
`sacct` over SSH and parses their text, and reads `slurmrestd`. The question is whether the scheduler should be a mock
(a process that prints plausible output) or the real software. Memory is the usual argument for a mock; the
`min` profile measured about 0.17 GB loaded with four `slurmd`, so it is not a strong one here.

## Decision
`slurmctld`, `slurmd`, `slurmrestd` and (in accounting profiles) `slurmdbd` run as the real SchedMD binaries
(26.05.5, built from source, ADR 0002). Everything the scheduler sits on is simulated.

| Layer | Real or simulated | Why |
|---|---|---|
| Scheduler logic, state machine, node states (`down*`, `mixed`, `drain`), pending reasons | **Real** | The client's parser and state handling are the thing under test; a mock drifts from production in exactly these places. |
| `squeue`/`sinfo`/`sacct`/`scontrol` text output and flags | **Real** | Column layouts and `--format` strings are produced by Slurm, not re-implemented. |
| `slurmrestd` auth (JWT: 401 without a token, 511 with a bad one, `root` refused) | **Real** | The client must handle the real contract (ADR 0003). |
| Node death detection | **Real** | A frozen container stops answering and `slurmctld` marks it `down*` itself after about 30 s, with real timing. |
| Health check, prolog/epilog requeue | Real Slurm hooks, simulated check (C-15) | The hook path is Slurm's; the checks read simulated metrics. |
| Accounting storage | Real `slurmdbd`, MariaDB on a capped tmpfs | Optional part; without it `sacct` says accounting storage is disabled, as on a real site. |
| GPUs | Simulated: count-based GRES backed by `/dev/null` symlinks | No real device binding is exercised. |
| cgroup enforcement | **Not exercised** (`CgroupPlugin=disabled`, ADR 0002) | Docker mounts the tree read-only; extra privileges were rejected. |
| `slurmrestd` sandboxing | Two `unshare` steps skipped (ADR 0003, 0004) | The container boundary replaces them. |
| Jobs | Synthetic (`sleep`), never real training | Non-goal in SPEC section 1. |
| BCM, Jira, BMC, GPU metrics | Mocks | Only the API surface matters there (ADR 0005, 0012, 0013). |

Rule for new components: simulate the API when the client only consumes responses; run the real software when the
client depends on behaviour that emerges from state and timing, and the real software is small enough for the budget.

## Consequences
- Slurm output and state transitions are correct by construction; tests assert on real containers, not on a fixture.
- Known fidelity gaps stay documented, not hidden: `gres/gpu` is missing from `AllocTRES` without `slurmdbd`; cgroup
  limits, real GPU binding and resource contention are not tested ([client-testing.md](../guides/client-testing.md)).
- Cost: every SchedMD security release means a new pin (version and SHA256 together, ADR 0002); the checksum guards
  against corruption, not a compromised mirror. A rebuild takes a few minutes.
- If memory or build time forces a cut, order of removal: `slurmdbd`/MariaDB (already optional), then `slurmd` count.
  Replacing the scheduler with a mock is not on that list.

## Addendum: resilience tests (issue 220)
The expectation that `slurmstepd` survives a `slurmd` restart and the job reattaches is tested, not assumed:
`scenarios/slurmd-restart-mid-job.yaml` and three siblings, with a log trace ([guide](../guides/slurm-resilience.md)) and
`tests/real/test_slurm_resilience_real.py`. Making this testable changed one thing: `slurmd` no longer runs as the node
container's PID 1 (it would take the container and every step with it) but under `images/node-base/slurmd-run`, a
loop that restarts it unless a hold file exists. `slurmctld` stays PID 1, so its restart is a container restart. The
observed behaviour, including any disagreement with Slurm's documentation, is recorded in the guide after the first live run.

## Addendum: proposed real-entity alternatives (issue 238)
The table above says what is simulated. This one records, for each simulated layer, the real entity that could replace or
back it, so the question is not re-argued. Nothing here is decided except where the status says so; each row has its own
issue. The rule for new components still applies: run the real software when the client depends on behaviour that emerges
from state and timing and it fits the memory budget.

| Simulated layer | Real candidate | Cost and caveat | Status |
|---|---|---|---|
| Host metrics (CPU, memory, disk, NIC) | `node_exporter` in every node | Small; DCGM and InfiniBand series stay synthetic | proposed, #227; inside a container it reports host-wide memory and CPU, so scope it to network, disk and load |
| Node health check runner | Upstream LBNL NHC | Inputs stay simulated; the runner and check semantics become real | to evaluate, #228; BSD-3 licensed, needs Bash 4.3; its GPU and IB checks need hardware, so ours stay custom scripts |
| Jira (mock) | Real Jira Cloud/DC through the existing `cloud`/`dc` modes | Too heavy to run by default; use it to record responses for contract tests (SPEC NF-2) | proposed, #229; compare recorded response shapes, not replayed cassettes |
| BMC (bmc-farm) | DMTF Redfish-Service-Validator against bmc-farm | Does not replace the mock; adds conformance evidence. The DMTF emulator and sushy-tools lack per-node addresses and fault injection | proposed, #230 |
| GPU metrics (hand-written exporter) | Real DCGM with fake GPU entities | Works without hardware (spike, below); about 125 MB per exporter (430 MB in embedded mode), one per GPU node would cost about 250 MB for the default two | built as an opt-in part, #231 and #426 (SPEC C-22); the farm stays the default |
| Kubernetes (not built) | k3d/kind plus KWOK (SPEC C-2) | Real from the start; memory budget to declare | blocked on a decision, #232; kind and k3d nodes are privileged by default, which conflicts with the unprivileged-container rule |
| Jobs (`sleep`) | Bounded `stress-ng` | Real CPU and memory load; opt-in | proposed, #233 |

Cannot be real, with the reason:
- **BCM**: proprietary and licensed; only the `cmsh` and CMDaemon surface can be offered (ADR 0005, 0013).
- **NFS/Lustre**: excluded by SPEC C-11.
- **GPUs and GPU binding**: real GPUs are a non-goal (SPEC section 1).
- **cgroup enforcement, link-down and InfiniBand port injection**: need privileges that ADR 0002 rejected.

## Spike result: real dcgm-exporter on NVIDIA's mock NVML (#231)

Run on 2026-11-09 with `dcgm-exporter` 4.4.2-4.7.0 (official image, 863 MB on disk) and the `k8s-test-infra` mock NVML v0.6.0
(Apache-2.0, a 16 MB `libnvidia-ml.so` built in a throwaway Go container, mounted with `LD_LIBRARY_PATH`, profile in
`MOCK_NVML_CONFIG`). No driver, no GPU, no privileges, container limit 512 MB.

| Question | Result |
|---|---|
| Runs without hardware | Yes. It starts, finds the mock GPUs and serves the real `/metrics`. |
| Labels the client reads | `Hostname`, `gpu`, `UUID`, `modelName`, `device`, `pci_bus_id` are present. `Hostname` is the container name (settable); the farm's `node` label is not emitted. |
| Framebuffer | `FB_USED + FB_FREE` equals the profile's total (40377 + 0 MiB for the A100 profile, which reserves the rest). |
| Memory | **Embedded DCGM (the exporter's default): about 430 MB RSS, the same with 2 GPUs as with 8.** With a separate `nv-hostengine` in the same container and the exporter reading from it (`-r localhost:5555`, what the part does): exporter 97 MB + host engine 25 MB = about 125 MB with 8 GPUs (76 MiB in the cgroup). The farm serves every GPU node from 18 MB. |
| Values driven from outside | Yes. A file named by `MOCK_NVML_OVERRIDES` (`devices: {0: {utilization: {gpu: 93}, memory: {used_bytes: .., free_bytes: ..}}}`) changed `GPU_UTIL` and `FB_USED/FREE`; the mock re-reads it every second, the exporter shows it at its next collect (30 s by default, `-c` changes it). Memory used and free must be written together. A wrong field name is refused and logged, the old value stays. |
| Driven by Slurm allocations or scenarios | Possible: the governor or scenario engine writes that file. Not built; the farm does it today. |
| XID and ECC | The XID series exists only after an XID occurs. Writing `failure: {mode: ecc_uncorrectable, xid: {code: 63}}` for one device made `DCGM_FI_DEV_XID_ERRORS` read 63 on that GPU only, with its ECC double-bit counter rising. Removing the override does not reset it: DCGM keeps the last XID until its host engine restarts. ECC counters are not in the default list. |
| Not in the default output | Temperature and power are on by default but static (33 C, 72 W) unless `dynamic_metrics` is enabled in the profile. |
| Limits | At most 8 GPUs per node, static identity (name, UUID), values never follow real work. |

**Decision (owner, 2026-11-09):** build the opt-in part, farm stays the default (issue 426, SPEC C-22). `--with dcgm` adds one real
exporter for the first GPU node (`benchctl/dcgm.py`, `components/dcgm-exporter`; the mock is built from a pinned commit in the
image). The farm writes the override file from its own state, so Slurm allocations, `xid` and `temp` injections reach it with no change
to the scenario engine; an XID hits GPU 0. Limits: `h200` uses the mock's `h100` profile (name differs, memory total is set to the
farm's), a cleared XID stays until the container restarts, and `down` does not stop it.

**Addendum (owner, 2026-11-09, issue 435): the four limits are fixed.** (1) A scenario `clear` (the farm's or the BMC's) restarts the node's exporter, because DCGM only drops an XID when its host engine restarts; the farm writes the override file before it answers the inject, so the restart does not read a stale one. (2) A node powered off (`down`, or a BMC `power: Off`) stops its real exporter and powering it on starts it, so a scrape fails as for a dead host. Both are `dcgm` scenario steps (`stop`, `start`, `restart`), which need Docker: the web page plays them as skipped, the same as the Kubernetes steps (the page has no Docker, SPEC W-3). (3) `h200` keeps the `h100` profile and the start script rewrites the model name to `NVIDIA H200` (`MOCK_NVML_NAME`); the framebuffer total was already set. (4) `--dcgm-nodes N` (1 to 8, at most the GPU nodes) starts one exporter per node, `dcgm-exporter` for the first and `dcgm-exporter-<node>` for the others, ports 9402 then 9410 upward, one override file per node, GPU UUIDs made distinct per node (`MOCK_NVML_NODE_INDEX`); each costs about 125 MB. The count is a CLI/workbench-file option (`dcgm_nodes`); the page's Cluster architecture sheet has no field for it yet but keeps the saved value when applying.
`nv-hostengine` is in this container only; the nodes carry the `dcgmi` client (issue 443) and reach this engine, so `docker exec workbench-gpu001-1 dcgmi discovery -l` works too (a node with no exporter has no engine to ask). In this container: `docker exec workbench-dcgm-exporter-1 dcgmi discovery -l` lists the GPUs, because the part runs the host engine on 127.0.0.1:5555 inside it.

**Addendum (issue 434): fixed cluster addresses and Prometheus.** Prometheus already scraped both exporters when their part is on (ADR 0073, `benchctl/promtargets.py`: job `dcgm-exporter` with one target per node, job `real-gpu`; nothing is generated when the part is off). What was missing was a fixed address, so a client could not name them without a published port. `benchctl/addressing.py` now plans `real-gpu` at 10.141.255.24 and the DCGM exporters at 10.141.255.50, .51, ... in node order (up to 8, named by `dcgm.service`); the exporters listen on 9400 inside the container, so the cluster address is `http://10.141.255.50:9400/metrics` and `http://10.141.255.24:9400/metrics`. The compose generator assigns them like every other service. The localhost ports (9402, 9410 upward, 9403) stay as the fallback. The Connections rows show the cluster address first and the localhost port in the text. Open (owner decision): the dashboard and rules group `DCGM_FI_DEV_*` by `node`, which the farm sets; the real exporters label by `Hostname` and the scrape's `instance`, and for a node with both a farm series and a real one, a `node` label on the real series would count that GPU twice. Not changed.

## Addendum (2026-12-02, issue 1002): `nvidia-smi` on the simulated GPU nodes

**Context.** A monitoring client without DCGM samples a user's job with `srun --jobid=N --overlap --whole ... nvidia-smi
--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits`. The
simulated GPU nodes had no `nvidia-smi`, so that path always failed.

**Decision.** A stdlib stand-in, `images/node-base/nvidia-smi`, like the `df`/`lfs` shims (ADR 0078). It reads the GPU
exporter farm's `GET /sim/gpus?node=`, which uses the same ranges as the DCGM series, so both views agree: a GPU a job
holds is busy, a pinned temperature shows. Inside a Slurm job or step it lists only that job's GPUs
(`SLURM_STEP_GPUS`, then `SLURM_JOB_GPUS`), renumbered from 0. A CPU node or a powered-off node gets the driver error
(exit 9). On the real-GPU node (ADR 0037) the CDI-injected `/usr/bin/nvidia-smi` runs instead.
The real-GPU health check (NHC `real-gpu-health`) therefore looks for the real tool by its path, `/usr/bin/nvidia-smi`, never
for any `nvidia-smi`: with the stand-in on every node it drained them all on the first integration run (2026-12-02).

**What it simulates.** The CSV layout of `--query-gpu` (header units, `noheader`, `nounits`), `-L`, `-i`, a short
default table, and a refused unknown field. Not simulated: an XID or fallen-off GPU in `nvidia-smi`'s own output (NHC
drains such a node), MIG listings, `-q` and `dmon`, and real process lists.

**Options considered.** Reading the DCGM text from `/metrics` in the shim was rejected: it pulls every node's series
for one line per GPU. Running the real `nvidia-smi` against NVIDIA's mock NVML (as the `dcgm` part does) was rejected
for the default: it costs about 125 MB per node.
