# ODYSSEY skill library integration

## What is integrated

MinePilot now carries metadata for all **183 ODYSSEY compositional skills**. The upstream files are converted into a Bedrock-neutral catalog containing stable snake_case IDs, original names, descriptions, source paths, direct composition dependencies, primitive-call references and required capability families.

The upstream paper reports 40 primitive skills and 183 compositional skills. The repository inventory keeps three different source groups separate: 22 files under ODYSSEY's skill primitive folder, 10 control primitive files (excluding the helper), and 8 supporting comprehensive-library API modules. These file groups are not treated as interchangeable MinePilot actions.

## Runtime compatibility classification

MinePilot evaluates the complete recursive dependency closure for every skill against its live Bedrock capabilities. A definition is not considered available merely because it exists in the catalog.

| Status | Meaning |
| --- | --- |
| Ready | All declared prerequisites map to ready MinePilot capabilities. This still does not execute upstream code. |
| Partial | At least one required Bedrock capability or primitive mapping is partial/experimental, and none are blocked. |
| Manual | A required capability exists only behind explicit user confirmation. |
| Blocked | A prerequisite is missing, unsupported, preview-only, protocol-only or cyclic. |

Current mapping is strict:

- World observation and decoded spatial inspection use MinePilot's authenticated Bedrock session and terrain data.
- Navigation maps only to MinePilot's existing bounded, server-verified experimental movement.
- Inventory reading is available only when a Bedrock inventory snapshot is known.
- Mining is at most manual/experimental: the current block controller is a bounded single-block action, requires confirmation, and cannot attribute a changed block to the agent with certainty.
- ODYSSEY resource harvesting is not equated with picking up an already-observed ground drop.
- Crafting, eating/item use, equipment transactions, combat, animal breeding, fishing, farming, cooking, smelting, shearing, container transfer, vehicle control and general block placement remain blocked until corresponding Bedrock-native executors and authoritative verification are implemented.

The summary is exposed under gameplaySkills.odysseyLibrary in the runtime snapshot. Android's World learning panel displays the 183-skill total and live ready/partial/manual/blocked counts. The new Bedrock primitive adapter also maps every distinct primitive referenced by the 183 compositions (20 names) to a MinePilot-owned Bedrock action contract. This is a compatibility/action-plan layer, not a claim that all handlers exist.

## Runtime APIs

The CommonJS module scripts/bedrock-odyssey-skill-library.cjs exports:

- listOdysseySkills({ family, query, status, limit, capabilities })
- evaluateOdysseySkill(skillId, capabilityStates)
- planOdysseySkill(skillId, capabilityStates)
- summarizeOdysseyLibrary(capabilityStates)
- validateOdysseyCatalog()

planOdysseySkill is a dependency-aware planning preview. It returns the ordered prerequisite IDs, required capabilities and a Bedrock primitive plan. The adapter lives in scripts/bedrock-odyssey-bedrock-adapter.cjs and maps the 20 referenced upstream primitive names to MinePilot-owned action names, capability requirements and execution modes. It deliberately refuses to mark unsupported handlers executable. The plan does not dispatch gameplay actions, run JavaScript, or call Mineflayer. Successful previews and rejected unknown-skill responses both return executable=false and arbitraryCodeExecution=false. Tests verify that every primitive reference in all 183 compositions has an explicit mapping and that unsupported actions remain blocked even if a caller incorrectly advertises the capability as ready.

## What is not imported

MinePilot does not bundle ODYSSEY's Mineflayer runtime, Node bot, Java Edition environment, Python orchestration, LLM backend, Chroma/HuggingFace embedding stack, checkpoint store, generated JavaScript executor, or Minecraft Q&A dataset/model weights. The 183 upstream executable code strings are intentionally excluded from the MinePilot catalog. This preserves the single existing Android Bedrock client and its server-authoritative action gates.

## Upstream attribution

Metadata was derived from zju-vipa/Odyssey, specifically Odyssey/skill_library/skill/skills.json and related skill source inventory. The upstream repository contains an MIT license (Copyright 2023 MineDojo Team). Original source paths are retained for traceability. No upstream executable skill source was copied into MinePilot.

Research: ODYSSEY paper, IJCAI 2025: https://ijcai.org/proceedings/2025/22

## Validation boundary

Automated tests validate catalog completeness, metadata safety, dependency integrity, recursive evaluation, the 20-name primitive mapping, conservative action status and the rule that planning never executes code. They do not prove that the 183 skills can run in a Bedrock world. The remaining implementation work is concrete Bedrock packet/action handlers plus transaction acknowledgements and world/inventory verification for each action family, followed by private-world/device testing. A skill is not complete until every primitive in its dependency closure has a tested Bedrock executor and authoritative success criteria.


