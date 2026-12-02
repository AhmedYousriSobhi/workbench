"""Fake DCGM-style exporter: one process serving metrics for every simulated node.

GET  /metrics      Prometheus text format; /metrics?node=NAME is one node (a dead one answers 503), as Prometheus scrapes it (issue 458)
GET  /sim/summary  {node: {"gpu_util": [per GPU], "xid", "ib_down", "nic_flap"}} for every node that is up, in one small answer (the page, issue 450)
GET  /sim/gpus?node=N  one node's GPUs as nvidia-smi reports them (images/node-base/nvidia-smi, issue 1002); 404 unknown node, 503 powered off
POST /sim/inject   {"node": "gpu001", "xid": 79} | {"node": ..., "temp": 92} | {"node": ..., "clear": true}
"""
import json
import os
import random
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import yaml

MOUNT = "/mnt/lustre"
# Framebuffer size per sim.yaml GPU type (MiB); DCGM reports used and free, clients add them for the total.
FB_TOTAL_MIB = {"h200": 143771, "h100": 81559, "a100": 81920, "l40s": 46068}
FB_DEFAULT_MIB = 81920
MODEL_NAME = {"h200": "NVIDIA H200", "h100": "NVIDIA H100 80GB HBM3", "a100": "NVIDIA A100-SXM4-80GB",
              "l40s": "NVIDIA L40S"}
FS_SIZE = 500 * 1024**4
ALLOC_URL = os.environ.get("ALLOC_URL", "http://slurmctld:9401/alloc")  # which GPUs running Slurm jobs hold
DCGM_OVERRIDES = os.environ.get("DCGM_OVERRIDES", "")  # the directory of the real exporters' override files, one `<node>.yaml` each (issues 426, 435); empty = the part is off
ALLOC_STALE_S = 30  # keep the last answer this long when the feed is unreachable, then show every GPU idle


def load_nodes(inventory: Path) -> dict[str, int]:
    """Return {node_name: gpu_count} from the generated inventory.json (benchctl/hwinventory.py); compute nodes have 0 GPUs and the
    Kubernetes nodes are there when that part is on. The real card's node is not: its own exporter serves it (issue 431)."""
    return {n["name"]: n["gpus"] for n in json.loads(Path(inventory).read_text())["nodes"] if n["kind"] != "real-gpu"}


def load_gpu_type(inventory: Path) -> str:
    return str(json.loads(Path(inventory).read_text()).get("gpu_type", "")).lower()


TIB = 1024**4
# an inventory from before issue 461 has no storage block: one mount, as the exporter always showed (deterministic now)
LEGACY_MOUNTS = [{"path": MOUNT, "fstype": "lustre", "source": "mgs01@tcp:/lustre", "size_tb": 500, "used_pct": 40, "inodes": 4_000_000_000,
                  "inodes_used_pct": 25, "quota": {"gb": 20000, "files": 50_000_000}}]


def load_storage(inventory: Path) -> list[dict]:
    """The declared mounts from `inventory.json` (benchctl/storage.py), or the legacy single mount for an older file."""
    return json.loads(Path(inventory).read_text()).get("storage", {}).get("mounts") or LEGACY_MOUNTS


def load_users(inventory: Path) -> list[str]:
    return list(json.loads(Path(inventory).read_text()).get("users") or [])


