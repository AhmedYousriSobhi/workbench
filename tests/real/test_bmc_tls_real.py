"""bmc-farm's TLS surface in the live min stack: what a Redfish client sees of a BMC.

Real TLS with a self-signed certificate the client pins, a session login, the node picked by the Host header.
"""
import hashlib
import http.client
import json
import os
import shutil
import ssl
from pathlib import Path

import pytest
import yaml
from helpers import bring_up, release, wait_for

from benchctl import stack

ROOT = Path(__file__).resolve().parents[2]
PORT = 8443


def fingerprint(port: int = PORT) -> str:
    ctx = ssl.create_default_context()
    ctx.check_hostname, ctx.verify_mode = False, ssl.CERT_NONE
    import socket
    with socket.create_connection(("127.0.0.1", port), timeout=5) as s, ctx.wrap_socket(s) as t:
        return hashlib.sha256(t.getpeercert(binary_form=True)).hexdigest()


def request(method: str, path: str, host: str, headers: dict | None = None, body: dict | None = None,
            port: int = PORT):
    ctx = ssl.create_default_context()
    ctx.check_hostname, ctx.verify_mode = False, ssl.CERT_NONE
    c = http.client.HTTPSConnection("127.0.0.1", port, context=ctx, timeout=10)
    h = {"Host": host, "Accept": "application/json", **(headers or {})}
    c.request(method, path, body=None if body is None else json.dumps(body), headers=h)
    r = c.getresponse()
    data = r.read()
    out = r.status, dict(r.getheaders()), json.loads(data) if data else None
    c.close()
    return out


@pytest.fixture(scope="module")
def farm():
    os.chdir(ROOT)
    bring_up(yaml.safe_load((ROOT / "sim.yaml").read_text()))
    assert wait_for(lambda: _up(), timeout=40)
    user, _, pw = (ROOT / stack.BMC_CREDENTIALS).read_text().strip().partition(":")
    yield user, pw
    release()


def _up() -> bool:
    try:
        return request("GET", "/redfish/v1", "bmc-cn001")[0] == 200
    except OSError:
        return False


def test_certificate_is_stable_and_credentials_are_required(farm):
    assert fingerprint() == fingerprint()
    assert request("GET", "/redfish/v1/Systems", "bmc-cn001")[0] == 401


def test_session_login_then_reading_the_node_chosen_by_host(farm):
    user, pw = farm
    for node in ("cn001", "gpu002"):
        status, headers, _ = request("POST", "/redfish/v1/SessionService/Sessions", f"bmc-{node}:{PORT}",
                                     body={"UserName": user, "Password": pw})
        assert status == 201
        auth = {"X-Auth-Token": headers["X-Auth-Token"]}
        _, _, system = request("GET", "/redfish/v1/Systems/1", f"bmc-{node}:{PORT}", auth)
        assert system["HostName"] == node and system["PowerState"] == "On"
        assert request("DELETE", headers["Location"], f"bmc-{node}", auth)[0] == 204


def test_wrong_password_is_refused(farm):
    user, _ = farm
    assert request("POST", "/redfish/v1/SessionService/Sessions", "bmc-cn001",
                   body={"UserName": user, "Password": "nope"})[0] == 401


def test_every_node_resolves_by_its_network_alias(farm):
    """Looked up from the farm: the BMC addresses live on the ipmi network, which only the farm and the login nodes join."""
    import subprocess
    out = subprocess.run(["docker", "exec", "workbench-bmc-farm-1", "python", "-c",
                          "import socket;print(socket.gethostbyname('bmc-cn001'))"],
                         capture_output=True, text=True, check=False)
    assert out.returncode == 0 and out.stdout.strip() == "10.148.0.1"  # its own address on the ipmi network (ADR 0018)


def test_legacy_http_surface_still_answers_without_auth(farm):
    import urllib.request
    with urllib.request.urlopen("http://127.0.0.1:8000/cn001/redfish/v1/Systems/1", timeout=5) as r:
        assert json.loads(r.read())["PowerState"] == "On"


