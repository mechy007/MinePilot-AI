'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  bedrockNativeSkillCatalog, evaluateBedrockSkill, executeBedrockNativeObservation, startBedrockNativeSkill
} = require('./bedrock-native-skill-system.cjs');

function fixture() {
  const world = {
    closed: false, spawned: true, position: { x: 8.5, y: 64, z: 10.5 }, dimension: 0,
    positionUsable: () => true, commandsEnabled: true, permissionLevel: 'operator',
    playerGameMode: 'survival', itemStackNetManager: true,
    survivalPlacement: { start() { return { status: 'accepted' }; } },
    lastServerPositionAt: 1000, lastWorldAt: 1000, receivedChunks: new Map([['0:0:0', 1000]]),
    terrain: {
      snapshot: () => ({ decodedSections: 1, registryEntries: 3 }),
      blockId: (_d, x, y, z) => x === 8 && y === 64 && z === 10 ? 7 : null,
      blockName: (_d, x, y, z) => x === 8 && y === 64 && z === 10 ? 'minecraft:stone' : null,
      kind: (_d, x, y, z) => x === 8 && y === 64 && z === 10 ? 'solid' : null,
      blockObservation: (_d, x, y, z) => x === 8 && y === 64 && z === 10
        ? { known: true, runtimeId: 7, observedAt: 1000, ageMs: 0, fresh: true, name: 'minecraft:stone' }
        : x === 9 && y === 61 && z === 10
          ? { known: true, runtimeId: 7, observedAt: 1000, ageMs: 0, fresh: true, name: 'minecraft:stone' }
          : x === 9 && (y === 62 || y === 63) && z === 10
            ? { known: true, runtimeId: 0, observedAt: 1000, ageMs: 0, fresh: true, name: 'minecraft:air' } : null,
      tile: (_d, x, y, z) => x === 9 && y === 62 && z === 10 ? 'walkable' : 'unknown'
    },
    layerThree: { inventoryItems: () => ({ known: true, observedAt: 1000, counts: {
      'minecraft:oak_log': 4, 'minecraft:stripped_oak_log': 2,
      'minecraft:oak_planks': 12, 'minecraft:birch_planks': 3
    } }) },
    lifeSenses: {}, intelligence: {}, clock: () => 1000,
    inventoryLedger: { playerInventory: () => ({
      known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true, unresolvedItemCount: 0,
      observedAt: 1000, revision: 12, generation: 1, items: []
    }) }
  };
  const manifest = {
    worldReady: true, localNavigationReady: true,
    skills: [
      { name: 'follow_player', state: 'experimental', reason: 'selected_player' },
      { name: 'return_home', state: 'experimental', reason: 'marked_home' },
      { name: 'collect_observed_drops', state: 'experimental', reason: 'observed_drop' },
      { name: 'hotbar_selection', state: 'experimental', reason: 'fresh_hotbar' },
      { name: 'mine', state: 'manual_experimental', reason: 'single_block' }
    ]
  };
  return { world, manifest };
}

