'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  VERSION, normalize, sourceId, resolveAddonCommand, buildAddonCommandCompatibility
} = require('./bedrock-addon-command-compatibility.cjs');

const manifest = { nativeSkillLibrary: { skills: [
  { id: 'follow_player', status: 'experimental', reason: 'selected_player_target', canStart: true },
  { id: 'safe_exploration', status: 'experimental', reason: 'verified_terrain', canStart: true },
  { id: 'survival_patrol', status: 'experimental', reason: 'survival_ready', canStart: true },
  { id: 'guardian_companion', status: 'blocked', reason: 'mark_home_first', canStart: false },
  { id: 'wood_gathering', status: 'manual_experimental', reason: 'explicit_block_target', canStart: true },
  { id: 'stone_gathering', status: 'manual_experimental', reason: 'verified_pickaxe_required', canStart: false },
  { id: 'retrieve_observed_drop', status: 'experimental', reason: 'drop_required', canStart: true },
  { id: 'return_home', status: 'blocked', reason: 'mark_home_first', canStart: false },
  { id: 'scout_and_return', status: 'blocked', reason: 'mark_home_first', canStart: false },
  { id: 'escort_and_return', status: 'blocked', reason: 'select_player_first', canStart: false },
  { id: 'recipe_guide', status: 'ready', reason: 'curated_guide', canStart: true },
  { id: 'count_logs', status: 'ready', reason: 'fresh_inventory', canStart: true },
  { id: 'count_planks', status: 'ready', reason: 'fresh_inventory', canStart: true },
  { id: 'plan_resource_progression', status: 'ready', reason: 'fresh_inventory', canStart: true }
] } };

test('normalizes source archive names and commands', () => {
  assert.equal(normalize('AI Player+ v3.0'), 'ai_player_v3_0');
  assert.equal(sourceId('AI Multiplayer 1.9'), 'ai-multiplayer-1.9');
  assert.equal(sourceId('AI Player+ v3'), 'ai-player-plus-v3');
  assert.equal(sourceId('AI Player+ v3.0'), 'ai-player-plus-v3');
});

test('maps useful player-compatible navigation and survival tasks to native skills', () => {
  const follow = resolveAddonCommand('AI Player+ v3', 'follow', {}, manifest);
  const explore = resolveAddonCommand('AI Multiplayer 1.9', 'explore', {}, manifest);
  const sprint = resolveAddonCommand('AI Multiplayer 1.9', 'sprint', {}, manifest);
  const jump = resolveAddonCommand('AI Multiplayer 1.9', 'jump', {}, manifest);
  const guard = resolveAddonCommand('AI Multiplayer 1.9', 'bodyguard', {}, manifest);
  assert.equal(follow.targetSkillId, 'follow_player');
  assert.equal(follow.dispatch.action, 'native_skill_start');
  assert.equal(explore.targetSkillId, 'safe_exploration');
  assert.equal(sprint.targetSkillId, 'automated_sprint');
  assert.equal(jump.targetSkillId, 'automated_jump');
  assert.equal(guard.targetSkillId, 'guardian_companion');
  assert.match(guard.summary, /verified combat remains unavailable/);
});

test('requires an explicit integer target for single-block resource gathering', () => {
  const missing = resolveAddonCommand('AI Multiplayer 1.9', 'gather_wood', {}, manifest);
  const genericGather = resolveAddonCommand('AI Player+ v3', 'gather', { resource: 'wood' }, manifest);
  const valid = resolveAddonCommand('AI Player+ v3', 'mine_stone', {
    position: { x: 1, y: 64, z: -2 }
  }, manifest);
  assert.equal(missing.status, 'preview');
  assert.equal(missing.targetSelection, 'fresh_nearby_decoded_terrain');
  assert.equal(genericGather.targetSkillId, 'wood_gathering');
  assert.equal(valid.targetSkillId, 'stone_gathering');
  assert.deepEqual(valid.position, { x: 1, y: 64, z: -2 });
});

