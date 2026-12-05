"""Generate slurm.conf and gres.conf from sim.yaml so node names agree everywhere (SPEC section 3)."""
import os
import secrets
from pathlib import Path

from . import hwinventory, mig, qos, topology
from .nodes import node_names

CTLD = "slurmctld"
TEST_TIMERS_ENV = "WORKBENCH_TEST_TIMERS"
DEFAULT_TIMERS = {"SlurmdTimeout": 15, "HealthCheckInterval": 30}  # a frozen node is down* in about 30 s; NHC drains within 30 s
TEST_TIMERS = {"SlurmdTimeout": 10, "HealthCheckInterval": 15}  # opt-in, for live tests only (issue 236)


def test_timers_on() -> bool:
    return os.environ.get(TEST_TIMERS_ENV) == "1"


def timers() -> dict[str, int]:
    """The Slurm timers the generated slurm.conf uses. Shorter ones only when WORKBENCH_TEST_TIMERS=1; never for client testing."""
    return dict(TEST_TIMERS if test_timers_on() else DEFAULT_TIMERS)


def slurm_conf(sim: dict, compute_override: int | None = None, accounting: bool = False) -> str:
    c, g = sim["compute"], sim.get("gpu", {})
    names = node_names(sim, compute_override)
    compute = [n for n, k in names if k == "compute"]
    gpu = [n for n, k in names if k == "gpu"]
    real = [n for n, k in names if k == "real-gpu"]
    t = timers()
    lines = [
        "# GENERATED from sim.yaml by `benchctl compose`; do not edit." + (" TEST TIMERS ON (WORKBENCH_TEST_TIMERS=1)." if test_timers_on() else ""),
        "ClusterName=workbench",
        f"SlurmctldHost={CTLD}",
        "AuthType=auth/munge",
        "SlurmUser=slurm",
        "StateSaveLocation=/var/spool/slurmctld",
        "SlurmdSpoolDir=/var/spool/slurmd",
        "SlurmctldPidFile=/run/slurmctld.pid",
        "SlurmdPidFile=/run/slurmd.pid",
        # Jobs are synthetic and containers get no cgroup write access (26.05 accepts CgroupPlugin=disabled).
        "ProctrackType=proctrack/linuxproc",
        "TaskPlugin=task/none",
        # Usage per job from /proc (sstat, sacct TRES usage; no privilege needed, issue 459); sampled every 10 s so a short job shows some.
        "JobAcctGatherType=jobacct_gather/linux",
        "JobAcctGatherFrequency=task=10",
        # Slurm's own Prometheus endpoint on the controller's port (/metrics/jobs, nodes, partitions, scheduler; ADR 0074).
        "MetricsType=metrics/openmetrics",
        "MailProg=/bin/true",
        "SlurmdParameters=config_overrides",
        "SelectType=select/cons_tres",
        "SelectTypeParameters=CR_Core_Memory",
        "ReturnToService=1",  # 2 would return a node set DOWN by an admin (Power off) as soon as slurmd answers a ping
        "SlurmctldTimeout=60",
        f"SlurmdTimeout={t['SlurmdTimeout']}",  # a node that stops answering is DOWN* (Not responding) after about twice this
        "MessageTimeout=5",  # the default 10 made each ping to a frozen node block an agent for 21 s: DOWN took ~85 s (#154)
        "GresTypes=gpu",
        # Node health check (images/node-base/nhc): drains a node whose GPU count, XID state, IB ports or NIC are wrong.
        "HealthCheckProgram=/usr/local/sbin/nhc", f"HealthCheckInterval={t['HealthCheckInterval']}", "HealthCheckNodeState=ANY",
        # The same checks before a job starts (a failure drains the node and requeues the job) and after it ends.
        "Prolog=/usr/local/sbin/nhc-prolog", "Epilog=/usr/local/sbin/nhc-epilog",
        # Power saving and reboot through the BMC farm (issue 545): `scontrol power down|up` runs these (images/slurm-ctl/power.sh), `scontrol reboot`
        # runs RebootProgram on the node (images/node-base/reboot.sh). SuspendTime stays at its default (off), so nothing idles off by itself.
        "SuspendProgram=/usr/local/sbin/power-off", "ResumeProgram=/usr/local/sbin/power-on", "SuspendTimeout=30", "ResumeTimeout=60",
        "RebootProgram=/usr/local/sbin/reboot.sh",
        # slurmrestd authenticates callers with JWT; the key is baked into the lab image (ADR 0002).
        "AuthAltTypes=auth/jwt",
        "AuthAltParameters=jwt_key=/var/spool/slurmctld/jwt_hs256.key",
    ]
    if plugin := topology.plugin_line(sim):  # issue 543: the switches are in topology.conf beside this file
        lines.append(plugin)
    if accounting:
        # gres/gpu as a TRES on every accounting cluster (issue 1015): sacct AllocTRES and sreport then count GPU hours, and slurmdbd accepts a GPU limit.
        lines += ["AccountingStorageType=accounting_storage/slurmdbd", "AccountingStorageHost=slurmdbd", "AccountingStorageTRES=gres/gpu", *qos.slurm_lines(sim)]  # issue 544
    if compute:
        lines.append(f"NodeName={_range(compute)} CPUs={c['cpus']} RealMemory={c['memory_mb']} State=UNKNOWN")
    if gpu:
        shape = hwinventory.gpu_shape(sim)  # one shape for a GPU node in Slurm, Redfish and BCM (issue 462)
        sliced = [n for n in gpu if mig.is_mig(sim, n)]  # MIG-style typed GRES (issue 546): its own NodeName line, the rest unchanged
        for members, gres in ((sliced, f"gpu:{mig.gres_type(sim)}:{mig.units(sim)}"), ([n for n in gpu if n not in sliced], f"gpu:{g['type']}:{g['gpus_per_node']}")):
            if members:
                lines.append(f"NodeName={_range(members)} CPUs={shape['cpus']} RealMemory={shape['memory_mb']} Gres={gres} State=UNKNOWN")
    if real:  # the card's own node and partition: one real GPU, a device file the driver provides (issue 428)
        shape = hwinventory.real_gpu_shape(sim)  # the same shape in Slurm, Redfish and BCM (issue 431)
        lines.append(f"NodeName={real[0]} CPUs={shape['cpus']} RealMemory={shape['memory_mb']} Gres=gpu:{sim['real_gpu']['type']}:1 State=UNKNOWN")
    for p in sim.get("partitions", []):
        members = compute if p["nodes"] == "compute" else gpu
        if members:
            default = " Default=YES" if p is sim["partitions"][0] else ""
            lines.append(f"PartitionName={p['name']} Nodes={_range(members)}{default} State=UP")
    if real:
        lines.append(f"PartitionName=real-gpu Nodes={real[0]} State=UP")
    return "\n".join(lines) + "\n"


