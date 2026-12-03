<p align="center"><img src="../assets/art/04-nodes-and-shells-hero.svg" alt="A terminal, the login node as the only door, and a rack of nodes behind it" width="720"></p>

# 4. Nodes and shells

**In 30 seconds:** open a shell on any simulated node with one command, or log in over SSH through the login node the way a real user would. Teleport and several login nodes are optional.

## Do it

```bash
./scripts/benchctl get nodes                 # who is alive
./scripts/benchctl exec cn001 -u alice       # a shell on a node as a simulated user
```

The rest of this chapter has every way in.

Open a shell on a node with `benchctl exec` (a thin wrapper over `docker exec`), or over SSH through the login node: compute and GPU nodes run `sshd`, reachable only from there ([ADR 0014](../adr/0014-sshd-on-compute-nodes.md)). The controller runs none. The optional [fidelity VM](#the-fidelity-vm) is a real machine with its own `sshd`.

## Find the nodes

Node names come from [sim.yaml](../../sim.yaml): compute nodes `cn001`, `cn002`, ... and GPU nodes `gpu001`, `gpu002`, ...
Each container is named `workbench-<name>-1`.

```bash
./scripts/benchctl get nodes                                     # the nodes and their state (add --json for scripts)
./scripts/benchctl get services                                  # every container of the stack
docker ps --format '{{.Names}}' --filter label=workbench.class      # the same with docker
docker ps --format '{{.Names}}' --filter label=workbench.node       # only compute and GPU nodes
docker exec workbench-slurmctld-1 sinfo -N -l                       # Slurm's view of the nodes
```

![Terminal: docker ps lists workbench-cn001-1 through workbench-gpu002-1, then a command run in cn001 and one as alice in gpu001](img/term-find-and-shell.png)

*Real output from the `min` profile: the six node containers, a command run inside `cn001`, and the simulated user `alice` on `gpu001` with its eight fake GPU device files.*

## Look at one node

```bash
./scripts/benchctl describe node gpu001          # add --json for scripts
```

It prints, like `kubectl describe`:
- the container: state, image, memory limit, priority class;
- Slurm's view: state, partitions, CPUs, memory, and the reason when drained;
- the jobs running on it;
- the GPUs: how many, which are busy and which idle, any XID error;
- the BMC: power, CPU temperature, fans;
- how to `ssh` to it.

A source that does not answer becomes one `Note:` line (for example `container not found: is the stack up?`), never an error.

The web page shows the same text in the **Info** card of a node's panel, without the Docker and Slurm lines. The page has no Docker access by design.

## Open a shell

```bash
./scripts/benchctl exec slurmctld              # the controller
./scripts/benchctl exec cn001                  # a compute node
./scripts/benchctl exec gpu001                 # a GPU node (fake GPU device files /dev/workbench-gpu0..7)
./scripts/benchctl exec cn001 -u alice         # the same node as a simulated user
./scripts/benchctl exec cn001 -- hostname      # one command, no shell
./scripts/benchctl ssh cn001                   # a root shell (same as exec, shorter)
./scripts/benchctl ssh alice@cn001             # a real SSH login as alice, through the login node
./scripts/benchctl ssh alice@gpu001 -- ls /dev/workbench-gpu0   # one command over SSH (simulated GPUs; nvidia-smi is a stand-in)
# the long form, same result: docker exec -it workbench-cn001-1 bash
```

The shell starts as root *inside the container*; that is not root on your host. Simulated users (`alice`, `bob`, from
`sim.yaml`) exist with the same UID on the controller and every node. Exit with `exit` or Ctrl-D.

The simulated users' login shell is `bash`, so a terminal session (a client's terminal, `ssh -p 2222 alice@127.0.0.1`, or
`docker exec -u alice -it ... bash`) has Tab completion for commands, paths and Slurm tools (`squeue`, `sbatch`, `scontrol`...),
the up arrow and Ctrl-R for history, and a `user@node:dir$` prompt. Commands a client runs without a terminal are unaffected.

Useful things to run inside:

```bash
scontrol show node $(hostname)     # this node as Slurm sees it
sbatch --wrap "sleep 60"           # from the controller, as a user: docker exec -u alice ...
ls /dev/workbench-gpu*                # the fake GPUs (GPU nodes only)
```

## Limits to know

- **Nodes can freeze or stop under memory pressure.** The governor pauses (L3) then stops (L4) low-priority containers. Compute nodes are among the first (class P4).
  - A shell that hangs may be a paused container. Check `./scripts/benchctl status`.
  - Un-pausing happens by itself after 60 s calm.
  - A stopped node comes back with the governor's `start` command or `benchctl up`.
