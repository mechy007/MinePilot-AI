# Bedrock skill gap solutions and cross-skill architecture

## Purpose

MinePilot's Bedrock skill catalogue is connected through shared observation artifacts and evidence dependencies. This document turns the major limitations into specific engineering solutions and acceptance gates.

**Important:** a dependency edge means that one skill supplies context, evidence or a safety gate to another. It does not mean that the target action is executable. The capability solution catalogue is a roadmap contract, not an executor registry. A capability remains blocked until its Bedrock action, cancellation path, protocol-version handling and server-authoritative postconditions are implemented and tested.

## Shared cross-skill backbone

1. **One world observation:** world, dimension, terrain, entity, inventory and freshness observations share a generation and dimension identity. Primary, secondary and tertiary terrain analysis use the same generation but keep different sampling detail and analysis budgets.
2. **One action owner:** manual movement, following, return-home navigation, jumping, sprinting, breaking, crafting and placement must use a single priority/lease arbiter. Manual control preempts autonomy. An expired or cancelled lease sends a safe release and cannot be reused by another task.
3. **Observe, decide, act, verify:** terrain and entity evidence informs navigation and target selection; navigation supplies a safe approach; the executor sends one bounded action; fresh server position, block, entity, equipment or inventory changes determine the result.
4. **Inventory-to-goal planning:** inventory counts, tool identity and capacity feed resource gathering and recipe planning. Verified wood and stone gains feed crafting requirements. Crafting outputs return to the inventory snapshot so later tasks can re-plan.
5. **Survival is a global gate:** health, hunger, hazards and nearby threats constrain movement, gathering, crafting, exploration and Guardian workflows. Emergency return or safe hold takes priority over optional work.
6. **Verified workflow hand-offs:** multi-skill missions reuse the existing Bedrock actor. A stage only hands off after a server-verified outcome and a fresh preflight of the next stage.

## Capability solutions

| Area | Current limitation | Engineering solution |
|---|---|---|
| Movement reliability | Sent input is not proof of movement | Correlate inputs, PlayerAuthInput frames, server position deltas and correction packets; reconcile drift and use one action owner |
| Observation consistency | Stale or mixed-generation terrain/entities can mislead planning | Versioned snapshots with dimension, timestamps, coverage and unknown-cell counts |
| Resource discovery | Wood/stone requests require supplied coordinates | Bounded scan of decoded loaded chunks, candidate ranking by reachability, risk and goal value |
| Quantity gathering | Only one selected block can be gathered per request | Quota/time-bounded mission that reselects one target after each verified block and stops on capacity, risk or manual override |
| Tools and durability | Tool selection is not a complete durability planner | Verify held item identity and tier, track remaining durability and reserve replacements |
| General crafting | Only limited recipe execution is supported | Recipe dependency graph, material deficit calculation, station planning and ingredient reservation |
| 3x3 recipes | Crafting-table recipes are guide-only | Bedrock container lifecycle, recipe lookup, stack transaction and exact before/after verification |
| Smelting | Furnace recipes are guide-only | Furnace slot/fuel accounting, asynchronous completion and output verification |
| Food and consumables | Vitals can be observed but automatic use is unavailable | Emergency priority, safe item selection, bounded use request and server-confirmed vitals/item change |
| Combat | No complete Bedrock attack executor exists | Threat scoring, target/range validation, weapon/shield choice, cooldown, retreat and authoritative hit evidence |
| Guardian defense | Current Guardian is patrol/escort/return, not full combat defense | Associate threats with the selected owner, intercept safely, retreat at thresholds and rejoin after verified threat clearance |
| Blueprint building | Only one experimental block placement exists | Compile blueprint into dependency-ordered placements, reserve materials and verify every block update |
| Farming and animals | No complete crop/animal action chain exists | Crop and animal state machines using observed block/entity changes, input reservations and interaction verification |
| World mapping | Layered analysis is local and bounded | Session/dimension-scoped chunk summaries, landmark index, freshness labels and verified route memory |
| Storage | General sorting and chest transfer are incomplete | Capacity forecasting, protected-item policy, reservations and transactional container transfers |
| Vertical/fluid travel | Complex swimming/climbing/ladder routes are not complete | Movement-mode-specific route edges with fluid, headroom, landing and fall-risk checks |
| Structures/dimensions | Full structure search and portal missions are unavailable | Observed structure/biome index, portal state machine, dimension-scoped anchors and return checkpoints |
| Player commands | Selected-player missions exist, but general intent handling is incomplete | Typed goals with target/quantity/deadline/autonomy scope, explicit cancellation and confirmation on consequential actions |
| Orchestration | Four bounded workflows exist; a general event bus is incomplete | Shared blackboard, typed events, dependency resolver, action leases and idempotent recovery handlers |
| Learning/progression | Level is an implementation tier, not mastery | Track attempts, blockers, verified outcomes and performance; promote only with repeatable simulation and live-world evidence |
| Specialist activities | Redstone, trading, enchanting, brewing and fishing lack complete executors | Add one version-aware specialist executor at a time with preflight, bounded action and server-side postconditions |

The machine-readable source of truth is CAPABILITY_SOLUTIONS in scripts/bedrock-skill-ecosystem.cjs. Each entry declares its current status, limitation, proposed solution, prerequisite skills and acceptance evidence. The runtime graph exposes those contracts and counts cross-domain dependencies per skill.

## Implementation order

- **P0 — reliability and safety:** movement/action arbitration, telemetry correlation, observation freshness, dimension invalidation and server-state reconciliation.
- **P1 — useful autonomy:** target discovery, quantity-bounded gathering, equipment/durability management and general recipe planning.
- **P2 — survival and Guardian:** food/consumable use, threat classification, verified combat, retreat and owner defense.
- **P3 — world work:** 3x3 crafting, smelting, storage, blueprint construction, farming and animal care.
- **P4 — extended world:** persistent map, vertical/fluid navigation, structures, Nether/End and specialist activities.

## Completion rule

A skill is not considered complete because it has a profile, a dependency edge, a UI card or a passing unit test. It must have a Bedrock-specific executor, a single action owner, fresh preconditions, bounded cancellation/recovery, version-aware packet handling, deterministic tests and a live Android-world test proving the expected server-side change. Unsupported executors remain blocked throughout this work.
