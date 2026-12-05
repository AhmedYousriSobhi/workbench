"""The monitoring client's storage-usage path on a node (issue 1007): stat -f names the type, lfs quota -q, GPFS and mmlsquota."""
import copy
import subprocess
from pathlib import Path

import pytest
from test_storage import SIM, exporter, fakefs, run_shim, view_of

from benchctl import hwinventory, storage

ROOT = Path(__file__).resolve().parent.parent
GPFS = {"path": "/projects", "kind": "gpfs", "size_tb": 800, "used_pct": 50, "quota": {"gb": 10, "files": 500000}}


def gpfs_state():
    sim = copy.deepcopy(SIM)
    sim["storage"] = {"mounts": [*storage.DEFAULTS, GPFS]}
    mounts = hwinventory.build(sim)["storage"]["mounts"]
    return exporter.State({"cn001": 0}, mounts=mounts, users=["alice", "bob"])


@pytest.fixture
def alice(monkeypatch):
    monkeypatch.setattr(fakefs.getpass, "getuser", lambda: "alice")
    monkeypatch.setattr(fakefs.pwd, "getpwnam", lambda n: type("P", (), {"pw_uid": 1001})())


@pytest.mark.parametrize("path,want", [("/scratch", "lustre"), ("/scratch/alice/run1", "lustre"), ("/home", "nfs"), ("/projects", "gpfs")])
def test_stat_f_names_the_type_the_real_system_would(monkeypatch, path, want):
    code, out, _ = run_shim(fakefs.stat_fs, ["-f", "-c", "%T", path], gpfs_state().storage_view("cn001")["mounts"], monkeypatch)
    assert code == 0 and out == want + "\n"


def test_stat_f_on_a_stale_mount_fails_as_the_kernel_does(monkeypatch):
    st = gpfs_state()
    st.inject({"node": "cn001", "storage": {"mount": "/home", "stale": True}})
    code, out, err = run_shim(fakefs.stat_fs, ["-f", "-c", "%T", "/home"], st.storage_view("cn001")["mounts"], monkeypatch)
    assert code == 1 and out == "" and err == "stat: cannot read file system information for '/home': Stale file handle\n"


def test_stat_f_runs_the_real_stat_for_anything_it_does_not_simulate(monkeypatch):
    called = []
    monkeypatch.setattr(fakefs.os, "execv", lambda path, argv: called.append(argv))
    monkeypatch.setattr(fakefs, "view", lambda: view_of())
    for argv in (["-f", "-c", "%T", "/etc"], ["-f", "/scratch"], ["-f", "-c", "%b %T", "/scratch"], ["-f", "-t", "/scratch"]):
        fakefs.stat_fs(argv)
    monkeypatch.setattr(fakefs, "view", lambda: None)
    fakefs.stat_fs(["-f", "-c", "%T", "/scratch"])  # the exporter does not answer
    assert [a[0] for a in called] == [fakefs.REAL_STAT] * 5


def test_stat_f_with_the_name_and_long_options(monkeypatch):
    _, out, _ = run_shim(fakefs.stat_fs, ["--file-system", "--format=%n is %T", "/scratch"], view_of(), monkeypatch)
    assert out == "/scratch is lustre\n"


def test_the_stat_wrapper_sends_only_file_system_calls_to_the_shim():
    script = (ROOT / "images/node-base/stat").read_text()
    def route(*args):
        out = subprocess.run(["sh", "-c", script.replace("exec ", "echo "), "stat", *args], capture_output=True, text=True, check=True).stdout
        return out.split()[0]
    assert route("-f", "-c", "%T", "/scratch") == "/usr/local/bin/df" and route("-Lf", "/x") == "/usr/local/bin/df"
    assert route("-c", "%s", "/etc/hostname") == "/usr/bin/stat" and route("--format=%f", "/x") == "/usr/bin/stat"


def test_lfs_quota_quiet_prints_the_data_line_the_client_reads(monkeypatch, alice):
    code, out, _ = run_shim(fakefs.lfs, ["quota", "-q", "-u", "alice", "/scratch"], view_of(), monkeypatch)
    tokens = out.split()
    assert code == 0 and len(out.splitlines()) == 1 and tokens[0] == "/scratch" and len(tokens) == 9
    used, soft, hard = (int(t) for t in tokens[1:4])
    assert used == 1400 * 1024 * 1024 and soft == hard == 20000 * 1024 * 1024


def test_gpfs_is_a_storage_kind_with_its_device_name_and_type():
    m = storage.config({"storage": {"mounts": [GPFS]}})[0]
    assert m["fstype"] == "gpfs" and m["source"] == "projects"
    st = gpfs_state()
    assert any('fstype="gpfs"' in ln and 'mountpoint="/projects"' in ln for ln in st.render().splitlines())


def test_mmlsquota_y_has_the_header_and_one_usr_row_per_gpfs_file_system(monkeypatch, alice):
    code, out, _ = run_shim(fakefs.mmlsquota, ["-u", "alice", "-Y", "--block-size", "1K"], gpfs_state().storage_view("cn001")["mounts"], monkeypatch)
    head, row = (ln.split(":") for ln in out.splitlines())
    at = dict(zip(head, row))
    assert code == 0 and head[2] == "HEADER" and at["filesystemName"] == "projects" and at["quotaType"] == "USR" and at["name"] == "alice"
    assert int(at["blockUsage"]) == int(0.7 * 1024 * 1024) and int(at["blockLimit"]) == 10 * 1024 * 1024 and at["filesLimit"] == "500000"


def test_mmlsquota_follows_an_over_quota_scenario_and_refuses_what_it_cannot_answer(monkeypatch, alice):
    st = gpfs_state()
    st.inject({"node": "cn001", "storage": {"mount": "/projects", "user": "alice", "used_gb": 11}})
    _, out, _ = run_shim(fakefs.mmlsquota, ["-u", "alice"], st.storage_view("cn001")["mounts"], monkeypatch)
    assert "projects" in out and "7 days" in out
    assert run_shim(fakefs.mmlsquota, ["-g", "lab"], st.storage_view("cn001")["mounts"], monkeypatch)[0] == 1
    code, _, err = run_shim(fakefs.mmlsquota, ["-u", "alice", "nope"], st.storage_view("cn001")["mounts"], monkeypatch)
    assert code == 1 and "not known to the GPFS cluster" in err
    code, _, err = run_shim(fakefs.mmlsquota, ["-u", "alice"], view_of(), monkeypatch)  # the default mounts have no GPFS
    assert code == 1 and "no GPFS file system" in err


def test_the_node_image_installs_stat_and_mmlsquota():
    docker = (ROOT / "images/node-base/Dockerfile").read_text()
    assert "COPY --chmod=755 fakefs.py /usr/local/bin/mmlsquota" in docker and "COPY --chmod=755 stat /usr/local/bin/stat" in docker
