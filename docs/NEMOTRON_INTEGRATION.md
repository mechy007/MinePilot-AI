# NVIDIA Nemotron integration for MinePilot

## Scope

MinePilot uses NVIDIA-hosted `nvidia/nemotron-3.5-super-vl-120b-a12b` as its optional strategic planner. The request endpoint is NVIDIA's OpenAI-compatible chat-completions endpoint:

- `POST https://integrate.api.nvidia.com/v1/chat/completions`
- Model: `nvidia/nemotron-3.5-super-vl-120b-a12b`
- Transport: HTTPS, JSON, non-streaming
- Per-request generation budget: 256 output tokens
- Client timeout: 20 seconds
- MinePilot local budget: 12 requests per hour, at least 20 seconds between decisions

The planner is disabled by default. It only runs after the user explicitly enables Nemotron in the MinePilot World screen. It requests a decision after a meaningful change in the observed world state, not on every 100 ms control tick.

Validated Nemotron intents are delegated through the shared Bedrock mission coordinator, not directly to movement or packet code:
- `survive` → bounded `survival_patrol` mission;
- `explore` → bounded `safe_exploration` mission;
- `follow` → `guardian_escort` only when Layer Two has a selected exact gamertag and the same gamertag is currently visible;
- `return_home` → mission only when the existing home-return plan is selected;
- `gather` → mission only when a specific observed drop is selected;
- `build_preview` → verified Builder preflight preview only; no construction starts;
- `pause` → stops only the mission whose ownership record was created by Nemotron.
Every AI-started mission is visible to the same mission commander and is stopped through that coordinator. A user-owned mission always blocks a competing model plan.

## Architecture

The existing authenticated Android Xbox/NetherNet player session and Bedrock client remain the only game connection. The flow is:

1. The existing Bedrock bridge collects a bounded observation from life senses, terrain, inventory and the current task state.
2. The bridge supplies a small summary of MinePilot's existing Voyager-style persistent skill memory: previously verified tasks, recent verified/failed/interrupted outcomes and server-verified step totals. The learned skill code and raw run logs are not sent.
3. The Nemotron planner submits a sanitized strategic summary to NVIDIA.
4. The response is parsed and checked against a strict intent schema.
5. The bridge checks current Bedrock readiness, safety holds, manual-control priority and existing task ownership.
6. Where supported, the bridge starts the existing bounded `BedrockGameplayAgent` using the existing physics controller and server-position confirmation.
7. Authoritative world state remains the only source of action completion evidence.

Nemotron cannot create raw Bedrock packets, execute code, issue chat commands, change account identity, invent a player target, or bypass deterministic validators.

## Supported intents

| Model intent | MinePilot behavior |
| --- | --- |
| `survive` | May start the existing bounded survival policy (`auto`), which explores verified terrain and retreats from recognized hostiles when a verified safe route exists. It does not initiate combat. |
| `explore` | May start bounded exploration on collision-verified terrain. |
| `follow` | Only starts if the user has already selected an observed follow target in MinePilot. |
| `return_home` | Only starts if the user has already selected a valid home-return plan. |
| `gather` | Only starts if MinePilot already has an observed item/drop goal selected. |
| `build_preview`, `craft_preview`, `farm_preview` | Recommendation only. The model does not execute these operations. Use the existing skill/ODYSSEY screens and their individual confirmation and server-verification gates. |
| `pause` | Stops only a bounded gameplay task that Nemotron itself started. It does not stop a user-owned independent task. |
| `observe` | No gameplay action. |

An accepted gameplay-agent start is not proof of movement or task completion. MinePilot continues to require authoritative server observations for progress.

## Secret handling

- The user enters the NVIDIA key in Android Settings.
- MinePilot encrypts the key using AES-GCM and a non-exportable Android Keystore key. The encrypted file is in the app's no-backup private directory.
- During a friend-world join, the Android service passes the key to the runtime through a private pipe/file descriptor. `device-session.json` contains only the descriptor number, never the key.
- The Node runtime reads the descriptor once and closes it. The key is not read from environment variables, written to normal configuration, included in telemetry, or printed to logs.
- The key is sent only in the HTTPS `Authorization: Bearer` header to the fixed NVIDIA endpoint. Custom endpoints are rejected.
- Removing the key deletes the encrypted file and its Keystore alias.

The key is not embedded into an APK. Users must configure their own NVIDIA API key on the device.

## Data minimization

The prompt contains only bounded gameplay information: dimension, position rounded to an 8-block grid, position freshness, health/hunger/air, nearby hostile and drop counts, coarse terrain and survival state, selected goal flags, a bounded inventory name/count summary and current agent state.

The integration does not send Xbox refresh tokens, XUIDs, gamertags, player names, chat messages, real-world location or screenshots. The model is not currently being used as an image-perception stream; its vision capability is not a reason to transmit screenshots.

## Outage and quota behavior

There is no alternate model provider and no local AI fallback. On missing credentials, authentication failure, quota/rate limit, timeout, invalid output or NVIDIA outage:

