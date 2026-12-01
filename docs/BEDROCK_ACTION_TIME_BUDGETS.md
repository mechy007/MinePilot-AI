# Bedrock action time budgets

MinePilot uses a shared action-time manager for basic gameplay actions. The default target is 3,000 ms; frequently repeated controls have tighter targets.

| Action | Target |
| --- | ---: |
| Look / rotate | 300 ms |
| Move / stop / sprint / jump / attack | 500 ms |
| Select hotbar item | 500 ms |
| Equip item / drop item | 1,000 ms |
| Pick up item / open container | 2,000 ms |
| Place block / break block / craft recipe | 3,000 ms |
| Other basic actions | 3,000 ms default |

## Timing semantics

- **Local execution** measures MinePilot command handling through packet dispatch.
- **Server acknowledgement** measures the time from dispatch to authoritative server evidence, when the executor exposes that evidence.
- **End-to-end elapsed** measures from command receipt to verified completion.
- A target overrun is telemetry and a performance regression signal, not an instruction to cancel a valid Bedrock action.
- An action is not reported as successful until its required server postcondition is verified.
- Network/server wait is reported separately from local processing so a slow connection does not conceal local inefficiency.

The time manager retains bounded recent history and per-action count, within-target rate, average, p95 and acknowledgement averages. It does not shorten protocol safety windows or bypass inventory, reach, terrain, or server-confirmation checks.

Manual movement receipts distinguish dispatch from verified movement. A dispatched joystick command includes the movement controller snapshot (input frame count, latest input, prediction state, and last authoritative position acknowledgement). The bridge upgrades the receipt to `server_confirmed` only when a normal authoritative Bedrock position update changes the player's position after dispatch. Rotation-only updates and reset/teleport re-anchors are not treated as movement success. If no authoritative position change is observed within five seconds, the receipt becomes `unconfirmed`; this does not automatically resend movement input.

Server-authoritative block mining has a separate cancellation requirement: ending MinePilot's local break state is not enough, because Bedrock may continue the in-progress destroy action when later input frames contain no replacement action. Cancellation therefore emits `abort_break` (`AbortDestroyBlock`) inside the next legitimate `PlayerAuthInput` tick. A stop-presence request keeps the shared tick queue alive only until that abort action is queued, then stops it. Death, world/session teardown, and dimension changes clear the pending action locally rather than sending an old target into a different world. This is a packet-dispatch guarantee; Bedrock does not provide a dedicated acknowledgement for the abort itself, so it is not labelled server-confirmed.

## Acceptance target

At least 95% of basic actions should finish within their target in controlled stable-network tests. Report local dispatch and server acknowledgement distributions separately. Multi-step goals are not constrained to three seconds total; each constituent basic action is.

## Cross-skill scheduler integration

The ODYSSEY dependency scheduler uses the same bridge-owned time manager for each dispatched executable skill step, including single-skill requests routed through the scheduler. Skill families map to shared action categories (mine → break, collect → pickup, craft/make/smelt/cook → recipe, equip → equip, kill → attack, place/plant → placement, and inventory transfer → transfer).

A step's timer starts at executor dispatch and remains pending while its asynchronous executor waits for authoritative Bedrock evidence. The scheduler closes the record only when the child executor reports a terminal result; successful timing records require the child's verified postcondition. Failed, blocked, cancelled, or interrupted steps close as unconfirmed. Repeated prerequisite units receive separate records rather than one inflated parent duration.

Composite goals remain unbudgeted as parent tasks. For example, a wooden-pickaxe workflow can take longer than three seconds overall; its mining, crafting, equipment, placement, and interaction steps are measured independently. Any internal primitive that is not surfaced as a scheduler step must be measured by its own bridge transaction hook before it can be considered covered by this acceptance target.

The scheduler snapshot exposes the active timing category and the last completed step timing. This is instrumentation only: it does not alter execution ordering, relax safety checks, or claim that a target was met without a completed measurement.


## Transaction retries and correlated receipts

Inventory and equipment transactions may retry once when the stack-request manager reports **busy**, because that outcome is produced before a new request is sent. The retry is delayed and rechecks the same fresh source/destination slot states and inventory generation. If any precondition changed, the transaction fails closed. A server rejection, response timeout, packet write error, session close, or missing postcondition is never blindly retried: the server may already have applied a non-idempotent action even when its response was lost.

The bridge receipt records command input time, local dispatch time, server acknowledgement time when exposed by the executor, and the later authoritative postcondition time. Inventory/equipment completion also records attempts and safe-retry count. A stack response alone is not success; both affected slots must show the expected fresh server state at newer slot revisions.