## First live Bedrock primitive executors

The bridge now exposes a deliberately narrow, read-only command: `odyssey_observe`. It dispatches five primitives against the existing authenticated Bedrock session:

- `getLogsCount` and `getPlanksCount` read item totals from a recent server-delivered player inventory snapshot and a known item registry. Missing or stale inventory is rejected; it is never reported as zero.
- `checkBlockAbove` and `checkBlocksAround` read only decoded subchunk cells or explicit server block updates. Unknown/unloaded cells are omitted rather than inferred.
- `findSuitablePosition` searches a small bounded area and accepts only cells classified as walkable by the version-matched collision registry. Unknown cells are unsafe.

The Android gameplay IPC validates the primitive name, requires explicit confirmation, bounds optional coordinates, and returns a capped observation result to the caller. The executor also requires a live world, a fresh server position, and (for terrain primitives) decoded terrain plus a registry. It sends no Bedrock packets and performs no movement or interaction. Each successful result identifies its observation source and is marked `readOnly: true` and `executed: false`. The module and tests are staged into the Android Node runtime bundle.

These five primitives are now actual read-only observation operations; this does not make all 183 ODYSSEY compositions runnable. Bounded target navigation, bounded exploration and confirmed single-block mining now have dedicated Bedrock IPC dispatch paths; mining remains manual/experimental. Crafting, equipment, combat, cooking, smelting, animal interaction, placement, farming and other unsupported primitive families remain blocked.


## Confirmed Bedrock action primitives

The private Android gameplay IPC now has a separate confirmed execution action, `odyssey_execute`, for a narrow allowlist:

- `goto`: a user-supplied world position within 16 blocks; requires a decoded collision-safe route, bounded movement input, and later fresh server-position progress. The gameplay agent stops on stale state, corrections, missing route, or its existing run/time budgets.
- `exploreUntil`: starts the existing bounded exploration agent. It uses decoded walkable terrain and verifies each movement step from later server position updates. It does not import or execute upstream JavaScript conditions; it stops on its bounded budget or safety failure.
- `mineBlock`: starts the existing single-block Bedrock break controller only for a confirmed integer block coordinate within reach, a decoded solid/breakable block, active neutral player-input presence, and no competing movement. A changed server block is recorded as an observation with causality explicitly unverified, not proof that MinePilot mined it.

Android validates the primitive and coordinates before writing the single-command inbox. The bridge validates again and dispatches only the allowlisted executor. Crafting, cooking, smelting, armor equipment/inventory moves, combat, feeding/breeding, item placement, farming and other unsupported primitive families remain blocked. Four tool-selection primitives are supported only for tools already in the hotbar and only after server equipment confirmation. Primitive-level executors do not automatically make a composite skill runnable: dependency orchestration and verified postconditions are still required for each composition.


## Inventory transaction protocol negotiation

The Bedrock bridge now records the `enable_item_stack_net_manager` flag from the authenticated StartGame packet and exposes the negotiated mode as `server_authoritative`, `legacy`, or `unknown`. Missing fields remain unknown; the runtime does not guess which transaction protocol the host expects.

This is a prerequisite for the next inventory-action implementation stage, not an executor. Crafting, equipping, food use, bucket use, and container operations remain blocked. A future transaction controller must use the negotiated protocol, correlate each request with the server's response, and verify the resulting inventory/world state before reporting success.

Protocol references for the pinned Bedrock 1.26.60 / protocol 2225 schema:

- StartGame packet and its inventory-manager negotiation flag: https://mojang.github.io/bedrock-protocol-docs/1.26.60/packets/start-game-packet/
- Item stack request packet: https://mojang.github.io/bedrock-protocol-docs/1.26.60/packets/item-stack-request-packet/
- Item stack response packet: https://mojang.github.io/bedrock-protocol-docs/1.26.60/packets/item-stack-response-packet/


## Bounded tool selection

Four equipment primitives (`equipAxe`, `equipHoe`, `equipPickaxe`, `equipSword`) now have a deliberately narrow implementation: they select a matching tool only when it is already present in the nine-slot hotbar. The hotbar is derived from a complete server inventory snapshot plus subsequent server inventory-slot updates. MinePilot sends the Bedrock `player_hotbar` selection packet and does not report success until a self `mob_equipment` update confirms both the selected slot and the expected item network ID. Missing/stale inventory, absent tools, packet errors, and missing server confirmation fail closed.