test('catalog is explicitly Bedrock-native and never advertises Java runtime execution', () => {
  const { world, manifest } = fixture();
  const catalog = bedrockNativeSkillCatalog(world, manifest);
  assert.equal(catalog.edition, 'minecraft_bedrock');
  assert.equal(catalog.source, 'minepilot_native');
  assert.equal(catalog.policy.javaEditionRuntime, false);
  assert.equal(catalog.policy.mineflayerRuntime, false);
  assert.ok(catalog.skills.length >= 10);
  assert.equal(catalog.odyssey.total, 183);
  assert.equal(catalog.odyssey.catalogIncludedInStatus, false);
  assert.equal(Object.hasOwn(catalog.odyssey, 'skills'), false);
  assert.equal(catalog.odyssey.crossConnectedSkillCount, 183);
  assert.equal(catalog.odyssey.executableCount, 0);
  assert.equal(catalog.odyssey.policy.externalOdysseyAutopilot, false);
  assert.equal(catalog.skills.find(skill => skill.id === 'place_single_block').status, 'manual_experimental');
  assert.ok(catalog.skills.every(skill => skill.edition === 'bedrock'));
  assert.equal(catalog.progression.liveWorldConnected, true);
  assert.equal(catalog.progression.navigationReady, true);
  const disconnected = bedrockNativeSkillCatalog(world, { ...manifest, worldReady: false, localNavigationReady: false });
  assert.equal(disconnected.progression.liveWorldConnected, false);
  assert.equal(disconnected.progression.navigationReady, false);
  assert.equal(catalog.roadmap.find(skill => skill.id === 'craft_items').status, 'partial');
  const partialRoadmap = new Set(['container_open', 'container_transfer', 'eat_food', 'place_blocks', 'smelt_cook']);
  assert.ok(catalog.roadmap.filter(skill => partialRoadmap.has(skill.id))
    .every(skill => skill.status === 'partial'));
  assert.ok(catalog.roadmap.filter(skill => skill.id !== 'craft_items' && !partialRoadmap.has(skill.id))
    .every(skill => skill.status === 'unsupported'));
});

test('catalog fails individual skills closed when optional Bedrock readiness adapters throw', () => {
  const { world, manifest } = fixture();
  world.inventoryLedger.playerInventory = () => { throw new Error('inventory adapter failure'); };
  const catalog = bedrockNativeSkillCatalog(world, manifest);
  const progression = catalog.skills.find(skill => skill.id === 'plan_resource_progression');
  assert.equal(progression.status, 'blocked');
  assert.equal(progression.reason, 'skill_readiness_evaluation_failed');
  assert.ok(catalog.skills.some(skill => skill.id === 'inspect_world' && skill.status === 'ready'));
});

test('world and inventory inspection require live Bedrock evidence', () => {
  const { world, manifest } = fixture();
  assert.equal(evaluateBedrockSkill({ id: 'inspect_world' }, world, manifest).status, 'ready');
  assert.equal(evaluateBedrockSkill({ id: 'inspect_inventory' }, world, manifest).status, 'ready');
  world.inventoryLedger.playerInventory = () => ({ known: true, fresh: false });
  assert.equal(evaluateBedrockSkill({ id: 'inspect_inventory' }, world, manifest).status, 'blocked');
  assert.equal(evaluateBedrockSkill({ id: 'inspect_world' }, world, { worldReady: false }).status, 'blocked');
});

test('navigation skills require Bedrock navigation, perception and intelligence', () => {
  const { world, manifest } = fixture();
  const skill = { id: 'safe_exploration', mode: 'bounded_agent', requires: ['explore'] };
  assert.equal(evaluateBedrockSkill(skill, world, manifest).status, 'experimental');
  world.intelligence = null;
  assert.equal(evaluateBedrockSkill(skill, world, manifest).reason, 'perception_or_intelligence_unavailable');
  manifest.localNavigationReady = false;
  assert.equal(evaluateBedrockSkill(skill, world, manifest).status, 'blocked');
});

test('follow, home and drop skills depend on the matching live Bedrock capability', () => {
  const { world, manifest } = fixture();
  for (const [id, name] of [
    ['follow_player', 'follow_player'],
    ['return_home', 'return_home'],
    ['retrieve_observed_drop', 'collect_observed_drops']
  ]) {
    const definition = require('./bedrock-native-skill-system.cjs').DEFINITIONS.find(item => item.id === id);
    assert.equal(evaluateBedrockSkill(definition, world, manifest).status, 'experimental');
    const altered = { ...manifest, skills: manifest.skills.filter(item => item.name !== name) };
    assert.equal(evaluateBedrockSkill(definition, world, altered).status, 'blocked');
  }
});