test('exposes read-only inventory and recipe observations without confirmation', () => {
  const inventory = resolveAddonCommand('AI Player+ v3', 'inventory', {}, manifest);
  const recipes = resolveAddonCommand('AI Multiplayer 1.9', 'recipe_guide', {}, manifest);
  const logs = resolveAddonCommand('AI Player+ v3', 'count_logs', {}, manifest);
  assert.equal(inventory.special, 'inspect_inventory');
  assert.equal(inventory.requiresConfirmation, false);
  assert.equal(recipes.requiresConfirmation, false);
  assert.equal(logs.targetSkillId, 'count_logs');
});

test('requires a registered Odyssey skill ID for crafting and limits the translation to a known skill', () => {
  const invalid = resolveAddonCommand('AI Player+ v3', 'craft', { odysseySkillId: 'odyssey_run_script' }, manifest);
  assert.equal(invalid.status, 'blocked');
  assert.equal(invalid.reason, 'explicit_registered_bedrock_crafting_skill_id_required');
  const allowedId = require('./bedrock-odyssey-skill-library.cjs').CATALOG.compositions.find(item => item.family === 'craft').id;
  const valid = resolveAddonCommand('AI Player+ v3', 'craft', { odysseySkillId: 'odyssey_' + allowedId, count: 2 }, manifest);
  assert.equal(valid.targetSkillId, 'odyssey_' + allowedId);
  assert.equal(valid.dispatch.execute, true);
  assert.equal(valid.requiresConfirmation, true);
});



test('maps add-on awareness behaviors to read-only world, survival, threat and terrain observations', () => {
  const world = resolveAddonCommand('AI Player+ v3.0', 'inspect_world', {}, manifest);
  const survival = resolveAddonCommand('AI Multiplayer 1.9', 'inspect_survival', {}, manifest);
  const threats = resolveAddonCommand('AI Multiplayer 1.9', 'inspect_threats', {}, manifest);
  const blocks = resolveAddonCommand('AI Player+ v3', 'inspect_blocks_around', {}, manifest);
  const aboveMissing = resolveAddonCommand('AI Multiplayer 1.9', 'inspect_block_above', {}, manifest);
  const above = resolveAddonCommand('AI Multiplayer 1.9', 'inspect_block_above', {
    position: { x: 2, y: 64, z: 3 }
  }, manifest);
  const safe = resolveAddonCommand('AI Player+ v3', 'find_safe_position', {}, manifest);
  assert.equal(world.special, 'inspect_world');
  assert.equal(world.requiresConfirmation, false);
  assert.equal(survival.special, 'inspect_survival');
  assert.equal(threats.special, 'inspect_threats');
  assert.equal(survival.executable, false, 'survival perception must be capability-gated');
  const perceptionReady = { ...manifest, skills: [
    { name: 'recognize_hostiles', state: 'partial', reason: 'observed_entities_only' }
  ] };
  assert.equal(resolveAddonCommand('AI Multiplayer 1.9', 'inspect_survival', {}, perceptionReady).executable, true);
  assert.equal(resolveAddonCommand('AI Multiplayer 1.9', 'inspect_threats', {}, perceptionReady).executable, true);
  assert.equal(blocks.targetSkillId, 'inspect_blocks_around');
  assert.equal(aboveMissing.status, 'blocked');
  assert.equal(above.targetSkillId, 'inspect_block_above');
  assert.deepEqual(above.position, { x: 2, y: 64, z: 3 });
  assert.equal(safe.targetSkillId, 'find_safe_position');
});

