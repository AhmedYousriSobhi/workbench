# workbench

workbench is a simulated HPC and AI cluster that runs on one 16 GB Ubuntu workstation. Point your monitoring client at it, break things on purpose, and see whether the client notices.

## What do you want to do?

- **Start it for the first time:** [Tutorial 1, Your first cluster](../tutorials/01-first-cluster.md) (10 minutes).
- **Look around before reading:** [The Tour](00-tour.md) (five minutes, one picture per step).
- **Break a node and watch it heal:** [Tutorial 3, Break a node](../tutorials/03-break-a-node.md).
- **Point my monitoring client at it:** [Tutorial 5, Connect your client](../tutorials/05-connect-your-client.md).
- **Open a shell on a node, or run a job:** [Tutorial 4, A shell and a job](../tutorials/04-shell-and-job.md).
- **Find the right command:** [Which command do I use?](11-which-command.md)
- **Fix something that is not working:** [Troubleshooting](09-troubleshooting.md).
- **Not sure?** [Pick your role](../guides/start-here.md), or browse [all tutorials](../tutorials/README.md).

> [!TIP]
> Short on time? Start with the three commands at the top of [Getting started](../guides/getting-started.md#quickest-way).

## The chapters

Read them in order, or jump to the one you need.

| # | Chapter | You will learn |
|---|---|---|
| 0 | [The Tour](00-tour.md) | eight stops, five minutes: start it, look, break a node, watch it heal |
| 1 | [What workbench is](01-what-it-is.md) | what is real and what is faked, the parts, the profiles, the ports |
| 2 | [Install and start](02-install-and-start.md) | prerequisites, first start, stop, status |
| 3 | [Using the cluster](03-using-the-cluster.md) | up, scale, down, Slurm jobs, the mock services, Grafana |
| 4 | [Nodes and shells](04-nodes-and-shells.md) | **how to open a shell on a node** (`ssh` through the login node, or `docker exec`), users, the fidelity VM |
| 5 | [The web page](05-web-page.md) | login, layout, the entity list, the Infrastructure architecture, Teleport, node actions, plan, scenarios |
| 6 | [Scenarios and faults](06-scenarios.md) | play, fast-forward, inject by hand, write your own |
| 7 | [The governor](07-governor.md) | memory protection, levels, what gets paused or stopped |
| 8 | [Configuration](08-configuration.md) | `sim.yaml`, profiles, changing the topology |
| 9 | [Troubleshooting](09-troubleshooting.md) | symptoms, causes, fixes, the diagnostics bundle |
| 10 | [Reference](10-reference.md) | every command, script, port, file and environment variable |
| 11 | [Which command do I use?](11-which-command.md) | which command, which profile, what to run for each goal |
| 12 | [Glossary](12-glossary.md) | the words used in the manual and the web page |

The same pages open inside the web page: click **? Help** in its header (http://127.0.0.1:8088/help/), with a sidebar and search.

## Find your goal

The [tutorials](../tutorials/README.md) walk through each goal below step by step.

| I want to... | Read |
|---|---|
| test my monitoring client against a cluster | [Testing a client against workbench](../guides/client-testing.md) |
| fill in a run-sheet while I test the client, one scenario per row | [Client test worksheet](../guides/client-test-worksheet.md) |
| see what a cluster costs before I start it | [Choose the workbench](../guides/choose-workbench.md) |
| import the whole cluster into the client in one step | [Export a profile](../guides/export-profile.md) |
| connect one component at a time (Grafana, Jira, SSH, ...) | [Client setup by component](../guides/client-setup-by-component.md) |
| test the client's SSH handling (hung, down, changed host key) | [SSH connection testing](../guides/ssh-connection-testing.md) |
| test tickets: create, note, change status, a node that drains and gets a ticket | [Tickets and their scenarios](../guides/jira-tickets.md) |
| test what a running job does when `slurmd` or `slurmctld` restarts | [Slurm resilience](../guides/slurm-resilience.md) |
| change what the node health check looks at | [NHC checks](../guides/nhc-checks.md) |
| fix Teleport's `unknown certificate authority`, or start a fresh Teleport cluster | [Keep or reset the Teleport cluster](04-nodes-and-shells.md#keep-or-reset-the-teleport-cluster) |
| draw on a diagram canvas (colours, fonts, wires) | [Web UI canvas](../guides/web-ui-canvas.md) |
| work through the backlog | [Issue triage](../guides/issue-triage.md) |

## Conventions

- Commands run from the repository root. `./scripts/benchctl <cmd>` runs benchctl without activating the virtualenv.
- Nothing in the normal start, use and stop path needs `sudo`.
- "Node" means a simulated node: a container (a compute or GPU node running `slurmd`), not a machine.
- A part that is not built yet is marked **not built**; [PROGRESS.md](../PROGRESS.md) is the live list.
- Where the documents disagree, [SPEC.md](../../SPEC.md) wins. [The architecture](../architecture/README.md) explains why workbench is built this way.
