"""Download the DMTF Redfish schema bundle (DSP8010) once, resuming a broken download, and unpack it for the validator.

    ~/.venvs/rfv/bin/python scripts/fetch_redfish_schemas.py compose/generated/redfish-schemas

Run it with the validator's Python (it has `requests`). The DMTF site answers `curl` with a browser check page, and a
plain download of the 75 MB zip often breaks halfway; this resumes with HTTP Range requests and unpacks the CSDL files
and info.json the way the validator does, so `rf_service_validator --skipschema --schema_directory DIR` works offline.
Guide: docs/guides/redfish-conformance.md (issue 230).
"""
import json
import sys
import zipfile
from pathlib import Path

URL = "https://www.dmtf.org/sites/default/files/standards/documents/DSP8010.zip"
ATTEMPTS = 15


def download(url: str, out: Path, get) -> None:
    """Fetch url into out, resuming from what is already there; `get` is requests.get (a parameter for the tests)."""
    for _ in range(ATTEMPTS):
        have = out.stat().st_size if out.exists() else 0
        try:
            with get(url, headers={"Range": f"bytes={have}-"} if have else {}, stream=True, timeout=60) as r:
                if r.status_code == 416:  # nothing left to fetch
                    return
                if r.status_code not in (200, 206):
                    continue
                with out.open("wb" if r.status_code == 200 else "ab") as f:  # 200: the server ignored the range, start over
                    for chunk in r.iter_content(1 << 16):
                        f.write(chunk)
            if zipfile.is_zipfile(out):
                return
        except OSError as e:  # requests' connection errors are OSErrors: try again from where it stopped
            print(f"retrying after {type(e).__name__}", file=sys.stderr)
    raise SystemExit(f"could not download {url} after {ATTEMPTS} attempts; run again to resume")


def unpack(bundle: Path, into: Path) -> int:
    """Write the bundle's CSDL files and info.json flat into `into`, as the validator's own unpacking does."""
    n = 0
    with zipfile.ZipFile(bundle) as z:
        for name in z.namelist():
            if name.endswith((".xml", "info.json")):
                (into / name.rsplit("/", 1)[-1]).write_bytes(z.read(name))
                n += 1
    return n


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print(__doc__.strip().splitlines()[2].strip(), file=sys.stderr)
        return 2
    try:
        import requests
    except ImportError:
        print("requests is missing: run this with the validator's Python (~/.venvs/rfv/bin/python)", file=sys.stderr)
        return 2
    into = Path(argv[0])
    into.mkdir(parents=True, exist_ok=True)
    bundle = into / "DSP8010.zip"
    if not (bundle.exists() and zipfile.is_zipfile(bundle)):
        download(URL, bundle, requests.get)
    n = unpack(bundle, into)
    print(f"{n} schema files, bundle {json.loads((into / 'info.json').read_text())['version']}, in {into}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
