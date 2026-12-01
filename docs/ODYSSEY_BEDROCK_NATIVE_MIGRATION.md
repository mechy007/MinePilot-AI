# ODYSSEY to MinePilot Bedrock-native migration

## Scope and ownership

MinePilot now projects all 183 ODYSSEY compositional skill definitions into its own Bedrock-native registry. Each entry uses the stable **odyssey_<upstream_id>** identifier and retains the original ID, category, description, primitive requirements, source API requirements and dependency list.

The registry is a migration and compatibility layer, not an execution unlock. It does not import upstream JavaScript, launch Mineflayer, run an ODYSSEY autopilot, or execute generated code. The Android Skills screen groups all 183 entries by their 16 source families and offers a read-only Bedrock compatibility preview.

The **odyssey_native_skill_catalog.json** Android asset is a presentation catalogue. The runtime registry is built from **bedrock-odyssey-skill-catalog.json** and **bedrock-odyssey-native-integration.cjs**; the asset is never trusted as an execution authority.

## Family migration and cross-connections

The 16 families have explicit input/output contracts:

- **breed** consumes inventory, animal observations and safety state; publishes breeding and product evidence.
- **catch** consumes rod, water, route and safety evidence; publishes verified fish inventory.
- **collect** consumes block/entity observations, routes, inventory baselines and tools; publishes resource deltas.
- **cook** consumes raw food and furnace/fuel state; publishes cooked-food inventory evidence.
- **craft** consumes Bedrock recipe data, ingredients and station state; publishes crafted outputs and equipment/material availability.
- **deposit** consumes inventory and container state; publishes transfer receipts and capacity changes.
- **equip** consumes inventory and durability evidence; publishes confirmed equipment state.
- **hoe** consumes hoe, soil and safe-position evidence; publishes farmland state.
- **kill** consumes target, threat, weapon, health and route evidence; publishes defeat and loot evidence.
- **make** consumes ingredients and Bedrock recipe data; publishes food/item output evidence.
- **mine** consumes target block, dimension, reachability, tool tier and inventory baseline; publishes block and inventory deltas.
- **place** consumes item stack, target cell and support-face evidence; publishes server-observed block placement.
- **plant** consumes seeds and farmland/crop observations; publishes crop-state evidence.
- **shear** consumes shears and sheep observations; publishes wool inventory delta.
- **smelt** consumes input, fuel and furnace slots; publishes output inventory/container delta.
- **takeAndMove** consumes vehicle, rail/terrain and route observations; publishes vehicle and position state.

Each composition also retains its original skill dependencies, translated to native **odyssey_<id>** links. Cross-family contracts describe the shared artifacts that skills consume and publish. They do not, by themselves, authorize actions.

## Bedrock API and primitive replacement

The source API surface is mapped to MinePilot-owned contracts:

| ODYSSEY API | MinePilot Bedrock replacement | Current status |
|---|---|---|
| inventory | Bedrock inventory ledger plus server-acknowledged transfer, drop, food-use and equipment stack transactions | Partial; fresh slot postconditions are verified; world pickup remains a separate observed-entity workflow |
| world_query | Decoded Bedrock terrain/entity observations | Partial; unknown/stale data rejected |
| pathfinder | Existing bounded gameplay agent and shared navigation | Experimental; server-position verified |
| equip | Server-confirmed hotbar selection plus armor/offhand slot transactions | Partial; four hotbar tools and verified armor/offhand moves/swaps supported |
| place_block | Guarded Bedrock block-placement path | Partial; single operator-only path, not survival placement |
| item_use | Bedrock item-use transaction | Blocked pending host acknowledgement and postconditions |

All 20 source primitive names have explicit MinePilot action contracts. Current read-only observation and bounded navigation paths reuse the authenticated Bedrock session. Mining remains limited/experimental. Exact 2x2 crafting and exact 3x3 recipes behind a server-observed crafting-table window now use the same acknowledged Bedrock recipe transaction and inventory verifier. Table placement/opening have separate guarded executors; the dependency workflow does not yet automatically select/move a crafted table into the hotbar, choose a placement site, place it and open it as one uninterrupted goal.

## Safety and dispatch policy

- No ODYSSEY upstream executable source or Mineflayer dependency is packaged.
- The external ODYSSEY autopilot is not enabled or invoked.
- The native registry and app use **odyssey_<id>** identifiers. Preview requests return a dependency/capability plan only.
- The composition plan's executable and dispatchAllowed flags remain false until a native composition executor and every required action verifier are present.
- Unsupported capability families fail closed even if a caller supplies a ready value.
- One Bedrock action owner must arbitrate manual movement, navigation and gameplay tasks.
- Stale, unknown, cross-dimension or incomplete evidence cannot satisfy preconditions or postconditions.

## Current best candidates

These four catalog entries have the smallest direct gap from the current Bedrock capability model:

- **mine_wood_log**
- **mine_cobblestone**
- **mine_coal_ore**
- **mine_five_coal_ores**

They still depend on experimental mining/navigation and authoritative inventory verification. None is represented as end-to-end executable by this migration layer.

## Gaps that still require actual executors

