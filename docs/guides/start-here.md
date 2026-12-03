# Start here, by role

**In 30 seconds:** find your row, then read its links from left to right. Each row has five links or fewer, in the order a newcomer should read them. Everyone starts with the same first step: [1. Your first cluster](../tutorials/01-first-cluster.md), which is the 10 minute walk-through.

## I test a monitoring client

You point a client at the cluster, break something, and check that the client notices.

1. [1. Your first cluster](../tutorials/01-first-cluster.md): start a small cluster, look at it, stop it.
2. [Testing a monitoring client](client-testing.md): what is real, what is simulated, and how to run a scenario.
3. [5. Connect your client](../tutorials/05-connect-your-client.md): import the running cluster into the client in one step, then break something while it watches.
4. [Client setup by component](client-setup-by-component.md): the settings for each part (Slurm, BMC, Jira, Kubernetes).
5. [Client test worksheet](client-test-worksheet.md): a table to write down what was and was not exercised.

## I run or support an HPC cluster

You know Slurm and want to see what behaves like your cluster and what is simulated.

1. [1. Your first cluster](../tutorials/01-first-cluster.md): start a small cluster, look at it, stop it.
2. [For HPC engineers](hpc-engineers.md): your cluster mapped onto workbench, the native commands, what is not there.
3. [4. A shell and a job](../tutorials/04-shell-and-job.md): log in as a user and submit with `sbatch`.
4. [Slurm resilience](slurm-resilience.md): break `slurmd` or `slurmctld` under a running job.
5. [17. QOS and preemption](../tutorials/17-qos-and-preemption.md): real QOS limits and a requeue.

## I use the config lab

You import configuration exported from a production cluster, check it, and compare a changed copy with the original. Nothing connects to production.

1. [1. Your first cluster](../tutorials/01-first-cluster.md): start a small cluster, look at it, stop it.
2. [12. Compare a production config](../tutorials/12-compare-production-config.md): import, check and compare, step by step.
3. [Config lab](config-lab.md): what you can export, what is stored, what is removed.
4. [Choose the workbench to build](choose-workbench.md): size the cluster and see the memory cost first.
5. [Memory](memory.md): what each part costs and why the governor may hold some back.

## I am an AI agent

You drive workbench with commands or typed tools, not with the web page.

1. [AGENTS.md](../../AGENTS.md): the short entry file (under 2,000 tokens): endpoints, verbs, rules.
2. [Agent recipes](../agents/README.md): the contract, the schemas and one recipe per task.
3. [Error codes](../agents/ERROR-CODES.md): what each failure means and what to run next.
4. [13. Drive it from a script or an agent](../tutorials/13-script-or-agent.md): the same verbs from a script or an MCP client.
5. [Recipe: connect-your-app](../agents/recipes/connect-your-app.md): point an app at the cluster.

## Not in a row?

Everything else is in the [user manual](../manual/README.md) (in order), the [tutorials](../tutorials/README.md) (one result each) and [Which command do I use?](../manual/11-which-command.md).