test('native composite dispatch maps only to existing Bedrock learning tasks and requires confirmation', () => {
  const { world, manifest } = fixture();
  let received = null;
  const engine = { start: (...args) => { received = args; return { status: 'accepted' }; } };
  assert.equal(startBedrockNativeSkill(world, manifest, engine, 'safe_exploration').reason, 'confirmation_required');
  assert.equal(startBedrockNativeSkill(world, manifest, engine, 'safe_exploration', { confirmed: true }).status, 'accepted');
  assert.equal(received[2], 'safe_exploration');
  assert.equal(received[3].confirmed, true);
  assert.ok(world.skillCoordinator.events.some(event=>event.type==='skill.started'));
});

test('read-only and experimental skills cannot be routed through composite task dispatch', () => {
  const { world, manifest } = fixture();
  const engine = { start: () => { throw new Error('must not dispatch'); } };
  assert.equal(startBedrockNativeSkill(world, manifest, engine, 'inspect_world', { confirmed: true }).reason,
    'read_only_skill_does_not_start_gameplay_task');
  assert.equal(startBedrockNativeSkill(world, manifest, engine, 'mine_single_block', { confirmed: true }).reason,
    'manual_experimental_executor_requires_dedicated_action_path');
  assert.equal(startBedrockNativeSkill(world, manifest, engine, 'place_single_block', { confirmed: true }).reason,
    'manual_experimental_executor_requires_dedicated_action_path');
  assert.equal(startBedrockNativeSkill(world, manifest, engine, 'unknown_skill', { confirmed: true }).reason,
    'unknown_bedrock_native_skill');
});


test('single-block placement uses the dedicated Bedrock survival ItemUse executor', () => {
  const { world, manifest } = fixture();
  const definition = require('./bedrock-native-skill-system.cjs').DEFINITIONS
    .find(item => item.id === 'place_single_block');
  world.playerGameMode = 'survival';
  world.itemStackNetManager = true;
  world.survivalPlacement = { start() { return { status: 'accepted' }; } };
  assert.equal(evaluateBedrockSkill(definition, world, manifest).status, 'manual_experimental');
  world.permissionLevel = 'member';
  world.commandsEnabled = false;
  assert.equal(evaluateBedrockSkill(definition, world, manifest).status, 'manual_experimental',
    'survival item-use placement must not depend on operator commands');
  world.playerGameMode = 'creative';
  assert.equal(evaluateBedrockSkill(definition, world, manifest).reason, 'survival_game_mode_required');
  world.playerGameMode = 'survival';
  world.itemStackNetManager = false;
  assert.equal(evaluateBedrockSkill(definition, world, manifest).reason,
    'server_authoritative_inventory_not_negotiated');
  world.itemStackNetManager = true;
  world.survivalPlacement = null;
  assert.equal(evaluateBedrockSkill(definition, world, manifest).reason,
    'survival_placement_executor_unavailable');
  world.survivalPlacement = { start() { return { status: 'accepted' }; } };
  world.positionUsable = () => false;
  assert.equal(evaluateBedrockSkill(definition, world, manifest).reason,
    'fresh_server_position_required');
});

test('recipe crafting is experimental only when the live Bedrock craft capability is advertised', () => {
  const { world, manifest } = fixture();
  const definition = require('./bedrock-native-skill-system.cjs').DEFINITIONS
    .find(item => item.id === 'craft_recipe');
  assert.equal(evaluateBedrockSkill(definition, world, manifest).status, 'blocked');
  manifest.skills.push({ name: 'craft', state: 'manual_experimental', reason: 'server_recipe_catalog' });
  assert.equal(evaluateBedrockSkill(definition, world, manifest).status, 'manual_experimental');
  const engine = { start: () => { throw new Error('crafting must use the dedicated Bedrock transaction executor'); } };
  assert.equal(startBedrockNativeSkill(world, manifest, engine, 'craft_recipe', { confirmed: true }).reason,
    'manual_experimental_executor_requires_dedicated_action_path');
});


