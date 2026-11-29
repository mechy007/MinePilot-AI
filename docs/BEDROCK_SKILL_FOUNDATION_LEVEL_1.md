# MinePilot Bedrock skill foundation — Level 1

Level 1 is the first reusable, testable capability tier. This increment adds five read-only skills using the existing MinePilot Bedrock observation executor.

| Skill ID | Skill | Existing primitive | Required evidence |
|---|---|---|---|
| `inspect_block_above` | Inspect block above | `checkBlockAbove` | Fresh player position, loaded chunk, decoded block state and registry |
| `inspect_blocks_around` | Inspect nearby blocks | `checkBlocksAround` | Fresh player position, loaded chunk, decoded terrain registry |
| `find_safe_position` | Find a safe standing position | `findSuitablePosition` | Fresh position and collision-classified walkable candidate |
| `count_logs` | Count logs in inventory | `getLogsCount` | Fresh server inventory snapshot and observed item names |
| `count_planks` | Count planks in inventory | `getPlanksCount` | Fresh server inventory snapshot and observed item names |

## Execution model

These are read-only observation skills. The native skill start command routes them through `executeBedrockNativeObservation`, which calls the existing Bedrock observation executor. It does not write movement, block, inventory or gameplay packets.

Terrain skills fail closed when the server position, loaded chunk, decoded sections or runtime registry is unavailable. Inventory counting fails closed when the inventory snapshot is missing or older than 10 seconds. The existing observation executor separately requires a fresh server position and at least one received chunk.

`find_safe_position` returns a known walkable candidate only. It does not move the bot. Unknown cells are omitted or treated as unsafe; they are never inferred as air or safe terrain.

## Validation

Unit tests cover primitive mapping, skill-level metadata, freshness/terrain gating, server-observed results and rejection of attempts to route read-only skills through the gameplay task runner. Android live-world validation remains separate from CI.