def gres_conf(sim: dict) -> str:
    """Count-only fake GPUs need no /dev files; only the GPU nodes get a line."""
    g = sim.get("gpu", {})
    head = "# GENERATED; fake GPUs backed by stand-in device files\n"
    out = head
    gpu = [n for n, k in node_names(sim) if k == "gpu"]
    if g.get("nodes") and gpu:
        sliced = [n for n in gpu if mig.is_mig(sim, n)]
        for members, kind, count in ((sliced, mig.gres_type(sim), mig.units(sim)), ([n for n in gpu if n not in sliced], g["type"], g["gpus_per_node"])):
            if members:
                last = count - 1
                files = f"/dev/workbench-gpu[0-{last}]" if last else "/dev/workbench-gpu0"
                out += f"NodeName={_range(members)} Name=gpu Type={kind} File={files}\n"
    real = [n for n, k in node_names(sim) if k == "real-gpu"]
    if real:  # the real card: the driver's own device file, passed into the node as a CDI device
        out += f"NodeName={real[0]} Name=gpu Type={sim['real_gpu']['type']} File=/dev/nvidia0\n"
    return out


def _range(names: list[str]) -> str:
    """cn001..cn016 -> 'cn[001-016]' (comma-joined when not one run)."""
    if len(names) == 1:
        return names[0]
    prefix = names[0].rstrip("0123456789")
    nums = [n[len(prefix):] for n in names]
    return f"{prefix}[{nums[0]}-{nums[-1]}]"


# The config lab's validation (issue 552) loads sacctmgr data into a scratch database `lab_validate_<id>` of this MariaDB. The `slurm` user
# gets exactly what slurmdbd needs to build and use its tables there, on databases of that name only: no GRANT OPTION, nothing global.
# In a database-name pattern `_` and `%` are wildcards, so the underscores are escaped: the pattern must not match `slurm_acct_db`.
# Applied twice: the init file (a fresh database) and at every `benchctl up` (stack.grant_lab_databases), because the init directory
# only runs when the database is first created.
LAB_DB_PATTERN = "lab\\_validate\\_%"
LAB_PRIVS = ("CREATE, DROP, ALTER, INDEX, SELECT, INSERT, UPDATE, DELETE, LOCK TABLES, CREATE TEMPORARY TABLES, "
             "CREATE ROUTINE, ALTER ROUTINE, EXECUTE")  # slurmdbd creates the stored procedure get_lineage in its database (captured, issue 778)
