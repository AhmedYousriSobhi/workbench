# 0012. bmc-farm also serves standard Redfish over TLS

Status: accepted

## Context
Real Redfish clients address one BMC as `host:port` over HTTPS, pin its certificate, log in
with `POST /redfish/v1/SessionService/Sessions`, and follow `@odata.id` links from `/redfish/v1`. bmc-farm served one
process under `/<node>/redfish/v1` over plain HTTP, with no collections, sessions, firmware or accounts. The web page,
scenarios and tests use that path form.

## Decision
Keep the HTTP surface on `127.0.0.1:8000` unchanged and add a TLS surface on `127.0.0.1:8443` served by the same process:
- Standard paths (`/redfish/v1/...`, links without the node prefix). The node is chosen by the `Host` header
  (`bmc-<node>` or `<node>`, port ignored; any other host gets the first node), so one listener stands in for N BMCs.
  The `bmc-farm` container carries a network alias `bmc-<node>` per node, so a client on the compose network (the
  login node, ADR 0011) dials `bmc-cn001:8443` as it would a real BMC address.
- Collections for Systems, Chassis, Managers, LogServices, firmware inventory, accounts and sessions; the service root is
  open, everything else needs a session token or Basic auth.
- One read-only account (`admin`, random password) generated once by `benchctl up` into
  `compose/generated/secrets/bmc_credentials` (the container runs as `nobody`, so the file is 0644 inside a 0700 folder).
  With no file, auth is off (unit tests, standalone runs).
- A self-signed EC certificate made at image build (stable for one build, so a pinning client keeps trusting it); the
  build stage needs `cryptography`, the runtime image does not.

## Consequences
- Fault injection (`/sim/inject`) shows on both surfaces. TLS requests count toward `/sim/stats`.
- `GET /sim/summary` (issue 450) answers power, CPU temperature and failed fans of every node at once, for the web page's snapshot (one call instead of two per node); it is under `/sim/`, so it is not client traffic and the Redfish surface is unchanged.
- Direct host access needs a `Host` header or `curl --resolve`; the first node answers otherwise.
- Real BMC quirks (slow responses, vendor shapes, `ThermalSubsystem`) are not simulated; only the legacy
  Thermal/Power shape is.

## Addendum (2026-12-02, issue 230): checked with the DMTF Redfish-Service-Validator

**Finding.** The DMTF Redfish-Service-Validator 3.1.8 failed every resource (0 pass, 21 fail): no `@odata.type`. A client
that follows the log entry links got 404, and there was no `$metadata`.

**Decision.** The farm now carries the conformance parts a real BMC carries:
- every resource has its DMTF `@odata.type`, from one table in `bmc.py` (`TYPES`, `MEMBER_TYPES`; schema versions
  present in DSP8010 2026.2, the root still says `RedfishVersion` 1.15.0)
- the `Id`s and array `MemberId`s the schemas require, `ManagerAccount.AccountTypes`, and the root's `Links.Sessions`
- each log entry and each session is its own resource; a session never shows its token
- `$metadata` (built from the same table), `/redfish` and `/redfish/v1/odata`, open like the root
- `OData-Version: 4.0` on every answer

Result: 242 pass, 6 warnings, 0 failures with `--nooemcheck` on the shared listener. Nothing a client read before was
removed or renamed.

**Known gaps, kept on purpose:**
- `Oem.GpuCount` and `Oem.GpuModel` stay directly under `Oem` (the one failure without `--nooemcheck`). ADR 0037, the
  getting-started guide and the tests use that shape; a vendor key would rename what users read.
- `Thermal` and `Power` stay the legacy resources (3 deprecation warnings); `ThermalSubsystem` and `EnvironmentMetrics`
  are not served. The monitoring client reads either.
- The `Status` of the processor and memory summaries is deprecated (2 warnings) but real BMCs still send it.
- The protocol rules (`$expand`, `$select`, ETags, every method's status code) need the separate Redfish-Protocol-Validator.
  EventService, TaskService and CertificateService are not served.

**How it is kept.** A hermetic unit test walks every link from the root (`tests/test_bmc_farm.py`). The validator itself
runs in `tests/real/test_bmc_tls_real.py` when it is installed and the schema cache exists; it skips otherwise. It needs
a 75 MB download, so CI does not run it. Guide: [Redfish conformance](../guides/redfish-conformance.md).

**Options considered.** Running sushy-tools or the DMTF Redfish Interface Emulator instead was rejected again: neither
gives per-node addresses or fault injection (the original decision above). A vendor key for `Oem` was deferred; it is one
dict in `bmc.py` plus the docs that name the fields.

## Addendum (2026-12-02, issue 997): BMC dialects

**Context.** Newer BMCs replace the deprecated `Thermal` and `Power` resources with `ThermalSubsystem` (a `Fans`
collection and `ThermalMetrics`) and `EnvironmentMetrics`; some keep both. The monitoring client reads the legacy ones
first and falls back to the modern ones, so with only legacy served its other path was never run.

**Decision.** `sim.yaml` `bmc.dialect` chooses `legacy` (default, unchanged), `modern` or `both`, as one name or a mapping
by node kind (`compute`, `gpu`, `k8s-cpu`, `k8s-gpu`, `real-gpu`; a kind left out is legacy), so one cluster can mix
vendors. It is decided once, in the generated inventory (`bmc_dialect`, ADR 0051); the farm still reads no `sim.yaml`.
A modern-only node answers 404 on `Thermal` and `Power`. The modern resources carry the same readings and faults.
`compose` refuses a wrong value with one message before anything is written. `benchctl describe` reads the farm's
`/sim/summary`, which is the same for every dialect.

**Options considered.** A per-node list was rejected: vendors differ by hardware generation, which follows node kind
here. A CLI flag was left out for now; the selection and the page do not show it (an owner decision if wanted).
`PowerSubsystem` and the `Sensors` collection were left out: no client of ours reads them yet.

**Result.** DMTF validator with `--nooemcheck`: modern 268 pass, 2 warnings, 0 failures; both 343, 6, 0.
