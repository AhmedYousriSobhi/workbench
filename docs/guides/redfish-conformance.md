# Redfish conformance: check the BMC farm with the DMTF validator

**In 30 seconds:** the DMTF [Redfish-Service-Validator](https://github.com/DMTF/Redfish-Service-Validator) reads every resource of a Redfish service and checks it against the official schemas. Run it against the BMC farm to see that a client gets what a real BMC would send. Last result: 242 checks pass, 6 warnings, 0 failures (with `--nooemcheck`).

## Before you start

1. The cluster is up with the BMC farm (`./scripts/benchctl up`; the default parts include it).
2. Python 3.10 or newer on the host.

## Do it

Install the validator once, in its own virtual environment (the version this page was checked with):

```bash
python3 -m venv ~/.venvs/rfv
```

```bash
~/.venvs/rfv/bin/pip install redfish-service-validator==3.1.8
```

Download the DMTF schema bundle once into a cache (about 75 MB; it lands in a gitignored folder):

```bash
~/.venvs/rfv/bin/python scripts/fetch_redfish_schemas.py compose/generated/redfish-schemas
```

Run it against the shared listener (it answers as the first node):

```bash
~/.venvs/rfv/bin/rf_service_validator -r https://127.0.0.1:8443 -u admin -p "$(cut -d: -f2- compose/generated/secrets/bmc_credentials)" --authtype Session --nooemcheck --skipschema --schema_directory compose/generated/redfish-schemas --logdir compose/generated/redfish-validator
```

Run it against one node's own BMC address (here the first GPU node; the addresses are in [client testing](client-testing.md)):

```bash
~/.venvs/rfv/bin/rf_service_validator -r https://10.148.100.1 -u admin -p "$(cut -d: -f2- compose/generated/secrets/bmc_credentials)" --authtype Session --nooemcheck --skipschema --schema_directory compose/generated/redfish-schemas --logdir compose/generated/redfish-validator
```

The summary table at the end gives PASS, WARN, FAIL and NOT TESTED. The HTML report in `compose/generated/redfish-validator/` lists every check.

## Run it as a test

`tests/real/test_bmc_tls_real.py` runs the same two commands and fails on any FAIL. It skips when the validator or the schema cache is missing:

```bash
WORKBENCH_RF_VALIDATOR=~/.venvs/rfv/bin/rf_service_validator ./scripts/verify.sh --unit bmc
```

> [!WARNING]
> Name the validator with `WORKBENCH_RF_VALIDATOR`, not by putting `~/.venvs/rfv/bin` first on `PATH`: that also makes the venv's `python3` the default, which has no `yaml` or `pytest`, so `validate.sh` fails before any test runs.

`WORKBENCH_RF_SCHEMAS` (the cache folder) overrides the schema default. CI does not run it: the bundle needs the network.

## What the results mean

| Result | Meaning |
|---|---|
| 0 FAIL with `--nooemcheck` | every resource has its DMTF type, the required properties and working links |
| 1 FAIL without it | `Oem.GpuCount` is a number; the schema wants an object under a vendor name. Kept on purpose (below) |
| 6 WARN | deprecated parts that real BMCs still send: `Thermal`, `Power` and the `Status` of the CPU and memory summaries (2 with the `modern` dialect) |
| about 665 NOT TESTED | optional properties the farm does not send; not an error |

## BMC dialects

Real BMCs differ in how they report temperatures, fans and power. Pick one per node kind in `sim.yaml`:

```yaml
bmc:
  dialect: {compute: legacy, gpu: modern}
```

| Dialect | The chassis links | Fits |
|---|---|---|
| `legacy` (default) | `Thermal`, `Power` | older BMCs; what workbench always served |
| `modern` | `ThermalSubsystem` (a `Fans` collection and `ThermalMetrics`), `EnvironmentMetrics` | newer BMCs; `Thermal` and `Power` answer 404 |
| `both` | all four | BMCs that kept the old resources next to the new ones |

A single name (`dialect: modern`) applies to every node. A node kind left out of the mapping is `legacy`. The kinds are `compute`, `gpu`, `k8s-cpu`, `k8s-gpu` and `real-gpu`.

Run `./scripts/benchctl up` after the change. Faults (temperature, failed fans, power off) show the same in every dialect.

Validator results with `--nooemcheck`: `modern` 268 pass, 2 warnings, 0 failures; `both` 343 pass, 6 warnings, 0 failures.

## Known gaps

> [!NOTE]
> These are listed in [ADR 0012](../adr/0012-bmc-farm-standard-redfish-over-tls.md) too. Each is a choice, not an oversight.

- **`Oem` shape.** `Oem.GpuCount` and `Oem.GpuModel` sit directly under `Oem` ([ADR 0037](../adr/0037-real-gpu-passthrough.md) and the getting-started guide use that shape). A real vendor puts them under its own key.
- **Legacy thermal and power by default.** `Chassis/1/Thermal` and `Chassis/1/Power` are deprecated in favour of `ThermalSubsystem` and `EnvironmentMetrics`. The default dialect keeps them; `bmc.dialect` switches ([BMC dialects](#bmc-dialects)). `PowerSubsystem` (power supplies) and the `Sensors` collection are not served.
- **Not checked here.** The protocol rules (status codes for every method, `$expand`, `$select`, ETags) need the separate Redfish-Protocol-Validator. The farm does not serve EventService, TaskService or CertificateService.

## Under the hood

> [!HOOD]
> One table in `components/bmc-farm/bmc.py` (`TYPES`, `MEMBER_TYPES`) gives every resource its `@odata.type`. The `$metadata` document is built from the same table, so the two always agree. Each log entry and each session is its own resource, so a client that follows member links gets an answer and not a 404.
> Every answer carries `OData-Version: 4.0`. The service root, `/redfish`, `$metadata` and `/redfish/v1/odata` are open; everything else needs a session or Basic auth.
> The unit test `tests/test_bmc_farm.py` walks every link from the root and checks the type, `Id`, `Name` and the member counts. It runs in CI; the validator does not.

Source: `components/bmc-farm/bmc.py`, `tests/test_bmc_farm.py`, `tests/real/test_bmc_tls_real.py`, `scripts/fetch_redfish_schemas.py`, [ADR 0012](../adr/0012-bmc-farm-standard-redfish-over-tls.md)

## If it goes wrong

| Symptom | Try |
|---|---|
| `Could not access DSP8010.zip on dmtf.org` | the download broke; run `scripts/fetch_redfish_schemas.py` again (it resumes), then pass `--skipschema` |
| `curl` saves an HTML page instead of the zip | the DMTF site answers `curl` with a browser check; use the fetch script, which uses Python `requests` |
| `Connection refused` on 127.0.0.1:8443 | the BMC farm is not running: `./scripts/benchctl up` |
| Every resource fails with 401 | wrong password; it is the part after the colon in `compose/generated/secrets/bmc_credentials` |
| `No route to host` on 10.148.x.y | the node's BMC forwarder is off or the node is not in this cluster; use 127.0.0.1:8443 |

## Learn more

- [Client testing](client-testing.md)
- [Setting up the client, one component at a time](client-setup-by-component.md)
- [Power save and reboot through the BMC farm](power-and-reboot.md)
