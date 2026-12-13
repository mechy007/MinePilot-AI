# Phase 1 Bedrock execution acceptance contract

Status: acceptance specification; not a claim that every item has passed.
Baseline inspected: `main` at `0bb37cb39725e8edf80be51b309c21a5a5455c7a` (2026-12-10).

This contract applies to the single authenticated Android Bedrock session. It does not authorize a second client, Java Edition runtime, external Minecraft server, cloud vision dependency, or direct model-generated packet writes.

## 1. Shared operation envelope

Every mutating gameplay executor should expose the same observable lifecycle:

1. **Validate**: capability, session/world/dimension identity, owner/lease, user confirmation where consequential, fresh preconditions, and bounded parameters.
2. **Prepare**: capture a pre-action snapshot and a stable operation/correlation ID. Record the exact target and expected postcondition.
3. **Dispatch**: submit through the existing BedrockGameplayBridge and its one client/queue. Record dispatch attempt and transport result separately.
4. **Observe**: wait for the relevant Bedrock server response or a fresh authoritative state observation. Never infer success from a local API return, queue write, animation, or predicted physics state.
5. **Verify**: compare the new observation against the operation-specific postcondition and the pre-action snapshot.
6. **Finalize**: emit exactly one terminal outcome, release the operation lease, and retain bounded diagnostic evidence.

Recommended terminal outcomes are `verified`, `rejected`, `timed_out_unverified`, `cancelled`, and `failed`. A timeout is not success and is not proof that the server rejected the operation.

## 2. Operation-specific postconditions

| Operation | Required authoritative postcondition | Unsafe success shortcut |
|---|---|---|
| Manual movement | Fresh server position/correction reconciliation; prediction-only progress must remain separately labelled | Input frame queued or local physics advanced |
| Block break | Target block observation changes to the expected replacement/air state, with world and dimension unchanged | Break animation or packet write |
| Block place | Target block observation matches the requested block/state | Placement request accepted locally |
| Inventory transfer/drop | Fresh inventory/container ledger reflects the exact item and quantity delta, with stack identity checks | Inventory adapter returned without throwing |
| Crafting | Matching server transaction/recipe response plus verified output and ingredient deltas | Recipe exists or craft request was sent |
| Equipment/hotbar | Fresh selected-slot/equipment observation matches the intended item identity | Slot-selection request dispatched |

When the protocol does not provide a positive acknowledgement for a class of input (notably sustained `PlayerAuthInput` movement), use the documented server position/correction semantics. Do not fabricate an acknowledgement counter or describe local prediction as server-confirmed.

## 3. Retry policy

Retries must be operation-aware, bounded, and based on evidence:

- Retry read-only observations when the failure is transient, with backoff and request throttling.
- Retry a mutating operation only when the executor can prove the prior attempt was not dispatched, or when an idempotency/transaction identity makes repetition safe.
- After an ambiguous timeout following dispatch, first re-observe authoritative state. If the postcondition is already true, finalize as verified. If state is still ambiguous, stop with `timed_out_unverified`; do not resend blindly.
- Before a retry, revalidate session, dimension, target, inventory/stack identity, ownership lease and confirmation expiry.
- Never retry malformed input, unsupported capability, registry mismatch, stale/unknown terrain, permission failure or explicit server rejection as though it were a transient transport failure.
- Manual input, emergency STOP, death/respawn, dimension change, session loss and owner cancellation preempt autonomous operations and invalidate stale retries.

## 4. Failure and ownership rules

- One Bedrock session, one movement writer, one authoritative inventory ledger and one serialized stack-request path.
- Manual control outranks autonomous movement and must cancel all active autonomous owners before applying the manual hold.
- Emergency STOP clears every held control and ends all relevant action leases; a stale touch/mailbox entry must not resurrect movement.
- Unknown terrain and unresolved collision registry data fail closed. Missing subchunks may be requested with bounded per-column throttling; registry errors must not be treated as missing chunks.
- Adapter exceptions and malformed observations become explicit unavailable/error outcomes, never empty inventory/world state.
- World, dimension, player identity or session generation changes invalidate observations and pending operation evidence.
- Every terminal path releases leases and records the reason; cleanup failures must not overwrite the original operation failure.

## 5. Input-to-game diagnostics

For each operation, retain a bounded event record containing:

- correlation ID, operation type, owner and session generation;
- user-input timestamp and validation result/reason;
- queue/mailbox receipt timestamp and request ID;
- controller/bridge execution timestamp and action/packet family;
- dispatch attempt/result (not represented as server acknowledgement);
- server response/observation type and timestamp;
- precondition and postcondition summaries, including world/dimension and relevant item/block identity;
- local execution latency, server-observation latency and total completion latency as separate values;
- retry count, cancellation/preemption source, final outcome and failure reason.

Do not log access tokens, refresh tokens, device codes, or unnecessary private screen content. Visual samples remain opt-in and excluded from exports by default.

## 6. Focused automated test matrix

Keep tests at the executor/bridge boundary and at the staged Android SDK boundary. At minimum cover:

- movement: sustained hold without requiring a correction packet, rotation-only packet, correction reconciliation, teleport/respawn re-anchor, STOP during a second held pointer, manual preemption of every autonomous owner, expired/malformed mailbox;
- block actions: verified state change, no change, wrong block state, stale target, dimension change, ambiguous timeout and no blind duplicate;
- inventory: exact stack identity/quantity, malformed counts, throwing provider/accessor/proxy, valid empty inventory, stale snapshot and ambiguous transaction timeout;
- crafting: recipe mismatch, missing ingredients, crafting-table dependency ordering, server rejection, output/ingredient delta mismatch and cancellation during setup;
- equipment: slot identity mismatch, occupied-slot preservation, server rejection, stale observation and pending confirmation;
- shared lifecycle: exactly one terminal event, lease release on every path, manual/STOP preemption, session-generation invalidation and diagnostic correlation.

For every mutating operation, assert that a local dispatch result alone cannot produce `verified`.

## 7. Android Bedrock acceptance gate

Run against the target ARM64 phone and a real Bedrock 1.26.66.1 friend-hosted world. Record APK SHA-256, app/build commit, Android version, host version, network conditions, and raw redacted operation diagnostics.

1. Hold each joystick direction for at least 15 seconds, change direction without lifting, then release. Confirm server position/correction behavior and prompt neutral release.
2. Press STOP with a second pointer while movement and other controls are held. Continue dragging the original pointer; movement must not resume.
3. Cross a chunk boundary and verify missing-subchunk recovery, then collide with a solid wall and verify correction/reconciliation.
4. Break and place a known block; verify the exact target block state after each action.
5. Transfer and drop a known stack; verify exact quantities and stack identity.
6. Place/open a crafting table and craft a simple recipe; verify ingredients and output.
7. Select a known hotbar tool and equip/unequip an item where supported; verify server-observed identity.
8. Interrupt connectivity after dispatch for at least one mutating operation. Confirm re-observation occurs before any retry and no duplicate mutation is issued.
9. Test death/respawn, dimension/session change, app backgrounding and process recreation.
10. Measure local execution and server-observation latency separately. Report p50/p95 and the fraction of operations completed within three seconds; do not claim the target from CI timings.

A run is accepted only when all applicable postconditions are server-observed and failures remain explicit. CI, synthetic UDP handshakes, SDK packaging and APK builds are necessary checks but cannot substitute for this gate.