class State:
    def __init__(self, nodes: dict[str, int], rng: random.Random | None = None, gpu_type: str = "", mounts: list[dict] | None = None,
                 users: list[str] | None = None):
        self.nodes = nodes
        self.mounts = {m["path"]: m for m in (mounts or LEGACY_MOUNTS)}
        self.users = users or []
        self.fill: dict[str, dict[str, float]] = {}      # mount -> {"used_pct": .., "inodes_used_pct": ..}: a scenario's override of what is declared
        self.stale: dict[str, set[str]] = {}             # node -> mounts that node cannot reach (a stale NFS handle, a lost Lustre client)
        self.user_used: dict[tuple[str, str], float] = {}  # (mount, user) -> GB the user holds, when a scenario set it
        self.fb_total = FB_TOTAL_MIB.get(gpu_type, FB_DEFAULT_MIB)
        self.model = MODEL_NAME.get(gpu_type, gpu_type.upper() or "NVIDIA GPU")
        self.rng = rng or random.Random()
        self.xid: dict[str, int] = {}
        self.temp_override: dict[str, float] = {}
        self.xid_count: dict[str, int] = {}
        self.down: set[str] = set()  # powered-off nodes publish nothing, as a real exporter on a dead host
        self.alloc: dict[str, set[int]] = {}  # node -> GPU indexes held by running jobs
        self.ib_down: dict[str, int] = {}     # node -> how many InfiniBand ports are down (the first N)
        self.flapping: set[str] = set()       # nodes whose NIC link keeps changing: the carrier counter rises on every scrape
        self.carrier: dict[str, int] = {}

    def set_alloc(self, nodes: dict[str, list[int]]) -> None:
        self.alloc = {n: set(g) for n, g in nodes.items()}

    def ib_ports(self, node: str) -> int:
        """One HCA per GPU on a GPU node, one port on a compute node."""
        return max(1, self.nodes[node])

    def mount_numbers(self, path: str) -> dict:
        """Bytes and inodes of one mount as declared, with a scenario's fill level applied."""
        m, f = self.mounts[path], self.fill.get(path, {})
        size = int(float(m["size_tb"]) * TIB)
        used = int(size * float(f.get("used_pct", m["used_pct"])) / 100)
        files = int(m["inodes"])
        files_used = int(files * float(f.get("inodes_used_pct", m["inodes_used_pct"])) / 100)
        return {"size": size, "used": used, "free": size - used, "files": files, "files_used": files_used, "files_free": files - files_used}

    def user_quota(self, path: str, user: str) -> dict:
        """One user's usage and limits on a mount: a few percent of the quota unless a scenario set the usage."""
        q = self.mounts[path]["quota"]
        gb = self.user_used.get((path, user), round(q["gb"] * 0.07, 1))
        return {"user": user, "used_gb": gb, "quota_gb": q["gb"], "files_used": int(q["files"] * 0.03), "quota_files": q["files"], "exceeded": gb >= q["gb"]}

    def storage_view(self, node: str) -> dict:
        """What `df` and `lfs` on `node` print: the mounts with their numbers, which of them this node cannot reach, and each user's quota."""
        return {"node": node, "mounts": [{**self.mounts[p], **self.mount_numbers(p), "stale": p in self.stale.get(node, ()),
                                          "quotas": {u: self.user_quota(p, u) for u in self.users}} for p in self.mounts]}

    def inject_storage(self, node: str, req: dict) -> None:
        path = req["mount"]
        if path not in self.mounts:
            raise ValueError(f"no mount {path}; mounts: {', '.join(self.mounts)}")
        if req.get("reset"):
            self.fill.pop(path, None)
            self.stale.get(node, set()).discard(path)
            for k in [k for k in self.user_used if k[0] == path]:
                del self.user_used[k]
            return
        for key in ("used_pct", "inodes_used_pct"):
            if key in req:
                v = float(req[key])
                if not 0 <= v <= 100:
                    raise ValueError(f"{key} must be 0 to 100")
                self.fill.setdefault(path, {})[key] = v
        if "stale" in req:
            (self.stale.setdefault(node, set()).add if req["stale"] else self.stale.setdefault(node, set()).discard)(path)
        if "user" in req:
            self.user_used[(path, str(req["user"]))] = float(req["used_gb"])

    def inject(self, req: dict) -> None:
        node = req["node"]
        if node not in self.nodes:
            raise KeyError(node)
        if "storage" in req:
            self.inject_storage(node, req["storage"])
        if "down" in req:
            (self.down.add if req["down"] else self.down.discard)(node)
        if req.get("clear"):
            for gone in (self.xid, self.temp_override, self.ib_down):
                gone.pop(node, None)
            self.flapping.discard(node)
            self.stale.pop(node, None)
            return
        if "ib_down" in req:
            n = int(req["ib_down"])
            if not 0 <= n <= self.ib_ports(node):
                raise ValueError(f"ib_down must be 0 to {self.ib_ports(node)}")
            if n:
                self.ib_down[node] = n
            else:
                self.ib_down.pop(node, None)
        if "nic_flap" in req:
            (self.flapping.add if req["nic_flap"] else self.flapping.discard)(node)
        if "xid" in req:
            self.xid[node] = int(req["xid"])
            self.xid_count[node] = self.xid_count.get(node, 0) + 1
        if "temp" in req:
            self.temp_override[node] = float(req["temp"])

    def dcgm_overrides(self, node: str | None = None) -> dict:
        """What a real DCGM exporter should show for `node` (default: the first GPU node), in the mock NVML's override format (ADR 0025): a GPU
        a job holds works hard, the others idle; an injected XID trips GPU 0, as a real one hits a single GPU; a pinned temperature applies to all."""
        node = node or next((n for n, g in self.nodes.items() if g), None)
        if node is None or not self.nodes.get(node):
            return {}
        total = self.fb_total * 1024 * 1024
        devices: dict[int, dict] = {}
        for g in range(self.nodes[node]):
            busy = g in self.alloc.get(node, ())
            used = int(total * (0.8 if busy else 0.005))
            dev: dict = {"utilization": {"gpu": 95 if busy else 0, "memory": 60 if busy else 0},
                         "memory": {"total_bytes": total, "used_bytes": used, "free_bytes": total - used},
                         "power": {"current_draw_mw": 520000 if busy else 80000},
                         "dynamic_metrics": {"power": {"base_mw": 520000 if busy else 80000, "variance_mw": 0}}}
            if node in self.temp_override:
                c = int(self.temp_override[node])
                dev["thermal"] = {"temperature_gpu_c": c}
                dev["dynamic_metrics"]["temperature"] = {"base_c": c, "ramp_c": 0, "variance_c": 0}
            if g == 0 and node in self.xid:
                dev["failure"] = {"mode": "ecc_uncorrectable", "xid": {"code": self.xid[node]}}
            devices[g] = dev
        return {"devices": devices}

    def summary(self) -> dict[str, dict]:
        """What the page's node cards read from a scrape, without the scrape: per node the GPU utilisation, XID, InfiniBand ports down and NIC flap."""
        r = self.rng
        return {n: {"gpu_util": [r.randint(70, 100) if g in self.alloc.get(n, ()) else r.randint(0, 3) for g in range(gpus)],
                    "xid": self.xid.get(n, 0), "ib_down": min(self.ib_down.get(n, 0), self.ib_ports(n)),
                    "nic_flap": n in self.flapping}
                for n, gpus in self.nodes.items() if n not in self.down}

    def gpu_view(self, node: str) -> dict:
        """One node's GPUs for the node's nvidia-smi (issue 1002): the same ranges as the DCGM series below, so a GPU a job
        holds is busy and the others idle; a pinned temperature applies to every GPU."""
        r, busy = self.rng, self.alloc.get(node, set())
        gpus = []
        for g in range(self.nodes[node]):
            on = g in busy
            used = r.randint(int(self.fb_total * 0.6), int(self.fb_total * 0.95)) if on else r.randint(300, 700)
            gpus.append({"index": g, "uuid": f"GPU-{node}-{g:02d}", "util": r.randint(70, 100) if on else r.randint(0, 3),
                         "memory_util": r.randint(30, 70) if on else 0, "memory_used": used,
                         "temp": round(self.temp_override.get(node, r.uniform(60, 80) if on else r.uniform(35, 45)), 1),
                         "power": round(r.uniform(400, 650) if on else r.uniform(70, 95), 2), "xid": self.xid.get(node, 0) if g == 0 else 0})
        return {"node": node, "model": self.model, "memory_total": self.fb_total, "gpus": gpus}

    def render(self, only: str | None = None) -> str:
        """The metrics of every node that is up, or of `only` (what Prometheus scrapes per node, issue 458)."""
        r = self.rng
        out: list[str] = []
        nodes = {n: g for n, g in self.nodes.items() if n not in self.down and only in (None, n)}

        def head(name: str, help_: str, typ: str = "gauge") -> None:
            out.append(f"# HELP {name} {help_}")
            out.append(f"# TYPE {name} {typ}")

        def busy(n: str, g: int) -> bool:
            return g in self.alloc.get(n, ())

        # A GPU a job holds works hard; every other GPU idles, so usage follows the scheduler.
        used = {(n, g): r.randint(int(self.fb_total * 0.6), int(self.fb_total * 0.95)) if busy(n, g) else r.randint(300, 700)
                for n, gpus in nodes.items() for g in range(gpus)}

        def per_gpu(name: str, help_: str, value) -> None:
            """`node` is this sim's own label; the rest are the labels the real DCGM exporter puts on every series
            (clients filter on Hostname and read modelName)."""
            head(name, help_)
            for n, gpus in nodes.items():
                for g in range(gpus):
                    labels = (f'node="{n}",gpu="{g}",Hostname="{n}",device="nvidia{g}",'
                              f'UUID="GPU-{n}-{g:02d}",modelName="{self.model}"')
                    out.append(f"{name}{{{labels}}} {value(n, g)}")

        def per_node(name: str, help_: str, value, labels: str = "", typ: str = "gauge") -> None:
            head(name, help_, typ)
            for n in nodes:
                out.append(f'{name}{{node="{n}"{labels}}} {value(n)}')

        per_gpu("DCGM_FI_DEV_GPU_UTIL", "GPU utilization (percent)", lambda n, g: r.randint(70, 100) if busy(n, g) else r.randint(0, 3))
        per_gpu("DCGM_FI_DEV_FB_USED", "Framebuffer used (MiB)", lambda n, g: used[n, g])
        per_gpu("DCGM_FI_DEV_FB_FREE", "Framebuffer free (MiB)", lambda n, g: self.fb_total - used[n, g])
        per_gpu(
            "DCGM_FI_DEV_GPU_TEMP",
            "GPU temperature (C)",
            lambda n, g: f"{self.temp_override.get(n, r.uniform(60, 80) if busy(n, g) else r.uniform(35, 45)):.1f}",
        )
        per_gpu("DCGM_FI_DEV_POWER_USAGE", "Power draw (W)", lambda n, g: f"{r.uniform(400, 650) if busy(n, g) else r.uniform(70, 95):.1f}")
        per_gpu("DCGM_FI_DEV_XID_ERRORS", "Last XID error code (0 = none)", lambda n, g: self.xid.get(n, 0))
        per_node(
            "sim_gpu_xid_events_total",
            "Injected XID events",
            lambda n: self.xid_count.get(n, 0),
            typ="counter",
        )
        per_node("hpc_jobs_running", "Synthetic running jobs", lambda n: r.randint(1, 6))
        per_node("hpc_jobs_pending", "Synthetic pending jobs", lambda n: r.randint(0, 3))
        head("node_infiniband_state_id", "InfiniBand port state (4 = active, 1 = down)")
        for n in nodes:
            for i in range(self.ib_ports(n)):
                state = 1 if i < self.ib_down.get(n, 0) else 4
                out.append(f'node_infiniband_state_id{{node="{n}",Hostname="{n}",device="mlx5_{i}",port="1"}} {state}')
        for n in self.flapping:
            if only in (None, n):  # one scrape of one node must not count the flaps of the others
                self.carrier[n] = self.carrier.get(n, 0) + 2
        per_node("node_network_carrier_changes_total", "Link state changes", lambda n: self.carrier.get(n, 0), ',device="eth0"', "counter")
        per_node("sim_nic_flapping", "1 while a NIC flap is injected", lambda n: int(n in self.flapping))
        for name, help_, key in (("node_filesystem_size_bytes", "Declared filesystem size", "size"), ("node_filesystem_free_bytes", "Declared filesystem free", "free"),
                                 ("node_filesystem_avail_bytes", "Declared filesystem available to users", "free"),
                                 ("node_filesystem_files", "Declared inodes", "files"), ("node_filesystem_files_free", "Declared free inodes", "files_free")):
            head(name, help_)
            for n in nodes:
                for path, m in self.mounts.items():
                    if path not in self.stale.get(n, ()):  # a mount a node cannot reach gives no size, as node_exporter does
                        out.append(f'{name}{{node="{n}",mountpoint="{path}",device="{m["source"]}",fstype="{m["fstype"]}"}} {self.mount_numbers(path)[key]}')
        head("node_filesystem_readonly", "Filesystem read-only (0 or 1)")
        head("node_filesystem_device_error", "1 when the mount could not be read (a stale handle)")
        for n in nodes:
            for path, m in self.mounts.items():
                lab = f'node="{n}",mountpoint="{path}",device="{m["source"]}",fstype="{m["fstype"]}"'
                out.append(f"node_filesystem_readonly{{{lab}}} 0")
                out.append(f"node_filesystem_device_error{{{lab}}} {int(path in self.stale.get(n, ()))}")
        return "\n".join(out) + "\n"


