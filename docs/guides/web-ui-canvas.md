<p align="center"><img src="../assets/art/guide-web-ui-canvas-hero.svg" alt="Tokens, a wire and a zoom level" width="720"></p>

# Web UI: drawing on a canvas (tokens and wires)

**In 30 seconds:** for contributors: draw page diagrams with the `--cv-*` and `--plane-*` CSS variables, never hex values, and add a wire with the one recipe in `wire.js`.

## Do it

```bash
node --test "webui/tests/js/*.test.mjs"      # the page's logic tests
```

For contributors working on the page's diagrams. The visual language comes from the redesign
([brief](../design/ui-redesign/DESIGN_HANDOFF.md)); the decisions are in [ADR 0038](../adr/0038-redesign-canvas-tokens-and-wire.md).

## Colours and fonts

Use the CSS variables from `webui/static/tokens.css` (generated from `docs/assets/palette.yaml`; a canvas follows the page theme), never the hex values: `--cv-ground`, `--cv-surface`, `--cv-text`,
`--cv-text-muted`, `--cv-error`, `--cv-no-current`, and one per plane: `--plane-access`, `--plane-control`, `--plane-k8s`,
`--plane-data`, `--plane-monitoring`, `--plane-management`. Give the element that holds a diagram the class `canvas` (dot-grid ground in the page theme's colours,
Inter) and put addresses, ports and counts in `.mono` (JetBrains Mono). Text must stay at 4.5:1 on the ground; the tokens do.

## Adding a wire

```js
import { buildWire, updateWire } from './wire.js';

const g = buildWire({ d: 'M0 8 L79 8', plane: 'access', rpm: 12, errors: 0, label: 'Login to slurmctld' });
svgElement.append(g);                      // an <svg> that sits on a .canvas
updateWire(g, { d, plane: 'access', rpm: 60, errors: 2, label });   // on every poll: same node, nothing rebuilt if nothing changed
```

- `plane` is one of the six planes. `rpm` is requests a minute (0 or missing draws the dashed "no current" wire). `errors` adds the red dash.
- The wire gets a text title ("Login to slurmctld: Access wire, 60 requests a minute, 2 errors"), so state is never colour alone. Give it a `label`.
- Do not write your own `@keyframes` for a wire. If you need another dash pattern, add a rule in `canvas.css` with `--period` equal to dash + gap; the
  token test fails otherwise (a period that does not match makes the dots jump at each loop).
- Animation stops under reduced motion and in a hidden tab by itself; nothing to do in your code.

## Checking it

```bash
node --test "webui/tests/js/*.test.mjs"            # the wire's decisions, the token contrast, the dash-period rule
.venv/bin/python scripts/ui_shots.py               # in a real browser: animates, stops under reduced motion, pauses when hidden, fonts load
```

## What went

The Circuit view, its zoom (Fleet, Cluster, Pool), the node-group level, the classic 2.5D diagram and the run layer (a scenario drawn on the diagram) were retired when the 3D view became the Topology tab ([ADR 0092](../adr/0092-3d-topology-replaces-the-diagram.md)). Their code, tests and notes are kept in the branch `archive/old-topology-diagram`. The wire, the tokens and the Traffic analysis below are unchanged.

## Traffic analysis

`trafficanalysis.js` (pure, `node --test`) computes rates, river bands, probe readings, periods and findings from `/api/traffic`; `analysis.js` draws them and
polls only while the Traffic tab is visible. To add a reading: add the pure function and its test first, return `null` where the record cannot say, and draw `null`
as "not measured", never 0. Periods are found per stream. `ui_shots.py` feeds the screen synthetic `/api/traffic` data and checks the river, the findings, the hash
round trip and that nothing polls while another tab is open.

## With the stack down, and the top strip

With the stack down the page says it once: the **Needs attention** entry holds the one recovery command, and the strip chip is status only. Every part of the diagram shows `– offline` and no tick, because "built" is not a live state (`OFFLINE` in `circuit.js`). The top strip never holds an action (SPEC W-12): Scenarios live in the left navigation.

`ui_shots.py` `check_stack_down` counts the command on the screen and looks for ticks in both views. `check_run` fails when a Play button is clipped.

## Under the hood

<p align="center"><img src="../assets/art/guide-web-ui-canvas-diagram.svg" alt="Colour tokens, a wire drawn as halo, core and pulse, and the three zoom levels Fleet, Cluster and Pool" width="720"></p>

> [!HOOD]
> Colours come from `docs/assets/palette.yaml`, generated into `webui/static/tokens.css` (see [the colour system](colour-system.md); each plane has one colour and one line type), pinned by `webui/tests/js/tokens.test.mjs`. A wire is a halo, a core and a moving pulse, one colour per plane (`wire.js`). The page's zoom has three levels, Fleet, Cluster and Pool.
> The Focused wire capture runs only through the governor (`capture-start`, `capture-read`, `capture-stop`): off by default, one wire at a time, at L0 and L1, class P5, ended after 5 minutes or when the panel closes. It never stores a body and never touches Docker from the page (SPEC W-3, ADR 0042).

Source: `webui/static/canvas.css`, `webui/static/js/wire.js`, [ADR 0038](../adr/0038-redesign-canvas-tokens-and-wire.md), [ADR 0041](../adr/0041-per-request-traffic-record.md), [ADR 0042](../adr/0042-on-demand-wire-capture.md)

## Tips

> [!TIP]
> A reading the record cannot give is drawn as "not measured", never as 0.

## If it goes wrong

| Symptom | Try |
|---|---|
| A token test fails | a hex value or a token changed; use the variable, or update the pinned value on purpose |
| The page polls while hidden | live feeds run only while the page is visible (SPEC W-11) |

## Learn more

- [The web page](../manual/05-web-page.md)
- [Client testing](client-testing.md)

### UX review, second batch (issue 909, part of 861)

B2 the left tiles show on Overview only (`.shell[data-tab]`). B4 (the zoom rail) was retired with the old diagram, ADR 0092. B5 all clear is the `#c-attn` chip in the strip and the Needs attention band (`.subbar`) is hidden. B6 icons are the inline `<symbol>` set at the top of `index.html` (`.ic`, 16 px grid, `currentColor`). D2 the Test run library has group chips from the scenario's step targets (`SCN_GROUPS` in `testrunmodel.js`; `/api/scenarios` lists `targets`). D3 a card shows `firstSentence()` of the description. D4 a skipped expectation gets the CLI command and a Copy button. `ui_shots.py` `check_shell` and `check_run` measure these; `testrunmodel.test.mjs` covers the grouping and the sentence cut.
