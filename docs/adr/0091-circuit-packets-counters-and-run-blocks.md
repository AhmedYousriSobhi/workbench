# ADR 0091: Labelled packets, live counters, run focus and blocks on the Circuit view

Status: **Accepted** (2026-11-29). Issue 990, PRs 991 (the feature) and 992 (the doc images). Owner decisions in the session of 2026-11-29: build the labelled packets, the arrival ring and busy pulse, then the counters and the run focus ("do extra improvements"); the 3D-style blocks are a style for runs only and the 2.5D view stays ("yes for your recommendations"). Builds on [ADR 0038](0038-redesign-canvas-tokens-and-wire.md) (tokens and the wire), [ADR 0039](0039-redesign-cluster-level-circuit.md) (the Circuit view), [ADR 0086](0086-scenario-runs-on-the-architecture-diagram.md) (runs on the diagram) and [ADR 0009](0009-traffic-dots-from-request-counters.md) (dots from request counters).

## Context

The Circuit view showed how busy a wire is (the dash pulse follows requests a minute), but not what was sent or when. The 2.5D view already moved dots from the same `/api/flow` events; the Circuit cleared the positions those dots use, so it never had any.

Animated teaching diagrams on the web get a rich look at very low cost: plain SVG with a few dozen elements, labelled packets moved by one animation loop, a ring where a packet lands, a pulse on a busy part, live counters beside the drawing, and parts that are not involved stepping back. None of that needs a framework, WebGL or a new endpoint, so it fits SPEC W-1.

## Decision

1. **Labelled packets** (`webui/static/js/packets.js`). Each `/api/flow` event sends a pill along the Circuit wire it used, saying the protocol in the words the part's box uses (`Redfish`, `CMDaemon`, `DCGM`, `REST`, `tsh`, `ssh`, `ssh -J`, `×N`; an unknown service says `request`, never a guess). Answers the mock counted as errors are a second pill with a ✗ and a red edge; a fault is a ◆ with an amber edge. The route is the SSH line for an SSH counter, the bus trunk then the drop for an HTTP service, otherwise the wire that ends at the part and starts at an access part; no drawn route, no pill. The pills are `aria-hidden`: the Timeline says every event in words.
2. **Cost stays flat.** At most 60 pill elements, made once and reused; one `requestAnimationFrame` loop that runs only while a pill is in flight; one ground speed. Pills leaving the same point keep 320 ms apart, and a pill that would wait more than 1.2 s is dropped, so pills never lag behind the traffic. The ring and the busy border are CSS keyframes.
3. **Live counters** (`cvlive.js`): requests and SSH sessions in the last minute, errors the mocks counted, faults in the last minute, from data the page already has (`S.recent`, the flow snapshot). Errors and faults say ▲ and get an amber edge above 0. Shown at the Cluster level only, hidden with the stack down (W-10).
4. **Run focus.** While a step plays, is replayed or is picked, the parts it does not touch fade to 40 % and the wires dim (`data-runfocus`, set in `runlayer.js` `ringStep`). A preview before Play stays at full strength.
5. **Blocks during a run only.** In the same focus every part shows a top and a side face behind its box (`depthFaces` in `circuit.js`); the step's own parts are accent blocks that rise. Outside a run the Circuit stays flat. The 2.5D view ([ADR 0030](0030-2-5d-view.md)) is unchanged and not retired.
6. **Motion rules.** Nothing new moves when paused (Pause also clears pills in flight), at governor L3, under reduced motion, in a hidden tab, or while the Fleet or Pool level covers the Circuit (W-11). Colours are tokens only ([ADR 0069](0069-one-colour-system-from-one-palette-file.md)).
7. **Doc images do not read the machine.** `scripts/doc_shots.py` answers `/api/monitoring` and `/api/slurm-stats` with sample data (Prometheus targets through the real `monitoring.links`), so the manual's images are the same on every machine.

## Options considered

1. **Only the dash pulse** (no packets). Not chosen: it shows a rate, not an event, and the Circuit was the one view with no per-request motion.
2. **Packets as plain dots** (as in the 2.5D view). Not chosen: a dot says "something moved"; a label says what, at no extra cost.
3. **One pill per request.** Not chosen: a burst of hundreds would exhaust any pool; one pill per event with `×N` keeps the count honest.
4. **Queue every pill** (no drop). Not chosen: at more than about 3 events a second the queue grew to about 19 s behind the traffic; a late pill is wrong, a dropped one is still counted in the tiles and the Timeline.
5. **Blocks always on**, or **a true isometric projection** of the Circuit. Not chosen: the overview is dense, depth on every part adds noise, and an isometric layout would break the shared template of ADR 0039. Depth means "this step" only.
6. **Retire the 2.5D view** now that the Circuit has blocks. Not chosen: that is a separate owner decision; this ADR does not change it.

## Consequences

- The Circuit shows what moved, where and when, and the run replay reads as a sequence of blocks rising.
- Fixed on the way: `asButton` replaced the part's classes with `hit`, so clickable Circuit parts never showed their not-reachable or error borders; it now adds the class. `S.recent` was pruned only by the classic diagram, so it grew forever in the Circuit view; `onFlow` now keeps the last minute.
- New tests: `webui/tests/js/packets.test.mjs`, `cvlive.test.mjs`, `circuitdepth.test.mjs`. `packets.js` and `cvlive.js` are exposed to browser tests through `testhook.js`.
- Not run: the live stack (`verify.sh`), the monitoring client.

## How to change this later

- **Turn the packets off:** in `flowfeed.js` `onFlow`, call `launch` instead of `circuitPacket` for the Circuit (the dash pulse remains).
- **Change the pace:** `SPEED`, `MIN_MS`, `MAX_MS`, `STAGGER` and `MAX_WAIT` in `packets.js`; `slotFor` holds the drop rule.
- **Blocks always on:** in `canvas.css` drop the `[data-runfocus]` condition from the `.cv-depth` display rule; run badges already anchor on the box (`boxOf` in `runlayer.js`).
- **Add a protocol word:** `PROTO` in `packets.js`.
