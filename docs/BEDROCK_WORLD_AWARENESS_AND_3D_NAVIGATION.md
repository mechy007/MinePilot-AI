# Bedrock World Awareness and Verified 3D Navigation

## Architecture

MinePilot projects normalized Bedrock packets from the existing authenticated Xbox/NetherNet client into one bounded `WorldKnowledgeStore`. It does not create a second connection, use a Java server, infer decisions from prompts, or write positions directly. The store is dimension-scoped, memory-bounded and session-local.

## World awareness

- Player, mob, item-drop and generic-entity spawn/movement observations are normalized into the shared world model.
- `move_actor_absolute` uses its supplied position. `move_actor_delta` merges only the supplied new-position axes with the last server-observed position; missing axes are never guessed.
- Nearby entity queries apply a short freshness window. Inventory-only traffic cannot refresh spatial freshness.
- Entity classification is allowlist-only: known hostile, passive, neutral, player, item-drop or unknown. Unrecognised identifiers are never inferred to be hostile.
- Local terrain awareness samples bounded height bands through the existing verified collision registry. Unknown voxels remain unknown.

## Navigation

The live planner uses bounded 3D A* over cardinal neighboring cells. A route edge is available only when the destination is verified walkable by the Bedrock terrain cache:

- Walk: same-height verified cell.
- Step up: one-block higher verified cell; the movement controller sends a short jump pulse through its existing physics-backed auth-input queue.
- Step down: one-block lower verified cell.
- Sudden multi-block drops, unknown cells, hazards and unverified collision shapes are not traversed.

Search is bounded by horizontal radius, vertical radius, expansion budget and path length. The first autonomous step is re-planned immediately before execution and reconciled against later server position/correction observations. Manual control retains priority and existing survival/session guards remain active.

## Diagnostics

The runtime snapshot contains a compact `worldAwareness` object with observation freshness, nearby entity classifications/counts and bounded local terrain bands. It refreshes at most twice per second in the bridge control loop.

## Validation boundary

Unit/integration tests cover packet normalization, sparse actor movement, entity observation TTL, awareness summaries, verified climb/descent routing, hard barriers, jump-pulse timing and continuous Follow integration. Passing CI validates deterministic software tests and Android packaging; real collision and physics behavior still must be confirmed in an Xbox-hosted Bedrock Android world.

## Concurrent three-layer surroundings analysis

Every world-awareness refresh evaluates three analysis profiles from the same player position, dimension and current server-observation generation. They run in one synchronous analysis pass so their results are temporally aligned; the layers do not create separate Bedrock connections or independent world caches.

| Layer | Scope and sampling | Analysis responsibility |
|---|---|---|
| Primary | Radius 3 blocks; every horizontal cell; three vertical bands | Highest-priority immediate footing, hazards, collision/obstruction density and nearby threat candidates |
| Secondary | Radius 7 blocks; 3-block sampling stride; three vertical bands | Tactical surroundings, local obstacle/elevation patterns and short-range route context |
| Tertiary | Radius 15 blocks; 5-block sampling stride; surface band | Strategic area coverage, broad terrain patterns, distant entity context and exploration awareness |

The power differs by precision and scope, not by permission to guess: primary is the most detailed, secondary is a wider tactical scan, and tertiary trades detail for reach. Each result reports its own sampling count, coverage, terrain counts, entity classifications and freshness. All layers preserve unknown cells; only verified terrain is classified as walkable, blocked or hazardous. A stale shared observation remains stale even if a layer's cached terrain summary exists.

The Android diagnostics panel reports each layer's state, radius, coverage, hazards, blocked/unknown cells and nearby hostiles/players. The existing compact world-awareness fields remain available for compatibility.


## Automated jump and sprint

The Bedrock autonomy runner consumes only verified voxel-route metadata. A one-block verified step-up is the only automatic jump case; it sends a short jump pulse while forward movement continues. Drops and ordinary flat routes do not request jumping. Unknown terrain, missing collision data, dimension changes and survival safety holds stop the runner.

Automatic sprint is deliberately narrower: the planner must provide at least three consecutive verified cardinal segments on the same height, with no turn, jump or drop. The movement controller emits a maximum three-tick sprint pulse, then returns to neutral so the next control cycle can re-check the route. Sprint is never inferred from distance alone, and the runner does not sprint through unknown terrain or bypass the existing manual-control and emergency-stop priorities.

These are engine-level safeguards and regression-tested packet-input decisions. A successful CI build does not establish that the host accepted the inputs; live Android Bedrock validation remains required.
