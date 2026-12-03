# For HPC engineers: what is real, what is simulated

**In 30 seconds:** Slurm is the real thing (built from source, real `slurmctld`, `slurmd` and `slurmdbd`), so the Slurm commands you know work as a user on the login node. The hardware is simulated: GPUs, BMCs, BCM, InfiniBand and storage answer like the real ones but do no work. Jobs run `sleep` (or bounded `stress-ng`). This page maps your cluster onto workbench, row by row.

## Do it

Start a cluster, then log in as a user the way you would on a real site:

```bash
./scripts/benchctl start
ssh -i compose/generated/secrets/ssh/id_ed25519 -o IdentitiesOnly=yes -p 2222 alice@127.0.0.1
```

On the login node, as `alice`:

```bash
sinfo                                         # partitions cpu and gpu
sbatch -p cpu -o /dev/null --wrap='sleep 60'  # a batch job
squeue -u alice
srun -N2 -p cpu hostname -s                   # one step on two nodes
scontrol show node gpu001
```

`benchctl` does the same jobs with less typing (`benchctl submit`, `benchctl get nodes`), and the tutorials show both.

## Your cluster, mapped

| On a real cluster | In workbench | Source |
|---|---|---|
| Slurm daemons and commands | real, Slurm 26.05.5 built from source; other listed releases with `benchctl up --slurm-version X` | `images/node-base/Dockerfile`, [Slurm version](slurm-version.md) |
| Compute and GPU nodes | one small container each, running real `slurmd`; 4 compute (`cn001`...) and 2 GPU nodes (`gpu001`...) by default | `sim.yaml` |
| Login node | a container with `sshd` and the Slurm client tools; users `alice` and `bob` | `images/login/Dockerfile`, [Nodes and shells](../manual/04-nodes-and-shells.md) |
| Partitions | `cpu` (default) and `gpu`, from `sim.yaml` `partitions:` | `benchctl/slurmconf.py` |
| GPUs and GRES | `Gres=gpu:h200:8` per GPU node; the GPUs are 8 stand-in device files; MIG-style typed GRES is optional | `benchctl/slurmconf.py`, [QOS and preemption](qos-and-preemption.md) |
| `nvidia-smi` | a stand-in on every node: numbers come from the GPU metrics, and inside a job it lists only that job's GPUs; it covers `--query-gpu`, `-L` and `-i`, not every flag; a CPU node prints the no-driver error | `images/node-base/nvidia-smi` |
| DCGM metrics | a farm that serves DCGM-style series for every GPU and follows Slurm's allocation | [Client testing](client-testing.md) |
| cgroups (memory, CPU, device limits) | **not enforced**: `TaskPlugin=task/none`, `ProctrackType=proctrack/linuxproc`; `--mem` and `--cpus-per-task` only steer scheduling; each node container has a Docker memory limit | `benchctl/slurmconf.py` |
| Accounting (`sacct`, QOS, fairshare) | real `slurmdbd` and MariaDB in the default workbench and the `std` profile; off in `min` | [Using the cluster](../manual/03-using-the-cluster.md) |
| `sstat` on a running job | real: usage read from `/proc` every 10 s | `benchctl/slurmconf.py` |
| Prolog, epilog, NHC | real: the node health check runs as `HealthCheckProgram`, prolog and epilog, and drains a bad node | [NHC checks](nhc-checks.md) |
| Power and reboot | real `scontrol power down` / `up` and `scontrol reboot`, carried out through the simulated BMCs | [Power and reboot](power-and-reboot.md) |
| Slurm REST | real `slurmrestd` with JWT (`scontrol token`) | [Using the cluster](../manual/03-using-the-cluster.md) |
| Topology | optional real `topology.conf` (tree or block) | [Topology](topology.md) |
| BMCs | **Redfish only**, over HTTPS, one address per node on `ipminet` (10.148.x.x); no IPMI, so `ipmitool` has nothing to talk to | `components/bmc-farm/bmc.py`, [Redfish conformance](redfish-conformance.md) |
| Bright / BCM | a CMDaemon-style JSON API, and `cmsh -c "device; list"` on the login node | [What workbench is](../manual/01-what-it-is.md) |
| InfiniBand | port state in the exporter's metrics, which the health check reads; no fabric, no `ibstat` | [Scenarios and faults](../manual/06-scenarios.md) |
| Shared storage | no NFS, Lustre or GPFS; `/scratch` is one real shared directory, and `df`, `lfs df`, `lfs quota`, `mmlsquota` answer from declared mounts | [Storage](storage.md) |
| Kubernetes | optional real control plane with simulated (KWOK) nodes | [Use Kubernetes](../tutorials/08-use-kubernetes.md) |

## What works as a user

From the login node as `alice` or `bob`, these are covered by live tests:

- `sbatch` with `-p`, `--gres=gpu:N`, `--qos`, `--nodelist`: `tests/real/test_qos_real.py`, `test_nvidia_smi_real.py`.
- `sbatch --array`, `salloc` with an `srun` step, and `srun -N2` across two nodes: `tests/real/test_native_slurm_real.py` (not run live yet).
- `sstat -j JOB.batch`: `tests/real/test_slurm_metrics_real.py`.
- `srun --jobid=N --overlap ... nvidia-smi` inside a GPU job: `tests/real/test_nvidia_smi_real.py` (not run live yet).

`sinfo`, `squeue`, `scontrol`, `scancel` and `sacct` are the stock Slurm client tools, installed on the login node.

## What is not there

| You might reach for | Instead |
|---|---|
| MPI, PMIx (`srun --mpi=pmix`) | Slurm is built without PMIx and no MPI library is installed; a multi-node `srun` of a plain command works |
| Lmod, `module load` | not installed; there is no software stack to load |
| `pdsh`, `clush` | not installed; use `benchctl exec NODE -- CMD`, or `ssh` from the login node in a loop |
| `ipmitool`, IPMI over LAN | Redfish only: `curl -k https://BMC_IP/redfish/v1/` or the farm on http://127.0.0.1:8000 |
| `ibstat`, `ibdiagnet` | none; InfiniBand faults are injected into the metrics (`ib-port-down` scenario) |
| Real compute, real GPU work | jobs run `sleep`; `--work stress` runs bounded `stress-ng` so node CPU and memory follow the job |
| Root on a node from the login node | `benchctl ssh cn001` opens a root shell inside the container, not on your host |

The governor may pause or stop nodes when host memory runs low; that is workbench protecting your machine, not a Slurm event ([The governor](../manual/07-governor.md)).

## Learn more

- [Nodes and shells](../manual/04-nodes-and-shells.md): every way into a node.
- [Slurm resilience](slurm-resilience.md): kill `slurmd` under a running job and read the trace.
- [QOS, priority and preemption](qos-and-preemption.md): real QOS limits and requeue.
- [Scenarios and faults](../manual/06-scenarios.md): break nodes on a timer.

## Under the hood

Slurm is real because a mock cannot reproduce what its daemons do under a job; everything a monitoring client reads only through an API is simulated to fit in 16 GB. Slurm runs unprivileged in its containers, which is why cgroup enforcement is off.

Source: `benchctl/slurmconf.py`, `images/node-base/Dockerfile`, `images/login/Dockerfile`, `images/node-base/nvidia-smi`, `components/bmc-farm/bmc.py`, [ADR 0025](../adr/0025-slurm-is-real-the-rest-is-simulated.md), [ADR 0002](../adr/0002-slurm-from-source-no-extra-privileges.md).
