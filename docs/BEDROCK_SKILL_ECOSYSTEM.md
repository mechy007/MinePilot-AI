# MinePilot Bedrock connected skill ecosystem

## Purpose

The native skill catalogue is a connected capability system rather than a list of unrelated buttons. Skills exchange named, server-grounded observation artifacts and higher-level missions compose the existing Bedrock task executor.

This is a dependency graph, not a claim that every skill is always available. Availability is recalculated from the active Bedrock session, decoded terrain, inventory freshness, selected targets, movement readiness and safety gates.

## Shared information flow

```text
Authenticated Bedrock world
        |
        +--> Freshness and shared observation generation
        |       +--> Terrain awareness
        |       |      +--> Nearby/above block inspection
        |       |      +--> Safe standing candidate
        |       |      +--> Hazard avoidance --> 3D pathfinding
        |       |                              +--> Follow / return home
        |       |                              +--> Verified jump / sprint
        |       +--> Entity awareness
        |              +--> Selected-player follow
        |              +--> Observed-drop retrieval
        |       +--> Survival safety --> safe navigation and guardian mission
        |
        +--> Inventory observation
                +--> Log and plank counts
                +--> Drop pickup inventory delta
                +--> Crafting and mining postconditions
                +--> Placement item-stack evidence

Movement priority <--> Manual movement ownership

Verified existing tasks
        +--> Guardian companion mission
        +--> Safe scout and return
        +--> Retrieve resource and return
        +--> Player escort and return
```

The machine-readable source of truth is `scripts/bedrock-skill-ecosystem.cjs`. It exports every graph node and directed edge with the named artifact passed between capabilities. A catalogue snapshot reports node/edge counts, isolated nodes, reachability from world inspection and workflow readiness.

## Autonomous missions

| Mission | Ordered tasks | Prerequisites |
|---|---|---|
| Guardian companion | Survival patrol → selected-player escort → return home | Fresh world and survival observations, selected visible player, same-dimension marked home |
| Safe scout and return | Safe exploration → return home | Verified navigation and same-dimension marked home |
| Retrieve resource and return | Retrieve selected observed drop → return home | Fresh selected drop, inventory baseline, same-dimension marked home |
| Player escort and return | Selected-player escort → return home | Fresh selected visible player and same-dimension marked home |

These missions reuse the existing task IDs in `bedrock-open-world-skills.cjs`. They do not introduce a second movement loop or a parallel Bedrock connection.

## Workflow lifecycle and safety

1. The user explicitly confirms one mission start.
2. The runner preflights every stage against current Bedrock capability state.
3. The existing learning engine starts the first task and remains the only gameplay/movement owner.
4. The runtime waits for the learning engine to record a verified server outcome.
5. Only after verification does it refresh capability state, preflight the next stage, and start it.
6. A failed or interrupted stage, a missing completion record, stale/changed prerequisites, a busy actor, or a closed session stops the sequence. It never guesses that a stage succeeded.

Manual movement retains its existing higher priority. Read-only observation skills remain read-only. A safe-position candidate is not itself a move command.

The workflow state is session-scoped and is not restored as an active mission after reconnect. This prevents an old workflow from resuming against a different world or stale targets. Existing learning history remains governed by the learning engine's existing persistence rules.

## Capability boundaries

The mission runner only uses the Bedrock tasks already registered in the learning engine. Combat, automatic eating, farming, bulk resource harvesting, multi-block building, redstone, container transfers, and other unsupported operations remain blocked until their Bedrock action executors and authoritative postconditions are implemented.

CI can validate graph integrity, dispatch rules and deterministic hand-offs. It cannot prove that an Android-hosted or Xbox friend-world session will accept every live gameplay operation. Test each mission in a real Bedrock world before relying on it unattended.
