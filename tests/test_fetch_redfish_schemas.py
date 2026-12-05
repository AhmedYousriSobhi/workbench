"""scripts/fetch_redfish_schemas.py (issue 230): resume a broken download, unpack like the validator."""
import importlib.util
import io
import json
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("fetch", ROOT / "scripts/fetch_redfish_schemas.py")
fetch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetch)


def bundle() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("DSP8010/csdl/ServiceRoot_v1.xml", "<x/>")
        z.writestr("DSP8010/json-schema/ServiceRoot.json", "{}")
        z.writestr("DSP8010/info.json", json.dumps({"version": "2026.2"}))
    return buf.getvalue()


class Resp:
    def __init__(self, status, body, broken_after=None):
        self.status_code, self.body, self.broken_after = status, body, broken_after

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def iter_content(self, n):
        yield self.body[: self.broken_after] if self.broken_after else self.body
        if self.broken_after:
            raise ConnectionResetError("broken")


def test_a_broken_download_resumes_with_a_range_request(tmp_path):
    data, calls = bundle(), []

    def get(url, headers, stream, timeout):
        calls.append(headers.get("Range"))
        if not headers:
            return Resp(200, data, broken_after=100)
        start = int(headers["Range"].split("=")[1].rstrip("-"))
        return Resp(206, data[start:])

    out = tmp_path / "DSP8010.zip"
    fetch.download("u", out, get)
    assert calls == [None, "bytes=100-"] and out.read_bytes() == data


def test_a_server_that_ignores_the_range_starts_the_file_over(tmp_path):
    data = bundle()
    out = tmp_path / "DSP8010.zip"
    out.write_bytes(b"half")
    fetch.download("u", out, lambda url, headers, stream, timeout: Resp(200, data))
    assert out.read_bytes() == data


def test_it_gives_up_with_one_message(tmp_path, monkeypatch):
    monkeypatch.setattr(fetch, "ATTEMPTS", 2)
    with pytest.raises(SystemExit, match="run again to resume"):
        fetch.download("u", tmp_path / "z", lambda url, headers, stream, timeout: Resp(503, b""))


def test_unpack_writes_csdl_and_info_flat(tmp_path):
    (tmp_path / "b.zip").write_bytes(bundle())
    assert fetch.unpack(tmp_path / "b.zip", tmp_path) == 2
    assert (tmp_path / "ServiceRoot_v1.xml").is_file() and json.loads((tmp_path / "info.json").read_text())["version"] == "2026.2"
    assert not (tmp_path / "ServiceRoot.json").exists()


def test_main_needs_one_folder():
    assert fetch.main([]) == 2
