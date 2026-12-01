# MinePilot Bedrock Runtime Extensions

This is the connected MinePilot-owned integration layer loaded by the existing BedrockGameplayBridge inside the same authenticated friend-world process.

## Connected structure

- contracts.cjs: shared runtime limits and version baseline.
- index.cjs: creates and closes integration services.
- events/event-bus.cjs: bounded priority event bus with listener isolation.
- adapters/packet-normalizer.cjs: allowlisted privacy-minimised projections from the existing PrismarineJS packet stream.
- world/knowledge-store.cjs: bounded session-local chunk, subchunk, block-update, entity and time index; it complements, not replaces, the terrain cache.
- registry/adapter.cjs: external registry normalization and comparison.
- protocol/differential.cjs: fixture-shape comparison across protocol projects; not a live codec.
- sources/catalog.cjs and compatibility/versions.cjs: source, licence and version treatment ledger.
- actions/envelope.cjs and actions/outcomes.cjs: action safety and server-postcondition verification.
- inventory/containers.cjs: Bedboo-inspired container mapping and click previews.
- navigation/astar.cjs: bounded 2D A*; navigation/goals.cjs, costs.cjs and voxel.cjs add conservative 3D route previews.
- planning/goap.cjs and planning/obtain.cjs: bounded goal planning and Bedboo obtain integration.
- safety/policy.cjs, tasks/runner.cjs and learning/curriculum.cjs: survival policy, cancellable tasks and verified learning.
- plugins/registry.cjs: statically registered read-only event observers.
- diagnostics/recorder.cjs: bounded redacted telemetry.
- tests/: runtime and platform integration contracts.

## Single-authority contract

MinePilot retains one Xbox/Microsoft-authenticated Bedrock client, one NetherNet session, one BedrockGameplayBridge, one movement controller, one terrain cache/registry authority, one inventory ledger and one stack-request manager. The new layer observes the same bridge. It never creates another client or dispatches packets.

BedrockTerrainCache remains authoritative for block runtime IDs and collision classification. WorldKnowledgeStore indexes event metadata and short-lived deltas. Independent protocol and registry projects are cross-check sources, not live decoder replacements.

All new navigation, GOAP, obtain, click and inventory plans remain previews (executable:false). Plugin modules are statically registered read-only observers: no dynamic imports or packet-write capability.

## Target version

MinePilot targets Bedrock 1.26.66.1, but the known codec baseline remains Bedrock 1.26.60 / protocol 2225. The new adapters do not change this status. Exact-version fixtures, Android ARM64 tests and live Xbox friend-world validation are still required. 
## Recovery, execution and perception

- recovery/engine.cjs: capability assessment, safe strategy selection and bounded retry accounting.
- recovery/action-coordinator.cjs: correlated action lifecycle, server-postcondition completion, ambiguous-timeout quarantine, retry authorization only for proven-not-sent operations with fresh unchanged preconditions, and per-primitive circuit breakers.
- `observeBridge()` is called by the live Bedrock control loop. It derives capability readiness from the current movement controller, decoded terrain, server-observed inventory and recipe freshness; it also feeds server-position progress and recent non-neutral movement input into 3-D stuck detection.
- The bridge starts a recovery record before dispatching supported mutating commands, records packet direction/type and redacted summaries, and completes tracked actions only when the server acknowledgement and postcondition are both verified. A circuit-breaker block prevents dispatch for a primitive after repeated ambiguous failures; a half-open probe is allowed after cooldown. Pending work, history, retry fingerprints, breaker entries and total retry authorizations are all bounded.
- Command-handler and diagnostic-recorder exceptions are isolated into failed receipts/system events so one bad command or optional observer cannot terminate the recurring IPC/control loop.
- Recovery is deliberately conservative: a timeout after possible dispatch is marked uncertain and cannot be replayed. The retry policy authorizes a retry only when the original request is proven not sent and the caller supplies a fresh, unchanged precondition fingerprint. It does not invent a retry for non-idempotent operations.
- navigation/stuck-recovery.cjs: detects active movement without server-observed 3-D progress, including vertical swimming and climbing; the bridge watchdog releases manual input or marks the autonomous waypoint failed, blocks that waypoint, requests fresh terrain, and lets the existing bounded planner replan.
- diagnostics/recorder.cjs: separate bounded command and inbound/outbound packet rings; stores allowlisted packet summaries only, never raw packet bodies or account/authentication identifiers.
- compatibility/adapter-selector.cjs: selects only exact verified game-version/protocol pairs; unknown versions fail closed.
- world/perception.cjs: freshness-aware queries over observed block updates and entities.
- tasks/execution-coordinator.cjs: capability-gated task runner adapter; requires server-observed completion.

These modules do not create a second client or send packets. No default live gameplay executor is installed; autonomous gathering/mining/combat remains disabled.


## Reliability acceptance

- Runtime tests include a two-hour simulated 100 ms telemetry/recovery soak that exercises bounded packet recording, recovery history, redaction and cleanup behavior. It does not run the full bridge loop and is not a two-hour live Android session.
- Movement watchdog integration tests verify autonomous waypoint failure/replanning and manual-control release. Real Android/Minecraft PE movement, server correction behavior, and long-duration stability still require device acceptance tests.
- Action recovery is a guard and audit trail, not a substitute for primitive-specific transaction verification. Every gameplay primitive must continue to supply its own exact authoritative postconditions.