This does not move tools from main inventory, equip armor, or make a full equipment skill executable. The separate `equip_items` capability remains hard-blocked; only `hotbar_selection` is experimental. Skill compositions that require additional unsupported capabilities remain blocked.


## Server-authoritative inventory request foundation

MinePilot now has a narrow Bedrock 1.26.60 item-stack request manager. It is enabled only when StartGame explicitly advertises `enable_item_stack_net_manager: true`; legacy or unknown modes cannot send these requests. It correlates one in-flight request at a time with `item_stack_response`, uses the protocol-2225 legacy action IDs, validates every slot/count/recipe identifier, rejects server errors, and times out or cancels on disconnect. Its current action allowlist is intentionally limited to `take`, `place`, `swap`, and `craft_recipe`; destructive drop/destroy and item-use actions are not exposed.

This manager is protocol infrastructure, not yet a skill executor. No ODYSSEY crafting, armor, container, food, or bucket skill is marked ready from the presence of the manager alone. Each future action must add a server-observed slot model, transaction planning, matching response handling, and independent inventory/world postcondition verification.

## Full Bedrock-native skill registry migration

The 183 ODYSSEY compositions are now projected into a MinePilot-owned registry using stable `odyssey_<skill_id>` identifiers. The Android Skills screen groups them by all 16 upstream families and exposes read-only compatibility previews. Each entry preserves its requirements, upstream dependency links, primitive contract mappings, Bedrock API replacement notes, cross-family input/output artifacts and outstanding gaps.

This registry does not enable an ODYSSEY autopilot or import Mineflayer code. Explicit composite dispatch is enabled for the bounded, verified craft/make workflow described below and for individual compositions whose native handler and live prerequisites are already supported. For example, `odyssey_equip_axe_or_craft_one` can dispatch tool selection and complete only after a matching server equipment packet. This does not make the remaining compositions executable: entries without a native handler or verified transitive dependencies remain preview-only or blocked. See [ODYSSEY_BEDROCK_NATIVE_MIGRATION.md](ODYSSEY_BEDROCK_NATIVE_MIGRATION.md) for the full migration map, missing systems and acceptance gates.

## End-to-end execution status

The 183-entry ODYSSEY catalogue is not the same thing as 183 executable Bedrock workflows. The native Bedrock runtime must have a concrete executor for every primitive, a dependency planner, and server-observed postconditions before a composition can be called executable.

The first explicit composite execution path is the **verified crafting workflow** in `scripts/bedrock-odyssey-craft-workflow.cjs`. It is invoked from a separate Run action in the Android Skills UI; preview remains the default action. The workflow:

- accepts only ODYSSEY `craft_*` and `make_*` entries;
- uses the live Bedrock recipe catalogue and a fresh, fully resolved authoritative player-inventory snapshot;
- recursively schedules prerequisite recipes in dependency order, including the log → four matching planks → crafting-table chain when those server recipes and the raw log are already present;
- serializes transactions through the existing Bedrock craft executor, correlating every request ID;
- advances only after both the server craft response and the expected inventory increase/ingredient decrease have been verified;
- stops on missing raw materials, an unsupported recipe, ambiguous recipe identity, stale inventory, a failed acknowledgement, world/dimension change, or user cancellation.

This is a real but intentionally bounded vertical slice. It now connects missing starter wood to the existing Bedrock resource-gather executor: a fresh decoded log/wood/stem/hyphae block from any supported wood family, including stripped variants, inside the 4.5-block interaction radius can be selected; the block-break action must be observed by the server and followed by an authoritative inventory increase before the recipe plan is rebuilt. If no such log is visible, movement/presence is unavailable, or the inventory delta is not verified, the workflow stops without crafting. Wood-variant recipe selection is resolved against the observed log family.

It does **not** yet make all 94 craft-family entries executable: the current recipe normalizer only accepts supported exact-ingredient recipes fitting the player 2×2 grid. It can gather multiple nearby logs as separately verified dependency steps. Exact-name 3×3 recipes are now retained and dispatchable only while a fresh, nearby server-open crafting-table window is verified against the terrain cache; the recipe response and inventory delta are still required. The dependency workflow does not yet autonomously select/move a crafted table into the hotbar, choose a safe placement site, place it, open it and continue as one uninterrupted goal. It also does not navigate to distant trees, smelt/cook, or place arbitrary crafted items as part of a general obtain loop. A skill that cannot be satisfied by the live supported recipe data remains blocked.