test('inventory count observation readiness blocks malformed server count maps', () => {
  const { world, manifest } = fixture();
  const definition = require('./bedrock-native-skill-system.cjs').DEFINITIONS
    .find(item => item.id === 'count_logs');
  for (const counts of [null, [], new Map(), { 'minecraft:oak_log': -1 }, { invalid: 2 }]) {
    world.layerThree.inventoryItems = () => ({ known: true, observedAt: 1000, counts });
    assert.equal(evaluateBedrockSkill(definition, world, manifest).status, 'blocked');
  }
  world.layerThree.inventoryItems = () => ({ known: true, observedAt: 1000, counts: {} });
  assert.equal(evaluateBedrockSkill(definition, world, manifest).status, 'ready');
});

test('inventory observation readiness fails closed when the Bedrock adapter throws', () => {
  const { world, manifest } = fixture();
  const definition = require('./bedrock-native-skill-system.cjs').DEFINITIONS
    .find(item => item.id === 'count_logs');
  const throwingSnapshot = { get known() { throw new Error('adapter failure'); } };
  const cases = [
    () => { throw new Error('adapter failure'); },
    () => throwingSnapshot,
    () => ({ known: true, observedAt: 1000, get counts() { throw new Error('adapter failure'); } }),
    () => ({ known: true, observedAt: 1000,
      counts: new Proxy({}, { ownKeys() { throw new Error('adapter failure'); } }) })
  ];
  for (const inventoryItems of cases) {
    world.layerThree.inventoryItems = inventoryItems;
    const result = evaluateBedrockSkill(definition, world, manifest);
    assert.deepEqual(result, { status: 'blocked', reason: 'fresh_server_inventory_required', canStart: false });
  }
});

test('five Level 1 read-only observations are advertised only with their live Bedrock prerequisites', () => {
  const { world, manifest } = fixture();
  const expected = [
    ['inspect_block_above', 'checkBlockAbove'],
    ['inspect_blocks_around', 'checkBlocksAround'],
    ['find_safe_position', 'findSuitablePosition'],
    ['count_logs', 'getLogsCount'],
    ['count_planks', 'getPlanksCount']
  ];
  for (const [id, primitive] of expected) {
    const definition = require('./bedrock-native-skill-system.cjs').DEFINITIONS.find(item => item.id === id);
    assert.equal(definition.observationPrimitive, primitive);
    assert.equal(evaluateBedrockSkill(definition, world, manifest).status, 'ready', id);
    assert.equal(definition.mode, 'read_only');
  }
  world.positionUsable = () => false;
  assert.equal(evaluateBedrockSkill(
    require('./bedrock-native-skill-system.cjs').DEFINITIONS.find(item => item.id === 'inspect_blocks_around'),
    world, manifest).reason, 'fresh_position_and_chunk_observation_required');
});

test('Level 1 observation skills execute only their existing read-only Bedrock primitives', () => {
  const { world } = fixture();
  const above = executeBedrockNativeObservation(world, 'inspect_block_above', {
    position: { x: 8, y: 63, z: 10 }
  });
  assert.equal(above.status, 'ok');
  assert.equal(above.result.name, 'minecraft:stone');
  assert.equal(above.readOnly, true);
  assert.equal(above.executed, false);

  const nearby = executeBedrockNativeObservation(world, 'inspect_blocks_around');
  assert.equal(nearby.status, 'ok');
  assert.equal(nearby.result.blocks.length, 1);
  assert.equal(nearby.result.unknownCellsOmitted, true);

  const safe = executeBedrockNativeObservation(world, 'find_safe_position');
  assert.equal(safe.status, 'ok');
  assert.deepEqual(safe.result.position, { x: 9.5, y: 62, z: 10.5 });
  assert.equal(safe.result.unknownCellsTreatedAsUnsafe, true);

  assert.equal(executeBedrockNativeObservation(world, 'count_logs').result, 6);
  assert.equal(executeBedrockNativeObservation(world, 'count_planks').result, 15);
  assert.equal(executeBedrockNativeObservation(world, 'safe_exploration').reason,
    'skill_is_not_a_read_only_observation');
});