PROBE = "x-workbench-probe"  # the web UI sets this on its own polls so they are not drawn as client traffic


def counted(path: str, headers) -> bool:
    """A real client request: not a health check, not /sim control, not a UI probe."""
    return not (path.startswith(("/healthz", "/sim/")) or headers.get(PROBE))


dcgm_written: dict[str, str] = {}  # what write_dcgm last wrote, per node (shared with the inject handler)


def make_handler(state: State):
    stats, lock = {"requests": 0, "errors": 0}, threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def _send(self, code: int, body: str, ctype: str = "text/plain; version=0.0.4") -> None:
            if counted(self.path, self.headers):
                with lock:
                    stats["requests"] += 1
                    if code >= 400:  # an error answer (401, 404, 503 ...): the page draws it as a different dot (#314)
                        stats["errors"] += 1
            data = body.encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == "/sim/stats":
                self._send(200, json.dumps(stats), "application/json")
            elif self.path == "/sim/summary":
                self._send(200, json.dumps(state.summary()), "application/json")
            elif urlparse(self.path).path == "/sim/storage":  # what df and lfs print on a node (benchctl/storage.py, images/node-base/fakefs.py)
                node = (parse_qs(urlparse(self.path).query).get("node") or [""])[0]  # a login node is not a hardware node: it reaches every mount
                self._send(200, json.dumps(state.storage_view(node)), "application/json")
            elif urlparse(self.path).path == "/sim/gpus":  # what nvidia-smi prints on a node (images/node-base/nvidia-smi, issue 1002)
                node = (parse_qs(urlparse(self.path).query).get("node") or [""])[0]
                if node not in state.nodes:
                    self._send(404, json.dumps({"error": f"no node {node}"}), "application/json")
                elif node in state.down:  # a powered-off node: its nvidia-smi finds no driver
                    self._send(503, json.dumps({"error": f"{node} is down"}), "application/json")
                else:
                    self._send(200, json.dumps(state.gpu_view(node)), "application/json")
            elif urlparse(self.path).path == "/metrics":
                node = (parse_qs(urlparse(self.path).query).get("node") or [None])[0]
                if node is None:
                    self._send(200, state.render())
                elif node not in state.nodes:
                    self._send(404, f"no node {node}\n")
                elif node in state.down:  # a dead host does not answer: Prometheus sees up == 0 for that node alone
                    self._send(503, f"{node} is down\n")
                else:
                    self._send(200, state.render(only=node))
            else:
                self._send(404, "not found\n")

        def do_POST(self):
            if self.path != "/sim/inject":
                return self._send(404, "not found\n")
            try:
                length = int(self.headers.get("Content-Length", 0))
                state.inject(json.loads(self.rfile.read(length)))
                if DCGM_OVERRIDES:  # the files are current before the caller restarts an exporter (a clear then shows nothing stale, issue 435)
                    write_dcgm_once(state, DCGM_OVERRIDES, dcgm_written)
            except (KeyError, ValueError, TypeError) as e:
                return self._send(400, f"bad request: {e}\n")
            self._send(200, '{"ok": true}\n', "application/json")

        def log_message(self, *args):
            pass

    return Handler


