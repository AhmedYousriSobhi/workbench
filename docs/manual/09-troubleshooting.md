<p align="center"><img src="../assets/art/09-troubleshooting-hero.svg" alt="Two commands, status and diag, leading to one masked tar file to attach to a bug report" width="720"></p>

# 9. Troubleshooting

**In 30 seconds:** run `benchctl status` to see the governor, run `benchctl diag` to bundle everything into one masked file, and attach that file to any bug report.

## Do it

Run these two while the problem is happening: `diag` records the memory pressure of that moment.

```bash
./scripts/benchctl status          # governor level and security findings
./scripts/benchctl diag            # one masked tar.gz: host, Docker, libvirt and governor state
```

**Attach the `diag` file to any bug report.** Secrets in it are masked.

## Find your symptom

| Symptom | Likely cause | Fix |
|---|---|---|
| `check-machine.sh` says `NOT READY` | a missing prerequisite | follow the `fix:` line printed under it |
| `python: command not found` | Ubuntu has `python3` only | use `python3`, `./scripts/benchctl`, or activate `.venv` |
| `./scripts/benchctl` says to create a venv | `.venv` does not exist yet | `python3 -m venv .venv && . .venv/bin/activate && pip install -e '.[dev]'` |
| `up` or `scale` refused | the governor is at L2 or above, or the profile does not fit | read the reason; free memory (close browsers, the IDE) and retry, or use a smaller profile |
| `up` names a smaller profile | not enough free memory for the one you asked for | run that profile, or free memory |
| First `start` takes minutes | images build: the node's packages download, then Slurm compiles from source | wait; later starts are fast. `start` prints the time of each step ([how long the first start takes](../guides/getting-started.md#how-long-the-first-start-takes)) |
| A shell on a node hangs | the container is paused by the governor | `benchctl status`; it thaws after 60 s calm |
| A node is gone | the governor stopped it, or you scaled down | `benchctl up --profile X` or `benchctl scale N` |
| Web page says the stack is down | the cluster is not running | `./scripts/benchctl start` |
| Web page says the governor is down | no governor socket | `./scripts/benchctl start` (no sudo) |
| Login link expired or already used | a link works once, for 60 s | `./scripts/benchctl open` |
| Port already in use | another service holds 8088, 8080, 8081, 8000, 9400, 3000 or 9090 | stop it; set `BENCHCTL_UI_PORT` for the web page |
| Slurm steps skipped in a web scenario | the page has no Docker access by design | run `./scripts/benchctl scenario run NAME` |
| `ssh cn001` fails from the host | nodes are reachable only through the login node | `ssh` to the login node, then `ssh cn001`; or `docker exec -it workbench-cn001-1 bash` ([chapter 4](04-nodes-and-shells.md)) |
| `doctor` fails on privileged containers | a container was changed by hand | remove it and run `benchctl up` again |
| Everything is slow, then things stop | memory pressure; the governor is doing its job | `benchctl status`; free host memory |

## Developers: tests that look like failures

If every module in `tests/real` errors at once in the `stack.up` fixtures, the governor probably refused `up` because host
memory is low. That is not a code failure and not a pass; check `./scripts/benchctl status` and free memory, then rerun.
Also keep throwaway test containers **unlabelled** (`workbench.class`), or the installed root governor freezes or stops them.

## Still stuck

Run `./scripts/benchctl diag`, then open an issue at the project's GitHub repository with the file attached and the exact
command you ran.

## Under the hood

> [!HOOD]
> `diag` gathers the doctor checks, `/proc` memory, CPU and IO pressure, `free` and `swapon`, `docker ps` and `docker stats`, the libvirt list, the biggest processes by RSS, the governor's status and journal, the git revision and `sim.yaml`, then writes them into one tar.gz.
> Before anything is written, each file passes through a masker that replaces GitHub token shapes, anything after `token`, `password` or `secret`, and credentials inside `https://` URLs with `***`.

Source: `benchctl/diag.py` (`collect`, `mask`, `write_bundle`)

## Tips

> [!TIP]
> Not sure whether it is workbench or your client? `benchctl status` first: a governor at L2 or above refuses `up` and may pause containers, which looks like a client problem and is not.

## If it goes wrong

See the symptom table above; if nothing fits, the "Still stuck" section at the end says what to send.

## Learn more

- [Verbs guide](../guides/benchctl-verbs.md)
- [The governor](07-governor.md)
- [Which command do I use?](11-which-command.md)