- Nodes are small: each is capped at 60 MB and runs `slurmd` and `munge`, not a full set of system services.
- Scaling down (`benchctl scale 2`) removes nodes, and a shell open on one ends.
- Nodes run `sshd`, reachable only through the login node (`ssh cn001` there, ADR 0014).
- There is no real NFS or Lustre. The mounts are declared, and `df`, `df -i`, `lfs df`, `lfs quota` and the `node_filesystem_*` series show them.
- `/scratch` is one real shared directory on every node and the login node, for datasets and job output ([storage guide](../guides/storage.md)).
- Do not add `--privileged`, extra capabilities or the Docker socket to a container; `benchctl doctor` fails the stack if
  you do, and the governor's watchdog flags it.

## The fidelity VM

One real Ubuntu VM (libvirt/KVM, 2 vCPU, hard cap 2 GB), for what containers cannot prove: real kernel counters, systemd,
`sshd`, real `node_exporter`. It is on demand and is class P6, the first thing the governor saves under pressure.
It needs `vagrant` with the `vagrant-libvirt` plugin.

```bash
cd fidelity-vm
./bin/up.sh                        # memory pre-check, then vagrant up (retries); prints the VM's IP and key path
vagrant ssh fidelity               # a shell, from inside fidelity-vm/
ssh -i .vagrant/machines/fidelity/libvirt/private_key vagrant@<IP>      # plain ssh with the printed IP
./bin/down.sh                      # destroy it
```

## Login nodes: how many, and how each one lets you in

By default there is one login node, `login`, reached by direct SSH. You can have 1 to 8, each with its own way in, so you can
test Teleport against a login node that has no direct SSH at all.

| Mode | What it means | Published port | Key login | Teleport |
|---|---|---|---|---|
| `ssh` | direct SSH with the cluster key (the default) | `127.0.0.1:2222`, then 2223, ... by position | yes | no |
| `teleport` | only a Teleport certificate gets in | none | refused | yes |
| `both` | either | yes | yes | yes |

The first node is `login`, then `login2`, `login3`, ... (addresses 10.141.255.254, .252, .251, ...).

**1. Choose the layout** (pick one):

```bash
./scripts/benchctl start --login ssh,teleport          # login = direct SSH, login2 = Teleport only
./scripts/benchctl up --login both,teleport,ssh        # three login nodes
```

`--login` takes one mode per node, comma separated; Tab completes the modes. A `teleport` or `both` node turns the Teleport part on by itself. To keep a layout, set it in `sim.yaml`:

```yaml
login: [ssh, teleport]
```

or in the page: **left nav → ⚙ Cluster architecture → Login nodes** (**Add login node**, pick *Direct SSH*, *Teleport only* or *Direct SSH and Teleport* for each, **Apply**).

![The Cluster architecture sheet: three login nodes, each with its own way in](img/web-login-nodes-light.png)

**2. See how to reach each one.** The page's **Connections** tab has one row per login node with the exact command, and `./scripts/benchctl up` prints them:

![Connections: login (direct SSH), login2 (Teleport only), login3 (both)](img/web-login-connections-light.png)

**3. Use them.**

```bash
ssh -i compose/generated/secrets/ssh/id_ed25519 -o IdentitiesOnly=yes -p 2222 alice@127.0.0.1       # login   (ssh or both)
ID=compose/generated/secrets/teleport/identity/alice
tsh --proxy=10.141.255.30:3080 --insecure -i $ID ssh alice@login2                 # login2  (teleport or both)
```

`-o IdentitiesOnly=yes` matters if you use `ssh-agent`: without it ssh offers every agent key first, and the server ends the login after six ("Too many authentication failures") before the cluster key is tried.

- A key offered to a `teleport` node is refused (`Permission denied`), and it has no published port.
- A node set to `ssh` is not registered in Teleport, so `tsh ls` does not list it.
- With fewer login nodes than before, the extra containers are removed on the next `up`.
- The client profile export (`benchctl export profile`) uses the first node that takes a key.

## Teleport: `tsh` to the login nodes and the nodes

The optional **Teleport** part is auth and proxy in one container, with about a 256 MB limit ([ADR 0020](../adr/0020-teleport-agentless-openssh.md)). It is off by default.

With it, a client reaches through Teleport:
- the login nodes that use Teleport (`teleport` or `both`, see above);
- every compute and GPU node.

