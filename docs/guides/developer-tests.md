# Running the tests (for contributors)

**In 30 seconds:** run `./scripts/validate.sh` before every commit and `./scripts/verify.sh --changed` before asking for a merge. The first needs no cluster; the second runs the live tests your change can affect.

## Do it

```bash
./scripts/validate.sh            # lint, privacy scan, unit tests, coverage floor; no cluster needed
./scripts/verify.sh --changed    # validate, then the live tests chosen by tests/real/impact.yaml
./scripts/verify.sh --unit qos   # one component: its unit tests, then its live tests
```

## Results that look like failures

- **Every `tests/real` module errors at once in the `stack.up` fixtures:** the governor probably refused `up` because host memory is low. That is not a code failure and not a pass. Check `./scripts/benchctl status`, free memory (browsers and the IDE use several GB), then run again.
- **A live step prints `SKIP-ALL` and a closing `WARN`:** nothing was exercised; read the skip reason (often: no governor running).
- **Judge a run by the pytest summary line**, not by the exit code of a pipeline such as `verify.sh | tail`.

## Throwaway containers

Leave the `workbench.class` label off any container you start for an experiment. The installed root governor acts on every container that carries it, and may freeze or stop yours.