def test_bmc_is_reachable_through_the_login_node_with_the_same_pinned_certificate(farm):
    """A client dials the BMC with an SSH forwardOut from the login node; the node is still picked by Host."""
    import socket
    import subprocess

    from benchctl import compose

    user, pw = farm
    key = ROOT / stack.SSH_DIR / "id_ed25519"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        local = sock.getsockname()[1]
    proc = subprocess.Popen(["ssh", "-N", "-i", str(key), "-p", str(compose.SSH_PORT), "-o", "IdentitiesOnly=yes",
                             "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null",
                             "-o", "ExitOnForwardFailure=yes", "-L", f"{local}:bmc-cn002:{PORT}", "alice@127.0.0.1"])
    try:
        assert wait_for(lambda: _tunnel_up(local), timeout=20)
        assert fingerprint(local) == fingerprint()  # what a client pinned directly still matches via the tunnel
        status, headers, _ = request("POST", "/redfish/v1/SessionService/Sessions", f"bmc-cn002:{PORT}",
                                     body={"UserName": user, "Password": pw}, port=local)
        assert status == 201
        _, _, system = request("GET", "/redfish/v1/Systems/1", f"bmc-cn002:{PORT}",
                               {"X-Auth-Token": headers["X-Auth-Token"]}, port=local)
        assert system["HostName"] == "cn002"
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def _tunnel_up(port: int) -> bool:
    try:
        return request("GET", "/redfish/v1", "bmc-cn002", port=port)[0] == 200
    except OSError:
        return False


# --- DMTF Redfish-Service-Validator (issue 230): opt-in, skips without the tool or a schema cache -------------------
VALIDATOR = os.environ.get("WORKBENCH_RF_VALIDATOR") or shutil.which("rf_service_validator")
SCHEMAS = Path(os.environ.get("WORKBENCH_RF_SCHEMAS", ROOT / "compose/generated/redfish-schemas"))


def validator_counts(out: str) -> dict[str, int]:
    """PASS, WARN, FAIL and NOT TESTED from the summary table the validator prints."""
    lines = out.splitlines()
    head = next(i for i, line in enumerate(lines) if "PASS" in line and "FAIL" in line)
    nums = [int(x) for x in lines[head + 2].replace("|", " ").split()]
    return dict(zip(("pass", "warn", "fail", "not_tested"), nums))


@pytest.mark.skipif(not VALIDATOR, reason="rf_service_validator not installed (docs/guides/redfish-conformance.md)")
@pytest.mark.skipif(not (SCHEMAS / "info.json").is_file(), reason=f"no DMTF schema cache in {SCHEMAS} (docs/guides/redfish-conformance.md)")
def test_dmtf_redfish_service_validator_finds_no_failure(farm, tmp_path):
    """The real conformance tool against the shared listener (first node) and one GPU node's own BMC address.
    --nooemcheck: Oem.GpuCount/GpuModel keep their documented shape (ADR 0037), a known gap of ADR 0012."""
    import subprocess

    from benchctl import addressing

    user, pw = farm
    bmc_ips = addressing.plan(yaml.safe_load((ROOT / "sim.yaml").read_text()))["bmc"]
    gpu = next(n for n in bmc_ips if n.startswith("gpu"))
    for target in (f"https://127.0.0.1:{PORT}", f"https://{bmc_ips[gpu]}"):
        out = subprocess.run([VALIDATOR, "-r", target, "-u", user, "-p", pw, "--authtype", "Session", "--nooemcheck",
                              "--skipschema", "--schema_directory", str(SCHEMAS), "--logdir", str(tmp_path / "logs")],
                             capture_output=True, text=True, timeout=600, check=False).stdout
        counts = validator_counts(out)
        assert counts["fail"] == 0 and counts["pass"] >= 200, (target, counts)