Nodes keep their own `sshd` and trust the Teleport CA (Teleport's agentless OpenSSH mode). No Teleport process runs on a node.

**Match your `tsh` to the server.** Teleport supports a `tsh` of the same or one older major version, not a newer one.

`benchctl doctor` (and `benchctl up` with Teleport on) compares your `tsh` with `teleport.version` in `sim.yaml`. When yours is newer, it prints one line naming both versions and the fix:
- install a `tsh` of the server's major version, or
- set `teleport.version` to yours.

### Steps

**1. Turn it on** (pick one; add `--login both` or `--login teleport` to make a login node reachable through it):

```bash
./scripts/benchctl start --access teleport        # from a terminal (adds Teleport to what runs; leaves the page up)
./scripts/benchctl up --with teleport             # the same on a running cluster, without the page
```

or in the page: **left nav → ⚙ Cluster architecture → Access → Teleport → Apply** (press twice to confirm), see [the web page](05-web-page.md#teleport-from-the-page). Then check it: the `teleport` card in the entity list says `answering`.

**2. Reach it with an identity file.** Nothing to set up: one file per user in `sim.yaml`, valid for `teleport.cert_ttl` (12 h by default; `benchctl up` writes fresh ones).

```bash
ID=compose/generated/secrets/teleport/identity/alice
tsh --proxy=10.141.255.30:3080 --insecure -i $ID ls                          # the Teleport login nodes and every node
tsh --proxy=10.141.255.30:3080 --insecure -i $ID ssh alice@cn001 hostname    # a command on a node
```

`--insecure` is needed because the proxy's certificate is self-signed. benchctl's own calls to the proxy do not skip the check: they pin that certificate (`compose/generated/secrets/teleport/proxy_ca.pem`); if `benchctl up` says the proxy did not present it, check that nothing else uses port 3080, then run `benchctl down` and `benchctl up --with teleport`. Each `ssh` shows up in the page as a dot from the clients to the Teleport box.

**3. Or use `tsh login` and the browser** (a password and a one-time code, because Teleport 18 cannot turn the second factor off):

```bash
./scripts/benchctl add invite alice     # prints a one-time link
```

Open the link in a browser (accept the certificate warning), choose a password and scan the QR code with an authenticator app (or keep the secret it shows for `oathtool`). Then:

```bash
tsh login --proxy=10.141.255.30:3080 --insecure --user=alice
tsh ls
```

The Teleport web UI is at `https://10.141.255.30:3080` (same login).
- The proxy has its own private address and the name `teleport.workbench.test`. The name resolves inside the cluster.
- On this machine, add it once. It needs your sudo, and workbench never runs it for you: `echo '10.141.255.30 teleport.workbench.test' | sudo tee -a /etc/hosts`
- `127.0.0.1:3080` stays as a fallback.
- The page lists the address and the command in **Connections** (the Teleport row), and shows Teleport's traffic in the Infrastructure architecture.

![The Infrastructure architecture with Teleport: a dot travels from the clients to the Teleport box for each SSH connection](img/web-infrastructure-light.png)

**What survives a rebuild.**

- **The same Teleport cluster** (see *Keep or reset the Teleport cluster* below).
- **Your password survives `up`.** `benchctl up` creates a Teleport user only when it does not exist yet, so the password and one-time code you chose from an invite stay. (Before this fix every `up` replaced the users and `tsh login` then said *invalid username or password*; run `benchctl add invite <user>` once to set them again.)

**A login or compute node you drop is forgotten.** `benchctl up` removes the Teleport registration and the host certificate of every node the workbench no longer has, so `tsh ls` lists only what exists (before this, a dropped `login2` stayed registered and a dial failed with *no route to host*).

**Good to know.**

- A Teleport container created before the page showed Teleport has no diagnostics port yet, so the card says `not answering` and no dots appear; run `./scripts/benchctl up --with teleport` once to recreate it.
- Your `tsh` must not be a newer major version than the server (`teleport.version` in `sim.yaml`, default 18.x); use a separate `TELEPORT_HOME` if you keep other Teleport profiles.
- Not simulated: the Teleport agent's extras (dynamic labels, session recording that survives a dropped connection, session sharing), Kubernetes, web and database access.

### Kubernetes (optional part)

```bash
./scripts/benchctl up --with k8s        # or --workload kubernetes
```

This adds a real Kubernetes control plane (etcd, API server, scheduler, controller manager) and KWOK, which plays the nodes. About 0.3 GB of memory. The first start pulls about 400 MB of images.

- **Nodes:** fake and separate from the Slurm nodes: `kcn001`, `kcn002` (CPU) and `kgpu001`, `kgpu002` (8 GPUs each, labelled as GPU Feature Discovery does). Change them under `kubernetes:` in `sim.yaml`, set the counts with `--k8s-nodes N` (GPU nodes) and `--k8s-cpu-nodes N`, or use the page (Cluster architecture).
- **Machines:** the Kubernetes nodes have BMCs and BCM entries. `benchctl get nodes`, `benchctl describe node kgpu001` and the scenario BMC steps know them.
- **Power and heat:** a BMC power-off or an overheat step also reports the node NotReady; `clear` or power-on brings it back.
- **Pods:** they never really run, so there are no real pod logs: `kubectl logs` shows canned log lines (`crashloop` in `team-b` also has `--previous`), and `kubectl top` shows the usage set in the pods' annotations. A pod labelled `workbench_fault` (the fixtures have crash-looping, OOM-killed, image-pull and failed-job ones) shows the status a kubelet would report.
- **DRA:** each GPU node also publishes a `ResourceSlice` (driver `gpu.sim.test`, one device per GPU, UUIDs as in the DCGM series). The pod `dra-train` in `team-a` gets its GPU through a `ResourceClaim` the real scheduler allocates (`kubectl -n team-a get resourceclaim -o yaml`, ADR 0076).
- **Queues (Kueue):** `kubectl api-resources | grep kueue` lists `clusterqueues`, `localqueues` and `resourceflavors` (Kueue v0.20.6, v1beta2). There is no Kueue controller, so the counts are fixtures.
  - As alice on the login node, list the cluster queues with `kubectl get clusterqueues`. It shows pending and admitted counts for `gpu-training`, `gpu-inference`, `cpu-batch` and `legacy-h100` (inactive).
  - Also try `kubectl get localqueues -A` and `kubectl get clusterqueue legacy-h100 -o jsonpath='{.status.conditions}'`.
  - The `limited` user (`~/.kube/limited.yaml`) can read only the LocalQueues of `team-a`.
  - Scenario `k8s-queue-inactive` takes `gpu-training` out of service and back (ADR 0034 addendum).
- **Priorities and quotas:** the fixtures carry three priority classes (`inference`, `training`, `best-effort`), a quota of two DRA devices in `team-a`, and an `inference` deployment with a disruption budget that blocks a drain. Scenarios `k8s-preempt`, `k8s-drain-blocked` and `k8s-api-throttled` play them (ADR 0077).

**s-login and k-login.** A login node can serve one scheduler. Add `:slurm` or `:k8s` to its mode.
- An s-login has the Slurm tools and no kubeconfig.
- A k-login has `kubectl` and the kubeconfigs and no Slurm configuration.
- A bare `ssh` serves both.

The Cluster architecture sheet has a second list per login node. The diagram draws the Slurm nodes and the Kubernetes nodes as separate groups. Each login points at the group it serves (`jump host` for Slurm, `kubectl` for Kubernetes):

With the default single login node (a bare `ssh`) one node serves both and listens on port 2222. Only with several login
nodes does each get its own port, by position: here `login` (s-login) is 2222 and `login2` (k-login) is 2223.

```bash
./scripts/benchctl up --with k8s --login ssh:slurm,ssh:k8s      # login = s-login (2222), login2 = k-login (2223)
ssh -i compose/generated/secrets/ssh/id_ed25519 -o IdentitiesOnly=yes -p 2223 alice@127.0.0.1 kubectl get nodes
```

From a login node a user has `kubectl` and a read-only kubeconfig (`~/.kube/config`, cluster-wide) and a namespace-limited one
(`~/.kube/limited.yaml`, only `team-a`). These use port 2222, the default single login node; with `--login ssh:slurm,ssh:k8s`
use 2223, the k-login:

```bash
ssh -i compose/generated/secrets/ssh/id_ed25519 -o IdentitiesOnly=yes -p 2222 alice@127.0.0.1 kubectl get nodes
ssh -i compose/generated/secrets/ssh/id_ed25519 -o IdentitiesOnly=yes -p 2222 alice@127.0.0.1 kubectl get pods -A
```

Six more files sit beside them in each user's `~/.kube` for a client's Discover step to judge: loose (world- or group-writable), foreign-owned, root-owned, an exec plugin that prints a token and a plugin that needs a browser. They never replace `config`. Owners, modes and what to expect are in [Kubeconfig files a client must judge](../guides/client-testing.md#kubeconfig-files-a-client-must-judge).

You, the administrator, have `compose/generated/secrets/k8s/admin.kubeconfig` (API on `127.0.0.1:6443`); never hand it to a client.
Faults: scenarios `k8s-node-notready` (a GPU node reports NotReady, then recovers) and `pod-crashloop`
([chapter 6](06-scenarios.md)). Not built: a real node (real pod logs), metrics-server, Kubernetes through Teleport. See ADR 0034.

### Keep or reset the Teleport cluster

A Teleport cluster has an identity: its certificate authority, its users and their passwords. A client's saved `tsh` session
is signed by that authority. If the cluster is rebuilt with a new one, the session fails with
`remote error: tls: unknown certificate authority` (even though `tsh status` says it is still valid) and every password is gone.

**Normal use: do nothing.** `benchctl down`, `benchctl up` and `benchctl add invite` save the identity to `compose/generated/secrets/teleport/state`.

At the next `up`, the saved identity is restored when both hold:
- the Teleport data (`compose/generated/teleport/data`) is empty;
- `teleport.version` in `sim.yaml` is unchanged.

It is the same authority, so sessions, passwords and node certificates still work. The clients stay logged in.

The save is taken at those three commands. A password you set in the browser is therefore safe after the next `down` or `up`, but not after a power cut before that.

**Start a really new cluster** (a clean test, a corrupted Teleport, a new `teleport.version`): stop first, then delete both folders.
Do it after `down`, because `down` saves the identity again.

```bash
./scripts/benchctl down
./scripts/benchctl remove teleport-state     # asks first; -y skips the question; refuses while Teleport runs
./scripts/benchctl up --with teleport        # or: ./scripts/benchctl start --addons --login ssh,teleport
```

`remove teleport-state` deletes `compose/generated/teleport/data` and `compose/generated/secrets/teleport/state` (by hand:
`rm -rf` both; deleting only `data` brings the old cluster back from `state`). `./scripts/verify.sh --unit teleport --clean` does this deletion itself.

**Then every client signs in again** (the new cluster knows nobody):

```bash
tsh logout --proxy=10.141.255.30:3080 --insecure     # drop the old session; or: rm -rf ~/.tsh/keys/10.141.255.30 ~/.tsh/10.141.255.30.yaml
./scripts/benchctl add invite alice                  # one-time link: choose the password and the one-time code
tsh login --proxy=10.141.255.30:3080 --insecure --user=alice
```

The monitoring client's own **Log in** button does the last step. If you see `unknown certificate authority` after a rebuild you did not
expect, run the three lines above: the client holds a session from an older cluster.

## What you will see

The screenshots in this chapter are real terminal output from the `min` profile; the web page's node panel shows the same nodes ([chapter 5](05-web-page.md)).

## Under the hood

The login node is the only machine you reach from the host.
- Compute and GPU nodes run `sshd` too, but publish no port. You reach them only through the login node.
- Access is by key, with no root and no password, for the simulated users only.
- `benchctl exec` skips SSH and uses `docker exec`. The shell it opens is root inside the container, not on your host.

> [!HOOD]
> One host key and one cluster key are shared by all nodes (a simulation shortcut, like the shared munge key), and the login node trusts that host key, so the hop to a node asks no question. With Teleport on, nodes keep their own `sshd` and trust Teleport's certificate authority; no Teleport process runs on a node.

Source: `benchctl/logins.py`, `benchctl/teleport.py`, ADR 0014, ADR 0020.

## Tips and gotchas

> [!TIP]
> Tab completion works in a user's shell: commands, paths and Slurm tools, with history on the up arrow and Ctrl-R.

> [!WARNING]
> A shell that hangs may be a paused container, not a bug: the governor pauses low-priority nodes under memory pressure. Check `./scripts/benchctl status` first.

## If it goes wrong

| You see | Why | Do this |
|---|---|---|
| a shell hangs or ends | the node was paused or stopped, or scaled away | `./scripts/benchctl status`, then `benchctl up` |
| `unknown certificate authority` from `tsh` | Teleport's authority was recreated | see "Keep or reset the Teleport cluster" below |

## Learn more

[Using the cluster](03-using-the-cluster.md) · [The governor](07-governor.md) · [SSH connection testing](../guides/ssh-connection-testing.md) · [ADR 0014](../adr/0014-sshd-on-compute-nodes.md)