test('maps inventory consumption, equipment, containers and single-block placement to verified executors', () => {
  const addressA = { window_id: 'inventory', container: { container_id: 'inventory' }, slot: 2 };
  const addressB = { window_id: 'inventory', container: { container_id: 'armor' }, slot: 0 };
  const eat = resolveAddonCommand('AI Player+ v3', 'eat_food', { sourceAddress: addressA }, {
    ...manifest, skills: [{ name: 'eat_food', state: 'experimental', reason: 'hunger_low' }]
  });
  const equip = resolveAddonCommand('AI Player+ v3', 'equip', {
    sourceAddress: addressA, destinationAddress: addressB
  }, manifest);
  const equipReady = resolveAddonCommand('AI Player+ v3', 'equip', {
    sourceAddress: addressA, destinationAddress: addressB
  }, { ...manifest, skills: [{ name: 'inventory_transactions', state: 'experimental',
    reason: 'fresh_inventory_and_stack_requests' }] });
  const open = resolveAddonCommand('AI Multiplayer 1.9', 'open_container', {
    position: { x: 5, y: 64, z: 5 }, face: 1
  }, { ...manifest, skills: [{ name: 'container_open', state: 'experimental', reason: 'container_ready' }] });
  const transfer = resolveAddonCommand('AI Multiplayer 1.9', 'transfer_items', {
    sourceAddress: addressA, destinationAddress: {
      window_id: 1, container: { container_id: 'container' }, slot: 4
    }, count: 3
  }, { ...manifest, skills: [{ name: 'container_transfer', state: 'experimental', reason: 'open_window' }] });
  const place = resolveAddonCommand('AI Player+ v3', 'place_block', {
    supportPosition: { x: 0, y: 63, z: 0 }, face: 1
  }, { ...manifest, skills: [{ name: 'block_placement', state: 'experimental', reason: 'held_block_verified' }] });
  assert.equal(eat.special, 'consume_food');
  assert.equal(eat.requiresConfirmation, true);
  assert.equal(equip.special, 'equip_item');
  assert.equal(equip.executable, false);
  assert.equal(equipReady.executable, true);
  assert.equal(equipReady.requiresConfirmation, true);
  assert.equal(open.special, 'open_container');
  assert.equal(transfer.special, 'transfer_items');
  assert.equal(place.special, 'place_block');
  assert.equal(place.executable, true);
  const invalidFace = resolveAddonCommand('AI Player+ v3', 'place_block', {
    supportPosition: { x: 0, y: 63, z: 0 }, face: 6
  }, { ...manifest, skills: [{ name: 'block_placement', state: 'experimental', reason: 'held_block_verified' }] });
  assert.equal(invalidFace.status, 'blocked');
  assert.equal(invalidFace.reason, 'valid_bedrock_block_face_required');
});

test('rejects malformed inventory addresses and unsupported generic gathering commands', () => {
  const invalidEat = resolveAddonCommand('AI Player+ v3', 'eat', { sourceAddress: { slot: 1 } }, manifest);
  const invalidTransfer = resolveAddonCommand('AI Player+ v3', 'transfer_items', {
    sourceAddress: { slot: 1 }, destinationAddress: { slot: 2 }
  }, manifest);
  assert.equal(invalidEat.reason, 'valid_player_inventory_food_slot_address_required');
  assert.equal(invalidTransfer.reason, 'valid_source_and_destination_slot_addresses_required');
  assert.equal(resolveAddonCommand('AI Player+ v3', 'gather', {}).reason,
    'resource_type_and_exact_observed_block_target_required');
});

test('keeps NPC-only or incomplete capabilities explicitly blocked', () => {
  for (const command of ['attack', 'combat', 'farm', 'trade', 'quest', 'emote', 'rename', 'hide', 'fly', 'fishing']) {
    const result = resolveAddonCommand('AI Multiplayer 1.9', command, {}, manifest);
    assert.equal(result.status, 'blocked', command);
    assert.equal(result.executable, false, command);
  }
});

test('stay only stops autonomous ownership and does not claim to control NPC state', () => {
  const result = resolveAddonCommand('AI Player+ v3', 'stay', {}, manifest);
  assert.equal(result.special, 'stop_autonomy');
  assert.equal(result.requiresConfirmation, false);
  assert.equal(result.dispatch.action, 'stop_autonomy');
});

test('rejects unknown source packages and invalid resource goals', () => {
  assert.equal(resolveAddonCommand('unknown.mcaddon', 'follow').reason, 'unknown_source_addon');
  const plan = resolveAddonCommand('AI Player+ v3', 'plan_resource_progression', {}, manifest);
  assert.equal(plan.status, 'blocked');
  assert.equal(plan.reason, 'supported_resource_goal_id_required');
});

test('publishes a transparent compatibility catalog and no arbitrary execution permissions', () => {
  const catalog = buildAddonCommandCompatibility(manifest);
  assert.equal(catalog.version, VERSION);
  assert.equal(catalog.mode, 'authenticated_player_behavior_adapter');
  assert.equal(catalog.policy.sourceScriptsExecuted, false);
  assert.equal(catalog.policy.arbitraryCodeExecution, false);
  assert.ok(catalog.commands.some(item => item.command === 'follow'));
  assert.ok(catalog.unsupported.some(item => item.command === 'combat'));
});