def fetch_alloc(url: str = ALLOC_URL, timeout: float = 2) -> dict[str, list[int]]:
    with urllib.request.urlopen(url, timeout=timeout) as resp:
        return json.load(resp)["nodes"]


def follow_slurm(state: State, fetch=fetch_alloc, interval: float = 3, stop: threading.Event | None = None) -> None:
    """Refresh the allocation until stopped; an unreachable feed keeps the last answer for ALLOC_STALE_S, then idles."""
    stop = stop or threading.Event()
    last_ok = time.monotonic()
    while not stop.is_set():
        try:
            state.set_alloc(fetch())
            last_ok = time.monotonic()
        except (OSError, ValueError, KeyError):
            if time.monotonic() - last_ok > ALLOC_STALE_S:
                state.set_alloc({})
        stop.wait(interval)


def write_dcgm_once(state: State, directory: str, last: dict[str, str]) -> None:
    """Write each GPU node's override file when its content changed (atomic rename); `last` remembers what was written."""
    for node, gpus in state.nodes.items():
        if not gpus:
            continue
        doc = yaml.safe_dump(state.dcgm_overrides(node))
        if last.get(node) == doc:
            continue
        try:
            path = Path(directory) / f"{node}.yaml"
            tmp = path.with_name(path.name + ".tmp")
            tmp.write_text(doc)
            tmp.replace(path)
            last[node] = doc
        except OSError:
            pass  # the directory is not there yet; try again


def write_dcgm(state: State, path: str = DCGM_OVERRIDES, interval: float = 2, stop: threading.Event | None = None) -> None:
    """Keep the real exporters' override files current."""
    stop = stop or threading.Event()
    last = dcgm_written if path == DCGM_OVERRIDES else {}  # shared with the inject handler, which writes first
    while not stop.is_set():
        write_dcgm_once(state, path, last)
        stop.wait(interval)


def main() -> None:
    inventory = Path(sys.argv[1] if len(sys.argv) > 1 else "/inventory.json")
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 9400
    state = State(load_nodes(inventory), gpu_type=load_gpu_type(inventory), mounts=load_storage(inventory), users=load_users(inventory))
    threading.Thread(target=follow_slurm, args=(state,), daemon=True).start()
    if DCGM_OVERRIDES:
        threading.Thread(target=write_dcgm, args=(state,), daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0", port), make_handler(state)).serve_forever()


if __name__ == "__main__":
    main()
