"""The machine inventory: one generated `inventory.json` that every node-shaped mock reads (issue 462, SPEC section 3).

Slurm, the BMC farm, the BCM mock and the GPU exporter used to parse `sim.yaml` each on their own, and the shapes drifted (a GPU node had 8
CPUs in Slurm and 64 in Redfish). The shape of every machine is decided here, once; the mocks read the file and decide nothing.
`inventory.py` is the other thing: the rows of `benchctl get nodes`.
"""
import json
from pathlib import Path

from . import addressing, mig, nodes, storage

FILE = "inventory.json"
VERSION = 1

# Which thermal and power resources a node's BMC serves (issue 997, ADR 0012 addendum): legacy Chassis/1/Thermal and Power
# (what workbench always served), modern ThermalSubsystem and EnvironmentMetrics, or both. `bmc.dialect` in sim.yaml is one
# of these for every node, or a mapping by node kind (a kind left out is legacy), so one cluster can mix vendors.
DIALECTS = ("legacy", "modern", "both")
DIALECT_KINDS = ("compute", "gpu", "k8s-cpu", "k8s-gpu", "real-gpu")


class BmcDialectError(ValueError):
    pass


def dialect_of(sim: dict, kind: str) -> str:
    """The BMC dialect of a node of this kind: `bmc.dialect` (a name, or a mapping by kind), legacy when unset."""
    cfg = (sim.get("bmc") or {}).get("dialect", "legacy")
    return str(cfg.get(kind, "legacy")) if isinstance(cfg, dict) else str(cfg)


def dialect_problems(sim: dict) -> list[str]:
    """One message per wrong value of `bmc.dialect`, before anything is written."""
    cfg = (sim.get("bmc") or {}).get("dialect", "legacy")
    names = ", ".join(DIALECTS)
    if isinstance(cfg, dict):
        out = [f"bmc.dialect: {k!r} is not a node kind; use {', '.join(DIALECT_KINDS)}" for k in cfg if k not in DIALECT_KINDS]
        return out + [f"bmc.dialect.{k} must be one of {names}, not {v!r}" for k, v in cfg.items()
                      if k in DIALECT_KINDS and v not in DIALECTS]
    return [] if cfg in DIALECTS else [f"bmc.dialect must be one of {names} (or a mapping by node kind), not {cfg!r}"]


def gpu_uuid(node: str, index: int) -> str:
    return f"GPU-{node}-{index:02d}"


def serial(node: str) -> str:
    return f"SIM-{node.upper()}"


def gpu_shape(sim: dict) -> dict:
    """CPUs and memory of a Slurm GPU node: `gpu.cpus` and `gpu.memory_mb`, else 8 CPUs and 2048 MB per GPU."""
    g = sim.get("gpu", {})
    n = int(g.get("gpus_per_node", 0))
    return {"cpus": int(g.get("cpus", 8 * n)), "memory_mb": int(g.get("memory_mb", 2048 * n))}


def real_gpu_shape(sim: dict) -> dict:
    """CPUs and memory of the real card's node: `real_gpu.cpus` and `real_gpu.memory_mb` when set, else the compute shape (the node is a
    plain `node-base` container, as the compute nodes are), never the per-GPU derivation of the simulated GPU nodes (issue 431)."""
    r, base = sim.get("real_gpu") or {}, compute_shape(sim)
    return {"cpus": int(r.get("cpus", base["cpus"])), "memory_mb": int(r.get("memory_mb", base["memory_mb"]))}


def compute_shape(sim: dict) -> dict:
    c = sim.get("compute", {})
    return {"cpus": int(c.get("cpus", 8)), "memory_mb": int(c.get("memory_mb", 4096))}


def _machine(name: str, kind: str, sim: dict, groups: dict[str, dict]) -> dict:
    if kind == "compute":
        shape, gpus, gpu_type = compute_shape(sim), 0, ""
    elif kind == "gpu":
        shape, gpus, gpu_type = gpu_shape(sim), int(sim["gpu"]["gpus_per_node"]), str(sim["gpu"].get("type", "")).lower()
    elif kind == "real-gpu":  # one real card: its own shape and the type slug; the model name and the address follow below
        shape, gpus, gpu_type = real_gpu_shape(sim), 1, str(sim["real_gpu"].get("type", ""))
    else:  # a Kubernetes node: its group in sim.yaml kubernetes.nodes
        g = groups[name]
        shape = {"cpus": int(g.get("cpus", 8)), "memory_mb": int(g.get("memory_gb", 32)) * 1024}
        gpus, gpu_type = int(g.get("gpus", 0)), str(g.get("gpu_type", "")).lower() if g.get("gpus") else ""
    out = {"name": name, "kind": kind, **shape, "gpus": gpus, "gpu_type": gpu_type, "serial": serial(name),
           "gpu_uuids": [gpu_uuid(name, i) for i in range(gpus)], "bmc_dialect": dialect_of(sim, kind)}
    if kind == "real-gpu":  # BCM category gpu at the node's own address; the BMC shows the model (issue 431)
        out |= {"category": "gpu", "gpu_model": str(sim["real_gpu"].get("model", "")), "ip": addressing.REAL_GPU_IP}
    if kind == "gpu" and (typed := mig.shape(sim, name)):  # MIG-style typed GRES: the inventory carries the shape Slurm advertises (issue 546)
        out["gpu_mig"] = typed
    return out


def build(sim: dict, compute_override: int | None = None) -> dict:
    """Every machine with hardware, in the order the BMC farm numbers them: Slurm compute, Slurm GPU, then Kubernetes nodes when that part is on.
    The real card's node (real_gpu) comes last, as kind real-gpu with its model, category gpu and address (issue 431)."""
    groups: dict[str, dict] = {}
    if nodes.k8s_enabled(sim):
        from . import k8s

        groups = dict(k8s.node_list(sim))
    return {"version": VERSION,
            "gpu_type": str(sim.get("gpu", {}).get("type", "")).lower(),
            "users": [str(u["name"]) for u in sim.get("users") or []],  # the simulated users: each has a quota on every mount (issue 461)
            "storage": storage.inventory_block(sim),  # the declared mounts (issue 461): the exporter and the df/lfs shims read them here
            "bcm_manages_kubernetes": bool((sim.get("bcm") or {}).get("manage_kubernetes", True)),  # false: Kubernetes nodes are not BCM devices (issue 413)
            "nodes": [_machine(n, k, sim, groups) for n, k in nodes.hardware_nodes(sim, compute_override)]}


def write(sim: dict, path: Path, compute_override: int | None = None) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(build(sim, compute_override), indent=1) + "\n")
    return path
