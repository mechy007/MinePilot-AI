# Bedrock resource gathering and recipe knowledge

## Resource gathering

MinePilot exposes two bounded Bedrock skills:

- `wood_gathering`: one explicitly selected log, wood, stem or hyphae block from the supported vanilla wood families.
- `stone_gathering`: one explicitly selected stone-family block (stone, deepslate, cobblestone, cobbled deepslate, granite, diorite, andesite or tuff).

The Android Skills screen asks for integer world coordinates. The target must already be present in decoded terrain, be within the existing block-break reach, and pass the existing world/session/movement-presence checks. MinePilot does not scan and mine a whole forest, tunnel or quarry.

Stone gathering requires a server-confirmed pickaxe selection. If a fresh hotbar snapshot contains a pickaxe, MinePilot requests its selection and waits for Bedrock equipment confirmation; the user retries the gather action after that confirmation. Wood can be mined by hand; an axe is recommended.

A gather attempt starts the existing single-block breaker on the existing PlayerAuthInput tick stream. It does not create a second movement/tick stream. The skill reports `collected` only when both:
1. Bedrock reports a block update at the exact target coordinate, and
2. a newer, fresh, fully resolved authoritative inventory snapshot shows an increase in an expected drop item.

For ordinary stone, cobblestone is expected; with Silk Touch, stone may be expected. Deepslate similarly accepts cobbled deepslate or deepslate. If the block changes but inventory does not increase within the bounded wait, the result is incomplete, not successful. A block update plus inventory increase is correlated evidence, not proof that this exact block caused the pickup if other players or drops are active nearby.

Only one block is mined per request. Bulk mining, autonomous target selection, tunnel excavation, ore mining, tree-felling chains and resource collection missions remain out of scope until their safety, navigation, tool durability, drop pickup and postcondition handling are implemented and tested.

## Recipe knowledge

The read-only `recipe_guide` skill returns:
- curated common Bedrock wood and stone recipes, including layouts and crafting station requirements;
- server-observed exact recipes from the live Bedrock `crafting_data` and item registry when available.

The curated guide includes:
- 1 matching log/stem/hyphae -> 4 matching planks;
- 2 planks vertically -> 4 sticks;
- 4 planks in a 2x2 square -> crafting table;
- wooden pickaxe: 3 planks across the top, 2 sticks down the centre;
- stone pickaxe: 3 cobblestone across the top, 2 sticks down the centre;
- furnace: 8 cobblestone in a ring;
- chest: 8 planks in a ring;
- 1 coal/charcoal above 1 stick -> 4 torches;
- cobblestone + fuel in a furnace -> stone.

Recipe knowledge is not a claim that every recipe can currently be executed. Existing crafting dispatch remains limited to server-observed, exact-name, supported recipes fitting the player's 2x2 grid. 3x3 crafting-table recipes and furnace smelting are displayed as information only. No recipe is guessed from tags, variants or unverified data.

## Verification requirements

- Fresh authenticated Bedrock session and server position.
- Decoded terrain registry and exact target block name.
- Existing block-break controller and server block-change observation.
- Fresh, resolved inventory baseline and newer inventory delta.
- Pickaxe selection confirmation for stone gathering.
- User confirmation for every one-block gather request.
- One movement owner; manual movement and safety holds continue to preempt or stop the action.