- New AI-dependent strategic decisions stop.
- The provider state and a sanitized error reason are surfaced in the dashboard.
- Existing deterministic safety checks, manual control and emergency stop remain available.
- A previously accepted bounded action is governed by the existing Bedrock executor and its server-verification rules; no new model action is substituted.
- The client enters a cooldown after failures and respects `Retry-After` where supplied.

NVIDIA's Build page currently labels the hosted endpoint as a free prototype endpoint, but free availability is not a promise of unlimited quota, permanent availability or a production SLA. NVIDIA trial-service terms say prompts and outputs may be recorded for the trial experience, product improvement and security monitoring. Do not submit confidential or personal information. Review NVIDIA's current terms and endpoint limits before use:

- https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b
- https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b/apireference

## Bedrock mission commander and gameplay integrations

MinePilot's authenticated Bedrock bridge now owns one mission at a time through `BedrockMissionCoordinator`. This is orchestration, not a new player connection: every mission delegates to the existing Bedrock gameplay agent, Voyager learning engine, ODYSSEY dependency engine or server-verified survival placement executor.

| Mission | Executor and boundary |
| --- | --- |
| `guardian_escort` | Follows one exact player name only when the player is currently visible. It uses the existing verified navigation agent and may retreat from a recognized hostile on a verified safe route. It does not perform autonomous combat or attacks. |
| `survival_patrol` | Uses the existing bounded survival goal and its health/threat checks. Missing health, stale state, unknown terrain or an unsafe route pauses the task. |
| `safe_exploration` | Uses the existing Bedrock physics controller, voxel/collision route planner, position feedback and server-confirmed movement steps. |
| `return_home` / `retrieve_selected_drop` | Requires a home or drop target already selected and observed in MinePilot. |
| `voyager_skill` | Starts the existing persistent learning curriculum. The mission reads the learning engine's recent outcome and only marks completion when the learning engine records a verified outcome. |
| `odyssey_skill` | Runs the existing Bedrock-native ODYSSEY dependency planner/executor. It advances sequentially, fails closed when an executor or prerequisite is missing, and only reports success on the workflow's authoritative verified terminal state. |
| `builder_shelter_walls` | Places a bounded 3×3 two-high perimeter using 14 full blocks, with a two-block-high doorway and no roof. Every placement goes through the existing Bedrock survival-placement transaction. |

All missions require an authenticated, spawned world, fresh server position and observations, live movement capability, no survival safety hold, and no user-owned manual input. A mission never bypasses the shared action envelope or acquires a second movement controller. Manual takeover, emergency stop, death/respawn, session close or a failed postcondition cancels/pauses the mission. A queued request is not represented as a completed action.

### Verified Builder details

The Builder is intentionally not advertised as a complete house builder. Its supported blueprint is only the 14-block perimeter above. Before the first placement, MinePilot requires Survival mode, negotiated server-authoritative inventory, a fresh resolved inventory registry, the selected hotbar slot confirmed by a server equipment observation, at least 14 blocks of the same full-block material, a fresh air target and solid support for every blueprint cell, placement reach, and no observed entity occupying a target cell.

The Builder sends one placement at a time. It dispatches the next block only after the existing placement executor reports all three postconditions: matching server block update, exact server inventory decrement and overall verified completion. A missing/stale observation, item mismatch, block mismatch, manual override, survival safety hold, dimension/world change or placement failure stops the run. No blind retries, guessed coordinates, or completion claims are used.

### Shared perception and navigation

The Bridge exposes the existing JARVIS-inspired structured world-awareness snapshot to Android and Nemotron. It contains primary (immediate), secondary (tactical) and tertiary (strategic) perception layer status, bounded terrain counts, freshness, and coarse player/hostile/drop counts. Unknown terrain remains unknown; this is not a camera/screenshot or video understanding system. No player names, chat or screenshots are sent to NVIDIA.

Navigation remains inside MinePilot's existing Android Bedrock physics and voxel path planner, using decoded terrain, collision classification, waypoint feedback and server-position acknowledgements. This is the safe Bedrock adaptation of relevant Acacia-style ideas, not the upstream Rust Acacia runtime embedded into Android. The existing player/session/protocol implementation is not replaced.

## Relationship to Voyager, JARVIS-1 and Acacia

MinePilot does not embed Java/Mineflayer or start a Java server. Its existing Bedrock skill manifest, dependency-aware ODYSSEY workflows, skill coordinator and learning curriculum provide the reusable-skill and progression layer. Nemotron selects among bounded strategic intents; it does not replace those skills.

The perception concept is implemented through the existing Bedrock protocol observations, life senses, decoded terrain, inventory ledger and three-layer world awareness. There is no live screenshot/video input in this integration yet, so JARVIS-1's visual-agent stack is not represented as a screenshot-capable implementation.

Acacia is not used to replace the established Android Node/NetherNet runtime or the current physics controller. A Rust protocol/runtime replacement would require a separate Android ARM64 compatibility and protocol-parity spike and is outside this safe integration.

## Validation boundaries

Unit tests mock NVIDIA responses; they do not call the hosted API. No real API-key test, signed Android APK build, ARM64 packaging verification or live Minecraft PE world test is implied by a green unit test. Those checks must be reported separately.
