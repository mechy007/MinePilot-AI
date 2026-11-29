# Bedrock shared skill coordination

## Purpose

MinePilot's Bedrock skills share one bounded coordination runtime instead of issuing unrelated commands. The coordinator is a blackboard and arbitration layer; it is not a packet executor, navigation planner, or source of world truth.

## Runtime contract

`scripts/bedrock-skill-coordinator.cjs` provides:

- A versioned blackboard. Every artifact carries a generation, Bedrock dimension, observation time, expiry and source.
- Freshness and dimension checks on reads. Dimension changes invalidate artifacts and active action ownership.
- A bounded, idempotent event stream for skill start/observation, workflow hand-offs, movement dispatch, preemption, verification and failure. Skill consumers poll it through `readEvents({ afterSequence, types, limit })`; payloads are immutable.
- One exclusive action lease per gameplay actor. Priorities are background, navigation, survival safety and manual control; higher-priority work can preempt lower-priority leases.
- Bounded outcome counters for verified, failed and interrupted skill attempts.

Evidence accepts plain bounded data only. The coordinator cannot execute arbitrary code and does not turn a metadata-only skill into an executable one.

## Current integrations

- The gameplay agent publishes server position, decoded-terrain readiness, survival observations, intelligence directives, navigation intent and the final revalidated route.
- The gameplay agent obtains a navigation or safety lease before it sends a movement step. It holds that lease until server-position verification or a failure/interruption path.
- Manual movement obtains the highest-priority lease. The gameplay agent detects manual override and discards its pending waypoint so manual movement can never be misreported as autonomous progress.
- Jump, sprint, sprint-jump, swim and climb skill outcomes are recorded only when the associated movement step receives fresh server-position confirmation.
- Native skill dispatch and read-only observation emit typed skill events.
- Multi-stage workflows publish their active stage and hand off only after a task run reports a verified outcome. Failed or interrupted stages do not advance the workflow.
- The Bedrock skill ecosystem snapshot exposes the current coordinator state for diagnostics.

## Safety invariants

1. Exactly one movement action owner holds the coordinator lease at a time.
2. Manual input outranks safety/navigation; survival retreat outranks ordinary navigation.
3. A higher-priority lease does not itself execute an action. The owning runtime must still perform its existing cancellation and safety checks.
4. Unknown, stale or cross-dimension evidence is not valid route evidence.
5. Dispatch acknowledgement is not success. Movement skills require a newer server-observed position that demonstrates progress toward the waypoint.
6. A failed waypoint is recorded and excluded by the existing movement-recovery planner before the next route attempt.
7. Coordinator events and evidence are bounded; no raw packet payloads, account credentials or player names are stored.

## Validation

The coordinator has deterministic tests for freshness, dimension invalidation, idempotent events, bounded storage, lease expiry, priority preemption and outcome accounting. Gameplay-agent tests cover route publication, lease lifetime, server-confirmed movement, and manual preemption. Workflow/native-skill tests cover event-driven stage hand-offs.

This is an integration milestone, not proof of live Android MCPE gameplay. Actual movement, manual override latency and long-running mission behavior still require an Android Bedrock world test.
