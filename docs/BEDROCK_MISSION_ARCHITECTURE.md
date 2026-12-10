# MinePilot Bedrock mission architecture

## Execution topology

This work intentionally keeps one authenticated player session and one authoritative Bedrock connection:

\`Android Dashboard → WorldSessionProvider → XboxSignInService → Android ARM64 Node runtime → existing NetherNet/Xbox-authenticated Bedrock client → BedrockGameplayBridge\`

Within that existing session, the bridge owns a deterministic action/movement control plane. High-level model recommendations and app missions are validated before they can delegate to an existing executor:

\`Nemotron / user-selected mission → mission preflight → shared action envelope → existing mission executor → server observations → verified outcome\`

There is no second bot connection, external Java server, Mineflayer process, replacement physics controller or raw-packet model tool.

## Mission catalog

- **Guardian escort**: requires one exact player name in the current visible Layer Two player set. The existing gameplay agent follows the player and may retreat when its threat/safety logic recognizes a hostile and a verified safe route. Autonomous attack/combat remains disabled.
- **Survival patrol**: delegates to the existing bounded \`auto\` gameplay-agent goal. It does not imply autonomous mining, eating or combat if those executors are unavailable.
- **Safe exploration**: delegates to existing collision/voxel pathfinding and server-position-confirmed movement steps.
- **Return home / retrieve selected drop**: only starts after the corresponding target was selected and observed by MinePilot.
- **Voyager learning task**: delegates to the existing persistent learning engine; a terminal success requires a recent \`verified\` learning record.
- **ODYSSEY dependency skill**: delegates to the existing Bedrock dependency planner and executor. Missing executors or prerequisites remain blocked; workflows run one dependency at a time and use their existing inventory/equipment/world postconditions.
- **Verified shelter Builder**: places only the documented 14-block perimeter blueprint; it is not a general structure planner or a complete house builder.

The coordinator gives the user one owner and one stop path for these app-owned tasks. Legacy lower-level commands retain their existing confirmations and validators. It does not take ownership of a manually started unrelated action.

## Builder blueprint

The supported blueprint is:
- 3×3 perimeter, two blocks high;
- two-block-high doorway left fully open;
- 14 full blocks required;
- no roof, windows, furniture or interior.

Preflight requires survival game mode, spawned authenticated world, live movement capability, current dimension, fresh position, no manual override/safety hold/competing action, server-authoritative inventory negotiation, resolved fresh inventory, a server-observed full-block held in the selected hotbar slot, at least 14 available blocks of that exact material, all target cells freshly observed as air, all foundation/support cells freshly classified as solid, reachable target cells and no visible entity in the cells.

Only one call to the existing \`BedrockSurvivalPlacement\` executor is outstanding at a time. The coordinator advances only after the executor reports \`serverBlockVerified\`, \`serverInventoryVerified\`, and \`postconditionVerified\`. Any mismatch, stale observation, user override, world/dimension change, death/safety hold or executor failure cancels the pending placement and pauses/fails the mission. "Accepted" is never represented as completed.

## Intelligence and perception

Nemotron remains the only hosted strategic AI provider. Its calls are event-triggered, rate-limited and optional. It receives bounded structured Bedrock state and learning summaries, not credentials, gamertags, chat or screenshots. Its output is a strict intent object; the deterministic mission coordinator is the only bridge to supported gameplay goals.

The Bridge also exposes the existing JARVIS-inspired structured world awareness to the Android app:
- primary layer: immediate local safety;
- secondary layer: tactical nearby route/entities;
- tertiary layer: broader strategic surroundings;
- freshness and bounded terrain/entity counts;
- unknown cells remain unknown and never become safe by assumption.

This is not a continuous screenshot/video vision system. No screen capture or image stream is sent to NVIDIA in this implementation.

## Navigation and Acacia concepts

The existing Bedrock-native local voxel/A* route planner, collision classification, movement arbiter, waypoint recovery and server position feedback remain the actual runtime. The integration surfaces route state and world awareness to the mission and strategic layers. It adopts compatible voxel-search concepts without embedding upstream Rust Acacia or replacing the Android ARM64 Node/NetherNet session; that would require a separate protocol/version parity project and is deliberately not a second runtime.

## Ownership and safety invariants

1. One mission coordinator owns at most one mission.
2. Manual input and emergency stop always outrank an AI/mission task.
3. Survival safety holds and respawn recovery block new mission actions.
4. Every mission start is explicitly confirmed by the user or the existing app's equivalent confirmation.
5. World, dimension, position, inventory, target and terrain data must be current enough for the executor that consumes them.
6. A mission does not create a second movement or block-action executor.
7. Model output cannot issue scripts, chat, shell commands, raw packets or arbitrary coordinates.
8. Provider failure does not select a local or alternate model; deterministic safety and stop/recovery remain operational.
9. A queued or dispatched action is not success; only the existing server/world postconditions can verify a completed outcome.
10. CI and simulator tests do not replace a real Android Minecraft PE world test.

## Validation boundaries

The repository tests cover preflight vetoes, mission lifecycle, explicit confirmations, manual/safety priority, selected Guardian targets, Builder inventory/terrain requirements, sequential server-verified placement, Voyager/ODYSSEY status and stop behavior. Android/Node CI validates compilation, embedded SDK packaging and ARM64 APK contents. No CI result alone claims live friend-world movement or construction.