test('recipe guide is a read-only Bedrock skill and returns curated recipe information', () => {
  const definition = require('./bedrock-native-skill-system.cjs').DEFINITIONS.find(item => item.id === 'recipe_guide');
  const { world } = fixture();
  assert.equal(evaluateBedrockSkill(definition, world, { worldReady: true }).status, 'ready');
  const result = executeBedrockNativeObservation({
    recipeCatalog: { snapshot: () => ({ guide: [
      { id: 'stone_pickaxe', result: 'stone pickaxe', layout: ['CCC', '.S.', '.S.'] }
    ] }) }
  }, 'recipe_guide');
  assert.equal(result.status, 'ok');
  assert.equal(result.readOnly, true);
  assert.equal(result.executed, false);
  assert.equal(result.guide[0].id, 'stone_pickaxe');
});

test('wood and stone gathering skills require explicit confirmation and remain bounded', () => {
  const { world, manifest } = fixture();
  const defs = require('./bedrock-native-skill-system.cjs').DEFINITIONS;
  for (const id of ['wood_gathering', 'stone_gathering']) {
    const definition = defs.find(item => item.id === id);
    assert.equal(definition.mode, 'manual_experimental');
    assert.equal(evaluateBedrockSkill(definition, world, manifest).status, 'manual_experimental');
    assert.equal(startBedrockNativeSkill(world, manifest, null, id, { confirmed: false }).reason,
      'confirmation_required');
  }
});

test('crafting-table setup skill requires fresh server inventory and all placement/open executors', () => {
  const { world, manifest } = fixture();
  const definition = require('./bedrock-native-skill-system.cjs').DEFINITIONS
    .find(item => item.id === 'setup_crafting_table');
  assert.ok(definition);
  const catalogSkill = bedrockNativeSkillCatalog(world, manifest).skills
    .find(item => item.id === 'setup_crafting_table');
  assert.equal(catalogSkill.progression.id, 'crafting_table_setup');
  assert.equal(catalogSkill.progression.level, 2);
  world.spawned = true;
  world.positionUsable = () => true;
  world.playerGameMode = 'survival';
  world.itemStackNetManager = true;
  world.gameplayTransactions = { startTransfer() {} };
  world.survivalPlacement = { start() {} };
  world.containerOpenExecutor = { start() {} };
  world.inventoryLedger = { playerInventory: () => ({ known: true, fresh: true,
    fullSnapshotFresh: true, registryKnown: true, unresolvedItemCount: 0, slotCount: 36,
    observedAt: 1000, items: [{ slot: 12, itemName: 'minecraft:crafting_table', count: 1 }] }) };
  assert.equal(evaluateBedrockSkill(definition, world, manifest).status, 'manual_experimental');
  world.inventoryLedger.playerInventory = () => ({ known: true, fresh: true,
    fullSnapshotFresh: true, registryKnown: true, unresolvedItemCount: 0, slotCount: 36,
    observedAt: 1000, items: [] });
  assert.equal(evaluateBedrockSkill(definition, world, manifest).reason,
    'server_observed_crafting_table_required');
  world.playerGameMode = 'creative';
  assert.equal(evaluateBedrockSkill(definition, world, manifest).reason, 'survival_game_mode_required');
});

test('resource progression is a read-only cross-skill plan and blocks mining until the crafting-table pickaxe chain exists', () =>
 {
  const { world, manifest } = fixture();
  const definition = require('./bedrock-native-skill-system.cjs').DEFINITIONS
    .find(item => item.id === 'plan_resource_progression');
  assert.equal(definition.mode, 'read_only');
  assert.equal(evaluateBedrockSkill(definition, world, manifest).status, 'ready');
  const result = executeBedrockNativeObservation(world, 'plan_resource_progression', {
    goalId: 'mine_cobblestone'
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.executable, false);
  assert.ok(result.steps.some(item => item.type === 'craft_crafting_table'));
  assert.ok(result.steps.some(item => item.type === 'craft_wooden_pickaxe'));
  assert.equal(world.skillCoordinator.read('resource.progression').status, 'ok');
  assert.ok(world.skillCoordinator.events.some(event => event.type === 'skill.progression.planned'));
});