LAB_GRANT_SQL = f"GRANT {LAB_PRIVS} ON `{LAB_DB_PATTERN}`.* TO 'slurm'@'%';\n"


def slurmdbd_conf(password: str) -> str:
    return "\n".join([
        "# GENERATED; contains a secret, never commit", "AuthType=auth/munge", "DbdHost=slurmdbd",
        "AuthAltTypes=auth/jwt", "AuthAltParameters=jwt_key=/var/spool/slurmctld/jwt_hs256.key",
        "SlurmUser=slurm", "LogFile=/dev/stderr", "PidFile=/run/slurmdbd.pid",
        "StorageType=accounting_storage/mysql", "StorageHost=mariadb", "StorageUser=slurm",
        f"StoragePass={password}", "StorageLoc=slurm_acct_db", ""])


def accounting_script(sim: dict) -> str:
    """Idempotent sacctmgr bootstrap: cluster, QOS, one account, users from sim.yaml."""
    users = sim.get("users", [])
    declared = bool(qos.declared(sim))
    names = sorted({u["qos"] for u in users if u["qos"] != "normal"} - {q["name"] for q in qos.declared(sim)})
    lines = ["#!/bin/sh", "# GENERATED from sim.yaml; safe to re-run",
             "until sacctmgr -i show cluster >/dev/null 2>&1; do sleep 2; done",
             "sacctmgr -i add cluster workbench || true", "sacctmgr -i add account sim || true"]
    lines += [f"sacctmgr -i add qos {q} || true" for q in names]
    lines += qos.sacctmgr_lines(sim)  # issue 544: the declared QOS with their limits, before the users that may use them
    for u in users:
        allowed = ",".join(qos.user_qos(sim, u)) if declared else u["qos"]
        lines.append(f"sacctmgr -i add user {u['name']} account=sim qos={allowed}" + (f" defaultqos={u['qos']}" if declared else "") + " || true")
        if declared:  # an existing user keeps the old list otherwise
            lines.append(f"sacctmgr -i modify user where name={u['name']} set qos={allowed} defaultqos={u['qos']}")
    return "\n".join(lines) + "\n"


def write(sim: dict, out_dir: Path, compute_override: int | None = None,
          accounting: bool = False) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    files = {"slurm.conf": slurm_conf(sim, compute_override, accounting), "gres.conf": gres_conf(sim),
             "cgroup.conf": "CgroupPlugin=disabled\n"}
    topo = topology.conf(sim, compute_override)
    if topo:
        files["topology.conf"] = topo
    else:
        (out_dir / "topology.conf").unlink(missing_ok=True)  # an earlier run's switches must not outlive the `topology:` key
    if accounting:
        files["accounting.sh"] = accounting_script(sim)
        files["lab-grant.sql"] = LAB_GRANT_SQL
    for name, text in files.items():
        (out_dir / name).write_text(text)
    from . import (
        lab_apply,  # an active config lab's settings go back on top of the regenerated file (issue 553)
    )

    lab_apply.reapply(out_dir)
    if accounting:
        _write_secrets(sim, out_dir.parent / "secrets", out_dir)
    return [out_dir / n for n in files]


def _write_secrets(sim: dict, sec: Path, slurm_dir: Path) -> None:
    """DB credentials live only in the gitignored generated tree; an existing password is kept so a
    running database keeps matching after a regeneration."""
    env = sec / "mariadb.env"
    sec.mkdir(parents=True, exist_ok=True)
    old = env.read_text().splitlines() if env.exists() else []
    pw = next((ln.split("=", 1)[1] for ln in old if ln.startswith("MARIADB_PASSWORD=")), None) or secrets.token_urlsafe(24)
    # the root password is kept for the same reason; `benchctl up` uses it (inside the container, never printed) to apply LAB_GRANT_SQL
    root = next((ln.split("=", 1)[1] for ln in old if ln.startswith("MARIADB_ROOT_PASSWORD=")), None) or secrets.token_urlsafe(24)
    env.write_text(f"MARIADB_ROOT_PASSWORD={root}\nMARIADB_USER=slurm\nMARIADB_PASSWORD={pw}\n"
                   "MARIADB_DATABASE=slurm_acct_db\n")
    etc = sec / "slurmdbd"
    etc.mkdir(exist_ok=True)
    for d in (sec, etc):
        d.chmod(0o700)
    (etc / "slurmdbd.conf").write_text(slurmdbd_conf(pw))
    (etc / "slurm.conf").write_text((slurm_dir / "slurm.conf").read_text())
    for f in (env, etc / "slurmdbd.conf"):
        f.chmod(0o600)
