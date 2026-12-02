"""nvidia-smi on a simulated GPU node (issue 1002): the exporter farm's /sim/gpus and the node's stand-in."""
import importlib.machinery
import importlib.util
import json
import random
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen

import pytest

ROOT = Path(__file__).resolve().parent.parent


def load(path, name):
    loader = importlib.machinery.SourceFileLoader(name, str(ROOT / path))  # the shim has no .py suffix
    spec = importlib.util.spec_from_loader(name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


exporter = load("components/gpu-exporter-farm/exporter.py", "exporter_smi")
smi = load("images/node-base/nvidia-smi", "nvidia_smi")
CLIENT_QUERY = ["--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu", "--format=csv,noheader,nounits"]


@pytest.fixture
def state():
    s = exporter.State({"gpu001": 4, "cn001": 0}, rng=random.Random(1), gpu_type="h100")
    s.set_alloc({"gpu001": [1, 2]})
    return s


def run(state, args, env=None, capsys=None, node="gpu001"):
    def fetch(_host):
        view = state.gpu_view(node) if node not in state.down else None
        if not view or not view["gpus"]:
            raise OSError("no driver")
        return view
    code = smi.main(args, env or {}, fetch)
    return code, capsys.readouterr().out.rstrip("\n") if capsys else ""


def test_gpu_view_follows_the_allocation_and_a_pinned_temperature(state):
    v = state.gpu_view("gpu001")
    assert v["model"] == "NVIDIA H100 80GB HBM3" and v["memory_total"] == 81559 and len(v["gpus"]) == 4
    busy = [g["util"] >= 70 for g in v["gpus"]]
    assert busy == [False, True, True, False] and v["gpus"][1]["memory_used"] > v["gpus"][0]["memory_used"]
    state.inject({"node": "gpu001", "temp": 91})
    assert {g["temp"] for g in state.gpu_view("gpu001")["gpus"]} == {91.0}


def test_the_clients_query_prints_one_csv_line_per_gpu_of_the_job(state, capsys):
    code, out = run(state, CLIENT_QUERY, {"SLURM_JOB_GPUS": "1,2"}, capsys)
    lines = [ln.split(", ") for ln in out.splitlines()]
    assert code == 0 and [ln[0] for ln in lines] == ["0", "1"]  # renumbered from 0, as a device cgroup leaves them
    assert all(ln[1] == "NVIDIA H100 80GB HBM3" and int(ln[2]) >= 70 and ln[4] == "81559" for ln in lines)
    assert all(len(ln) == 6 and ln[5].isdigit() for ln in lines)


def test_the_step_gpus_win_over_the_job_gpus(state, capsys):
    _, out = run(state, ["-L"], {"SLURM_JOB_GPUS": "0,1,2", "SLURM_STEP_GPUS": "2"}, capsys)
    assert out == "GPU 0: NVIDIA H100 80GB HBM3 (UUID: GPU-gpu001-02)"


def test_header_and_units_follow_nvidia_smi(state, capsys):
    _, out = run(state, ["--query-gpu=index,utilization.gpu,memory.used,temperature.gpu,power.draw", "--format=csv", "-i", "0"], None, capsys)
    head, row = out.splitlines()
    assert head == "index, utilization.gpu [%], memory.used [MiB], temperature.gpu, power.draw [W]"
    idx, util, mem, temp, power = row.split(", ")
    assert idx == "0" and util.endswith(" %") and mem.endswith(" MiB") and temp.isdigit() and power.endswith(" W")


def test_an_unknown_field_is_refused_with_one_message(state, capsys):
    code, out = run(state, ["--query-gpu=index,fan.speedy", "--format=csv"], None, capsys)
    assert code == 2 and out.startswith('Field "fan.speedy" is not a valid field to query.')


def test_query_needs_csv_format(state, capsys):
    code, out = run(state, ["--query-gpu=index"], None, capsys)
    assert code == 2 and "--format" in out


def test_a_cpu_node_or_a_powered_off_node_has_no_driver(state, capsys):
    assert run(state, ["-L"], None, capsys, node="cn001")[0] == 9
    state.inject({"node": "gpu001", "down": True})
    code, out = run(state, ["-L"], None, capsys)
    assert code == 9 and "couldn't communicate with the NVIDIA driver" in out


def test_no_gpu_of_the_job_on_this_node_means_no_devices(state, capsys):
    assert run(state, ["-L"], {"SLURM_JOB_GPUS": ""}, capsys)[0] == 0  # empty: not inside a GPU job, every GPU
    code, out = run(state, ["-L"], {"SLURM_STEP_GPUS": "7"}, capsys)
    assert code == 6 and out == "No devices were found"


def test_default_table_lists_driver_and_each_gpu(state, capsys):
    code, out = run(state, [], None, capsys)
    assert code == 0 and f"Driver Version: {smi.DRIVER}" in out and len(out.splitlines()) == 2 + 4


def test_the_farm_serves_gpus_and_refuses_unknown_and_down_nodes(state, monkeypatch):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), exporter.make_handler(state))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_port}/sim/gpus"
    try:
        with urlopen(f"{base}?node=gpu001", timeout=5) as r:
            assert len(json.load(r)["gpus"]) == 4
        state.inject({"node": "gpu001", "down": True})
        for node, code in (("gpu001", 503), ("nope", 404)):
            with pytest.raises(HTTPError) as e:
                urlopen(f"{base}?node={node}", timeout=5)
            assert e.value.code == code
        monkeypatch.setattr(smi, "URL", base)
        with pytest.raises(OSError):
            smi.fetch_view("gpu001")  # the shim turns a 503 into "no driver"
    finally:
        srv.shutdown()


def test_the_node_image_installs_the_shim():
    docker = (ROOT / "images/node-base/Dockerfile").read_text()
    assert "COPY --chmod=755 nvidia-smi /usr/local/bin/nvidia-smi" in docker
    assert smi.REAL == "/usr/bin/nvidia-smi"  # where CDI puts the real tool on the real-GPU node; the shim hands over to it