The other ODYSSEY families still need their own Bedrock-native end-to-end executors and verifiers. In particular, combat, breeding, fishing, farming, shearing, smelting/cooking, bucket use, vehicle control, broad resource harvesting, armor/offhand equipment and multi-block building must not be advertised as executable until their Bedrock transaction and postcondition paths are implemented and tested. The registry remains 183 entries, but the full 183/183 completion target is still open.

CI tests exercise recursive recipe planning, the 2-step crafting-table chain, request correlation, serial dispatch, verified completion, explicit confirmation and unsupported-family rejection. These automated tests do not replace a live Minecraft Bedrock Android-world test.


## Native execution engine status

MinePilot routes all 183 ODYSSEY composition IDs through one native Bedrock execution planner and dispatcher. A registered handler is not the same as a skill being runnable in every world: each start is preflighted against the authenticated session, current server observations, inventory and recipe data, tool availability, and any action-specific arguments.

The concrete handlers cover the bounded crafting workflow for craft/make entries, server-confirmed hotbar selection for axe/hoe/pickaxe/sword acquisition entries, one-block cobblestone gathering for cobblestone mining/collection entries, and one-block wood gathering for mine_wood_log. The dispatcher exposes 104 catalog entries with a concrete handler registered; the remaining 79 currently have no native executor. A separate dependency scheduler now sequences supported prerequisites from the catalog graph and verifies each child result before advancing. Live plans can still be blocked by missing prerequisites or unavailable server data.

Combat, animal feeding/breeding, fishing, cooking, smelting, farming, shearing, vehicles, water/bucket use, armor/shield equipment, generic collection, and multi-block construction remain fail-closed until their Bedrock transactions and verifiable postconditions are implemented. A registered handler does not certify real Android gameplay; test in a Bedrock friend-world before treating a skill as operational.


## Dependency-aware gameplay engine

The new \`scripts/bedrock-odyssey-dependency-engine.cjs\` turns the catalog's directed dependency graph into a bounded, sequential Bedrock workflow. It validates missing nodes/cycles, resolves current inventory/equipment postconditions before scheduling, preserves per-step quantities for the wooden/stone starter progression, and starts one Bedrock-native child executor at a time. It replans the next child against fresh world and inventory evidence after every verified result. A completed child is not counted as satisfying a prerequisite until its expected output quantity is visible in the authoritative inventory or its server-confirmed hotbar state.

The supported starter preparation chain now has a native \`mine_wood_log\` transaction: it selects a fresh, reachable wood-family block, pins the selected variant across repeated gathers, and only completes after the server block change plus matching inventory increase. Wood-family matching is suffix-based for vanilla log/wood/stem/hyphae names rather than hard-coded to oak or a fixed species list. Stripped logs normalize to their corresponding wood family for plank target resolution.

For \`craft_wooden_pickaxe\`, the scheduler knows the starter material budget: three logs, nine planks, two sticks and one crafting table. It can gather/craft supported prerequisites in dependency order, then re-check the goal. Because the current recipe normalizer still rejects 3×3 player-external recipes and there is no verified placed-table crafting-session executor, it must stop as \`blocked\` at the wooden-pickaxe goal rather than claim completion. The same principle applies to stone progression: it prepares only prerequisites with real executors and reports the first unsupported step.

The scheduler is sequential, bounded to the 183-node catalog, has a 3-minute workflow budget and at most eight attempts per dependency step. It stops on session loss, stale/unavailable evidence, missing executors, action failure or cancellation. It does not interpret upstream JavaScript, run parallel destructive actions, infer missing blocks, or retry an action whose result was not verified. Current registered-handler coverage rises by one for \`mine_wood_log\`; the dependency scheduler itself does not turn unsupported catalog compositions into executors.

A preview is non-mutating. Run requires explicit confirmation. A goal may finish \`blocked\` after supported dependencies have been prepared; that is an honest partial result, not a successful completion. Live Android Bedrock-world validation is still required.


### Crafting-table placement and 3x3 pickaxe handoff

The dependency scheduler now prepares a crafted crafting table automatically for the wooden-pickaxe goal when required materials are present. It uses a server-acknowledged inventory transfer into an empty hotbar slot when needed, server-confirmed held-item selection, fresh solid-support/air-cell discovery, verified survival placement, and a server-confirmed crafting-table window before continuing. A full hotbar, stale or incomplete terrain, unsupported mode, out-of-reach placement, or any missing acknowledgement blocks safely. This is a nearby bounded setup flow, not distant pathfinding or automatic hotbar rearrangement.