1. **Mining and gathering:** bounded target discovery over decoded loaded chunks, quantity missions, capacity checks, post-break inventory verification and cancellation/reselection.
2. **Equipment:** armor/offhand moves and swaps now use server-issued stack IDs, a correlated stack response and fresh postconditions for both slots. Remaining work: complete tool-tier checks, durability planning, replacement reservations and broader live-device protocol coverage.
3. **Crafting:** exact-name 2x2 and 3x3 recipe transactions are supported when the live crafting-table session gate is satisfied. Remaining work: automatic table-item hotbar preparation, safe placement-site selection, place→open orchestration, recipe ingredient reservation, and end-to-end restart/recovery.
4. **Furnace and cooking:** container lifecycle, fuel accounting, asynchronous smelting/cooking and exact output verification.
5. **Item use and buckets:** one-shot request/acknowledgement handling, target/range checks and server-confirmed item/world/vitals changes.
6. **Combat and Guardian:** fresh hostile classification, target ownership/range, weapon/shield choice, authoritative hit/defeat evidence, retreat and owner-rejoin policies.
7. **Placement and building:** survival-mode item placement, support-face checks, blueprint dependency ordering, material reservations and resumable block verification.
8. **Farming and animals:** tilling, crop lifecycle, breeding, feeding, shearing and animal-product verification.
9. **Fishing:** rod use, water/line state, catch event and inventory verification.
10. **Storage:** container open/close, protected-item rules, transactional transfers, sorting and capacity forecasting.
11. **Vehicles and advanced navigation:** vehicle state, safe boarding/dismount, dimension-aware route planning, ladders, fluids and fall-risk recovery.
12. **World memory and specialist work:** persistent dimension-scoped maps, structures/biomes, redstone, trading, enchanting and brewing where supported by the Bedrock host.

## Acceptance gate for marking a skill usable

A skill can move from registered/preview-only to executable only when all of these are true:

1. Every primitive and transitive dependency has a concrete Bedrock executor.
2. Its action uses the existing authenticated client and single action-owner lease.
3. Preflight checks fresh dimension-scoped world, inventory, entity and tool evidence.
4. Every request is bounded, correlated, idempotent where possible, and cancellable with safe input release.
5. The relevant Bedrock protocol response and a separate server-observed world/inventory/equipment/vitals postcondition are verified.
6. Deterministic unit/contract tests cover success, stale evidence, rejection, timeout, interruption, reconnect and duplicate events.
7. The skill passes live Android Minecraft Bedrock private-world acceptance tests.

Until these gates pass, the app may show the skill and its compatibility report, but it must continue to label its gameplay action as blocked or preview-only.


## Verified 3x3 crafting-table recipe gate

The recipe catalogue now retains exact-name, single-output shaped recipes up to 3×3 and shapeless recipes up to nine ingredient entries. Each normalized recipe records its grid size and whether it requires a crafting table. The dispatcher refuses 3×3 recipes unless the same authenticated world has a fresh, nearby server-open window of crafting-table type and the terrain cache still identifies that exact position as a crafting table. Closing the server window, changing dimension, moving out of reach, or letting the block observation go stale closes the gate.

Once the gate is satisfied, the existing Bedrock craft_recipe item-stack request path is reused. It still requires the server's item_stack_response acknowledgement and an authoritative inventory revision showing the exact output increase and ingredient decreases. A packet send or open-window event alone never marks a recipe complete.

The existing survival placement and container-open executors provide individually verified primitives for placing and opening a table. The dependency scheduler does not yet autonomously perform the complete table preparation sequence (finding a safe support/air cell, ensuring the table is in a hotbar slot, placing it, opening it, then crafting). Therefore a wooden-pickaxe goal still stops safely until that verified session exists; this is an explicit remaining integration task, not a claimed end-to-end completion.


## Automated crafting-table setup in the dependency workflow

The wooden-pickaxe dependency path now invokes a bounded table-setup subworkflow after the table recipe is satisfied and before the 3x3 pickaxe recipe is dispatched. It requires a fresh, fully resolved 36-slot player inventory and a crafting-table stack. If the stack is outside the hotbar, it moves one item to a server-observed empty hotbar slot using the existing item-stack transfer transaction and waits for both the matching server acknowledgement and exact source/destination slot postconditions. It selects the table and waits for the matching server equipment packet, then searches only fresh nearby terrain for a solid support block with an observed air cell above it. The existing survival placement executor must verify the exact crafting-table block update and one-item inventory decrement. Finally, the existing container-open executor must receive a matching server window-open event; the terrain cache must still identify that position as a crafting table and the player must remain in reach. Only then does the dependency scheduler continue to the 3x3 wooden-pickaxe recipe.

The setup is bounded to a 45-second deadline and is cancellable with the parent dependency workflow or world-session shutdown. It can also free a full hotbar by moving a non-selected occupied hotbar stack into a server-observed empty main-inventory slot, then moving the table into the freed hotbar slot. It never drops items or displaces the currently selected slot. It fails closed if no safe non-selected slot or empty main-inventory slot exists, if selection state is unknown, if no fresh safe placement site exists, or if mode, inventory, terrain, session or server acknowledgement checks fail. It does not navigate to a distant placement site or recover automatically from a failed placement; those cases report a blocker.


## Server-verified inventory drop transaction

The shared inventory transaction suite exposes an explicit-confirmation `dropItem` primitive. It accepts only a fresh, resolved 36-slot player inventory, the exact server-issued source stack ID, and a bounded item count. The request uses Bedrock's `drop` stack action with random dropping disabled. A matching `item_stack_response` is necessary but not sufficient: the executor also requires a newer fresh server slot revision with the exact expected source-stack decrement (or an authoritative empty slot).

The common transaction dispatcher serializes the operation with inventory/equipment work, records attempts and safe retries, and retries only a known-not-sent busy request after rechecking the original slot preconditions. A timeout, rejection, session loss or ambiguous result is never blindly retried because dropping is non-idempotent. The receipt reports the server response and inventory postcondition separately. This confirms the inventory drop transaction; it does not claim that a later world pickup or entity interaction has occurred.
