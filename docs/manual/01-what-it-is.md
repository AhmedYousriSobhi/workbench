<p align="center"><img src="../assets/art/01-what-it-is-hero.svg" alt="A cloud of stand-in services and a rack of nodes with the governor badge beside them" width="720"></p>

# 1. What workbench is

**In 30 seconds:** workbench is a pretend HPC cluster for one 16 GB laptop, built to be the thing your monitoring client talks to. Most of what a monitoring client calls is an API, so workbench fakes the APIs, runs real Slurm in small containers, and keeps a governor outside everything that stops the least important parts before memory runs out.

## Do it

Start the cluster with `./scripts/benchctl start` ([chapter 2](02-install-and-start.md)), then come back here to see what you are looking at. Not sure a bigger cluster fits? `./scripts/benchctl preflight --profile std` says so before anything starts.

## What it simulates

A cluster with Slurm, BMCs, BCM, Jira and Grafana, with users, jobs, faults and tickets, so the client under test has a realistic site to connect to. It fits on one **16 GB Ubuntu workstation** because:

- One process (`bmc-farm`) answers for every node's Redfish BMC, and one (`gpu-exporter-farm`) for every GPU's metrics.
- Slurm is real (built from source), but every `slurmd` is a small container from one shared image, and jobs are synthetic.
- A real VM (the fidelity VM) is deferred: no client endpoint needs it ([ADR 0033](../adr/0033-defer-the-fidelity-vm.md)).
- Everything is generated from [sim.yaml](../../sim.yaml), so node names agree everywhere.

## The parts

In the help on the web page, the table below is drawn as a clickable map of the cluster.

<!-- map -->
| Part | Layer | Kind | What it is | Where you reach it |
|---|---|---|---|---|
| Login node | Access | Real | `sshd` and the Slurm client tools (`sbatch`, `squeue`, ...), as on a real login node; users `alice` and `bob` | `ssh -p 2222 alice@127.0.0.1` with the cluster key ([chapter 4](04-nodes-and-shells.md)) |
| `slurmrestd` | Access | Real | Slurm's REST API; callers bring a JWT | a token from `scontrol token` ([chapter 3](03-using-the-cluster.md)) |
| `slurmctld` | Control | Real | the Slurm controller, built from source | `docker exec workbench-slurmctld-1 ...` |
| `cn001`... `gpu001`... | Control | Mixed | compute and GPU nodes: real `slurmd`, one small container each; the GPUs and sensors are simulated | `docker exec -it workbench-cn001-1 bash` ([chapter 4](04-nodes-and-shells.md)) |
| `slurmdbd`, `mariadb` | Data | Real | Slurm accounting (the `accounting` part: on in a default workbench, off in the `min` profile) | `sacct` on the login node |
| Storage | Data | Mixed | no NFS or Lustre: `/scratch` is one real shared directory, and `df` and `lfs` answer from declared mounts | any node or the login node ([Storage](../guides/storage.md)) |
| `bmc-farm` | Management | Simulated | fake Redfish BMCs, one endpoint per node | http://127.0.0.1:8000 |
| `bcm-mock` | Management | Simulated | fake BCM (CMDaemon JSON); the login node also answers `cmsh -c "device; list"` from its state | http://127.0.0.1:8081 |
| `jira-mock` | Management | Simulated | fake Jira REST with failure modes | http://127.0.0.1:8080 |
| `gpu-exporter-farm` | Monitoring | Simulated | fake DCGM GPU metrics | http://127.0.0.1:9400 |
| Prometheus, Grafana, Alertmanager | Monitoring | Real | metrics, dashboards and alerts (each alert opens a Jira mock ticket) | :9090, :3000, :9093 |
| Web page | workbench | workbench tool | one dashboard over everything | http://127.0.0.1:8088 |
| Governor | workbench | workbench tool | memory protection on the host | `benchctl status` |
| `benchctl scenario`, `benchctl load` | workbench | workbench tool | timed faults and simulated users (host CLI and login node, no container) | see [chapter 6](06-scenarios.md) |

**Layer** is the dashboard's layer for the part. **Kind:** *real* is the upstream software, *simulated* is a workbench stand-in that answers like the real thing, *mixed* is real software on simulated hardware.

Everything listens on `127.0.0.1` only, except the governor's metrics, which bind the Docker bridge address. Teleport access is an optional part ([chapter 4](04-nodes-and-shells.md)). Simulated users and a ticket bot run on the login node with `benchctl load on` ([client testing guide](../guides/client-testing.md#give-the-client-a-live-queue)). [PROGRESS.md](../PROGRESS.md) lists what is built.

## Profiles

A profile chooses which parts run and carries a memory budget that `benchctl up` enforces.

| Profile | What is on | Budget |
|---|---|---|
| `min` | core, mocks, 4 compute nodes, scenarios | 0.5 GB expected |
| `std` | `min` plus accounting, 16 compute nodes, load simulators | 0.9 GB expected |
| `full` | `std` plus 32 compute nodes, more fake nodes | 1.2 GB expected |
| `jira-real` | `std` with a real Jira Data Center instead of the mock | 3.2 GB expected |
| `mac-agent` | `min` plus an external macOS agent | 0.5 GB local |

The quick start uses `min`. `up` refuses a profile that does not fit in the memory free right now and names one that does.

## Priority classes

Every container declares a memory limit and a class, **P0 to P6**. When memory is tight the governor acts on the highest
number first: P6 (VM, Jira DC), P5 (load), P4 (compute nodes), P3 (Kubernetes), P2 (mocks), P1 (Slurm core, app). P0 is
the governor and the web page, and is never touched. In the stack today: slurmctld and slurmrestd P1, mocks and
accounting P2, compute nodes P4, load simulators P5.

## The one rule about privilege

Containers are unprivileged (no added capabilities, no Docker socket) and memory-limited. The web page has no Docker
access; it only talks to the governor's socket. Nothing here needs `sudo`; the optional root governor service is the one
exception you may choose ([chapter 7](07-governor.md)).

## Under the hood

One process plays all the BMCs and one plays all the GPU exporters, so a node costs a few megabytes, not a machine. The Slurm part is the real thing, which is why `sinfo`, node states and `slurmrestd` authentication behave as on a real cluster.

> [!HOOD]
> The BMC farm is one process that picks the node from the request's `Host` header (`cn001` or `bmc-cn001`), and the profile budgets are measured use plus 15 percent, never above a container's cap. Slurm is built from source in the node base image; GPUs, cgroups and jobs are simulated.

Source: `components/bmc-farm/bmc.py`, `benchctl/memory.py`, `profiles/*.yaml`, `webui/static/js/circuitlayout.js` (the layers), `compose/observability.yml` (upstream monitoring images), ADR 0002, ADR 0013, ADR 0018, ADR 0025.

## Tips and gotchas

> [!TIP]
> Not sure a profile fits? `./scripts/benchctl preflight --profile std` says so before anything starts.

> [!WARNING]
> The numbers in the profile table are what `benchctl up` enforces. Do not start a profile on a laptop that is already busy; `up` will refuse and name one that fits.

## If it goes wrong

| You see | Why | Do this |
|---|---|---|
| `up` refuses a profile | it does not fit in the memory free right now | close a few programs, or use the smaller profile it names |

## Learn more

[Install and start](02-install-and-start.md) · [The governor](07-governor.md) · [Memory guide](../guides/memory.md) · [Architecture overview](../architecture/02-architecture.md)
