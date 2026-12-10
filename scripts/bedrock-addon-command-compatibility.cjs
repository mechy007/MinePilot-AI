'use strict';

// Behavior-level command adapter for useful concepts in the supplied Bedrock
// NPC add-ons. It translates only into MinePilot-owned authenticated-player
// skills; it never loads add-on scripts, creates NPCs, or sends packets itself.

const { CATALOG } = require('./bedrock-odyssey-skill-library.cjs');
const VERSION = 'minepilot.addon-command-compatibility.v1';
const VALID_ODYSSEY_SKILLS = new Set((CATALOG?.compositions ?? [])
  .filter(item => item.family === 'craft').map(item => item.id));
const SOURCES = Object.freeze([
  { id: 'ai-multiplayer-1.9', aliases: ['ai multiplayer 1.9', 'ai-multiplayer-1.9', 'ai_multiplayer_1_9'] },
  { id: 'ai-player-plus-v3', aliases: ['ai player plus v3', 'ai player+ v3', 'ai player+ v3.0', 'ai player plus v3.0', 'ai-player-plus-v3.0', 'ai_player_plus_v3'] }
]);

const ROUTES = Object.freeze({
  inspect_world: { special: 'inspect_world', family: 'observation', readOnly: true, summary: 'Read authenticated player session state, position, dimension and nearby terrain coverage.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  inspect_survival: { special: 'inspect_survival', capability: 'recognize_hostiles', family: 'survival', readOnly: true, summary: 'Read server-observed health, hunger, air, threats and local terrain safety.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  inspect_threats: { special: 'inspect_threats', capability: 'recognize_hostiles', family: 'combat_observation', readOnly: true, summary: 'List only nearby mobs whose hostile type and position were observed by the Bedrock perception layer.', sources: ['ai-multiplayer-1.9'] },
  inspect_blocks_around: { skillId: 'inspect_blocks_around', family: 'observation', readOnly: true, summary: 'Read fresh decoded blocks near the player; unknown cells are omitted, never guessed.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  inspect_block_above: { skillId: 'inspect_block_above', family: 'observation', readOnly: true, needsPosition: true, summary: 'Read the fresh decoded block directly above an observed position.', sources: ['ai-multiplayer-1.9'] },
  find_safe_position: { skillId: 'find_safe_position', family: 'navigation', readOnly: true, summary: 'Find the nearest decoded walkable candidate without moving the player.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  inventory: { special: 'inspect_inventory', family: 'inventory', summary: 'Read a fresh authoritative player-inventory snapshot.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  recipe_guide: { skillId: 'recipe_guide', family: 'crafting', readOnly: true, summary: 'Read the Bedrock recipe guide and observed server recipe catalog.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  count_logs: { skillId: 'count_logs', family: 'inventory', readOnly: true, summary: 'Count logs and wood-family items from a fresh server inventory snapshot.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  count_planks: { skillId: 'count_planks', family: 'inventory', readOnly: true, summary: 'Count planks across supported wood types from a fresh server inventory snapshot.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  plan_resource_progression: { skillId: 'plan_resource_progression', family: 'workflow', readOnly: true, summary: 'Preview the material, recipe and tool prerequisites for a supported resource goal.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  eat: { special: 'consume_food', capability: 'eat_food', family: 'survival', summary: 'Consume one allowlisted food item from the player inventory and verify inventory and hunger changes.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  eat_food: { special: 'consume_food', capability: 'eat_food', family: 'survival', summary: 'Consume one allowlisted food item from the player inventory and verify inventory and hunger changes.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  equip: { special: 'equip_item', capability: 'inventory_transactions', family: 'inventory', summary: 'Equip one server-observed item through an authoritative inventory transaction.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  equip_item: { special: 'equip_item', capability: 'inventory_transactions', family: 'inventory', summary: 'Equip one server-observed item through an authoritative inventory transaction.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  open_container: { special: 'open_container', capability: 'container_open', family: 'inventory', needsPosition: true, summary: 'Open one observed container and wait for the matching server window event.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  transfer_items: { special: 'transfer_items', capability: 'container_transfer', family: 'inventory', summary: 'Transfer items only between server-open containers using authoritative stack IDs and slot postconditions.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  drop_item: { special: 'drop_item', capability: 'inventory_transactions', family: 'inventory', summary: 'Drop an item only through the verified inventory transaction path.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  place_block: { special: 'place_block', capability: 'block_placement', family: 'building', needsSupportPosition: true, summary: 'Place one survival block through the existing server-verified placement executor; this is not multi-block building.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  follow: { skillId: 'follow_player', family: 'navigation', summary: 'Follow the player already selected in MinePilot.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  sprint: { skillId: 'automated_sprint', family: 'movement', summary: 'Use verified sprint corridors and only bounded sprint-jumps with known landing space.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  sprint_jump: { skillId: 'automated_sprint', family: 'movement', summary: 'Use bounded sprint-jumps only when the landing space is verified.', sources: ['ai-multiplayer-1.9'] },
  jump: { skillId: 'automated_jump', family: 'movement', summary: 'Use a short jump pulse only for a verified one-block step-up with headroom.', sources: ['ai-multiplayer-1.9'] },
  swim: { skillId: 'swimming_navigation', family: 'movement', summary: 'Use the existing water-navigation skill only when water and body clearance are decoded.', sources: ['ai-multiplayer-1.9'] },
  climb: { skillId: 'climb_navigation', family: 'movement', summary: 'Use ladder and vine navigation only when climbable cells are decoded.', sources: ['ai-multiplayer-1.9'] },
  explore: { skillId: 'safe_exploration', family: 'navigation', summary: 'Explore only decoded, collision-classified terrain.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  patrol: { skillId: 'survival_patrol', family: 'survival', summary: 'Run the existing bounded survival and threat-observation task; no combat is implied.', sources: ['ai-multiplayer-1.9'] },
  survive: { skillId: 'survival_patrol', family: 'survival', summary: 'Use MinePilot survival observations and bounded safety behavior.', sources: ['ai-multiplayer-1.9'] },
  guard: { skillId: 'guardian_companion', family: 'workflow', summary: 'Run the current Guardian mission stages; this is not yet an attack-capable bodyguard.', sources: ['ai-multiplayer-1.9'] },
  bodyguard: { skillId: 'guardian_companion', family: 'workflow', summary: 'Run the current Guardian mission stages; verified combat remains unavailable.', sources: ['ai-multiplayer-1.9'] },
  return: { skillId: 'return_home', family: 'navigation', summary: 'Return to the previously marked home in the same dimension.', sources: ['ai-multiplayer-1.9'] },
  home: { skillId: 'return_home', family: 'navigation', summary: 'Return to the previously marked home in the same dimension.', sources: ['ai-multiplayer-1.9'] },
  return_home: { skillId: 'return_home', family: 'navigation', summary: 'Return to the previously marked home in the same dimension.', sources: ['ai-multiplayer-1.9'] },
  scout_and_return: { skillId: 'scout_and_return', family: 'workflow', summary: 'Explore bounded terrain and then return to the marked home.', sources: ['ai-multiplayer-1.9'] },
  escort_and_return: { skillId: 'escort_and_return', family: 'workflow', summary: 'Escort the already selected player, then return home.', sources: ['ai-multiplayer-1.9'] },
  collect_drop: { skillId: 'retrieve_observed_drop', family: 'gathering', summary: 'Retrieve an already observed item drop and verify the inventory increase.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  pickup: { skillId: 'retrieve_observed_drop', family: 'gathering', summary: 'Retrieve an already observed item drop and verify the inventory increase.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  gather_wood: { skillId: 'wood_gathering', family: 'gathering', autoSelectTarget: true, summary: 'Mine one explicitly selected supported wood block; requires a server-confirmed inventory delta.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  mine_wood: { skillId: 'wood_gathering', family: 'gathering', autoSelectTarget: true, summary: 'Mine one explicitly selected supported wood block; requires a server-confirmed inventory delta.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  gather_stone: { skillId: 'stone_gathering', family: 'gathering', autoSelectTarget: true, summary: 'Mine one explicitly selected stone block with a verified pickaxe and inventory delta.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  mine_stone: { skillId: 'stone_gathering', family: 'gathering', autoSelectTarget: true, summary: 'Mine one explicitly selected stone block with a verified pickaxe and inventory delta.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  stay: { special: 'stop_autonomy', family: 'control', summary: 'Stop autonomous tasks and leave the player at the current position.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] },
  stop: { special: 'stop_autonomy', family: 'control', summary: 'Stop autonomous tasks and leave the player at the current position.', sources: ['ai-multiplayer-1.9', 'ai-player-plus-v3'] }
});

const UNSUPPORTED = Object.freeze({
  gather: 'resource_type_and_exact_observed_block_target_required',
  mine: 'resource_type_and_exact_observed_block_target_required',
  gather_ore: 'ore_specific_harvest_tier_and_target_selector_not_implemented',
  harvest_crops: 'crop_tilling_planting_growth_and_harvest_executors_missing',
  clear_land: 'multi_target_land_clearing_mission_not_implemented',
  attack: 'bedrock_attack_transaction_and_authoritative_hit_confirmation_missing',
  combat: 'bedrock_attack_transaction_and_authoritative_hit_confirmation_missing',
  combat_combo: 'npc_combat_animation_and_attack_executor_not_compatible_with_authenticated_player',
  shield: 'verified_player_shield_block_action_not_implemented',
  farm: 'crop_tilling_planting_growth_and_harvest_executors_missing',
  harvest: 'crop_tilling_planting_growth_and_harvest_executors_missing',
  clear: 'multi_target_land_clearing_mission_not_implemented',
  build: 'verified_blueprint_and_multi_block_builder_missing',
  shelter: 'verified_blueprint_and_multi_block_builder_missing',
  trade: 'npc_trade_forms_and_container_deal_executor_not_compatible',
  quest: 'npc_quest_state_and_reward_executor_not_implemented',
  friendship: 'npc_friendship_relationship_model_not_compatible_with_authenticated_player',
  conversation: 'npc_dialogue_and_social_memory_system_not_implemented',
  faction: 'npc_faction_relationship_model_not_implemented',
  duel: 'consensual_pvp_targeting_and_verified_combat_not_implemented',
  emote: 'npc_animation_controller_emotes_do_not_control_the_authenticated_player',
  rename: 'npc_companion_identity_is_not_the_authenticated_player_identity',
  hide: 'npc_entity_hide_and_dismiss_lifecycle_does_not_apply_to_player',
  fly: 'npc_entity_flight_physics_is_not_a_valid_player_movement_executor',
  mount: 'verified_player_mount_interaction_and_vehicle_control_not_implemented',
  fishing: 'fishing_rod_use_and_catch_verification_not_implemented',
  breed: 'animal_interaction_and_breeding_postconditions_not_implemented'
});

function normalize(value) {
  return typeof value === 'string'
    ? value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
    : '';
}
function sourceId(value) {
  const token = normalize(value);
  for (const source of SOURCES) {
    if (token === normalize(source.id) || source.aliases.some(alias => normalize(alias) === token))
      return source.id;
  }
  return null;
}
function slotAddressIsValid(address) {
  return Boolean(address && typeof address === 'object' && !Array.isArray(address) &&
    (typeof address.window_id === 'number' || typeof address.window_id === 'string') &&
    address.container && typeof address.container === 'object' &&
    typeof address.container.container_id === 'string' &&
    Number.isInteger(address.slot) && address.slot >= 0 && address.slot <= 255);
}
function positionIsValid(position) {
  return Boolean(position && typeof position === 'object' &&
    ['x', 'y', 'z'].every(key => Number.isInteger(position[key]) && Math.abs(position[key]) <= 30000000));
}
function skillEvidence(manifest, skillId) {
  const skills = manifest?.nativeSkillLibrary?.skills;
  return Array.isArray(skills) ? skills.find(item => item?.id === skillId) ?? null : null;
}

function resolveAddonCommand(source, command, args = {}, manifest = null) {
  const resolvedSource = sourceId(source);
  let normalizedCommand = normalize(command);
  if (['gather', 'mine'].includes(normalizedCommand) && ['wood', 'stone'].includes(normalize(args?.resource)))
    normalizedCommand = normalizedCommand + '_' + normalize(args.resource);
  if (!resolvedSource)
    return { status: 'rejected', compatible: false, executable: false, reason: 'unknown_source_addon' };
  if (!normalizedCommand)
    return { status: 'rejected', compatible: false, executable: false, reason: 'command_required' };

  const route = ROUTES[normalizedCommand];
  if (route) {
    if (!route.sources.includes(resolvedSource))
      return { status: 'blocked', compatible: false, executable: false,
        source: resolvedSource, command: normalizedCommand, reason: 'command_not_declared_by_source_addon' };
    if (route.autoSelectTarget && args?.position != null && !positionIsValid(args.position))
      return { status: 'blocked', compatible: true, executable: false, source: resolvedSource,
        command: normalizedCommand, reason: 'explicit_integer_block_position_required' };
    if (route.needsSupportPosition && !positionIsValid(args?.supportPosition))
      return { status: 'blocked', compatible: true, executable: false, source: resolvedSource,
        command: normalizedCommand, reason: 'explicit_integer_support_block_position_required' };
    if (route.needsSupportPosition && (!Number.isInteger(args?.face) || args.face < 0 || args.face > 5))
      return { status: 'blocked', compatible: true, executable: false, source: resolvedSource,
        command: normalizedCommand, reason: 'valid_bedrock_block_face_required' };
    if (route.needsPosition && !positionIsValid(args?.position))
      return { status: 'blocked', compatible: true, executable: false, source: resolvedSource,
        command: normalizedCommand, targetSkillId: route.skillId,
        reason: 'explicit_integer_block_position_required', requiresConfirmation: true };
    const skill = skillEvidence(manifest, route.skillId);
    const capability = route.capability && Array.isArray(manifest?.skills)
      ? manifest.skills.find(item => item?.name === route.capability) ?? null : null;
    if (route.special === 'consume_food' && !slotAddressIsValid(args?.sourceAddress))
      return { status: 'blocked', compatible: true, executable: false, source: resolvedSource,
        command: normalizedCommand, reason: 'valid_player_inventory_food_slot_address_required' };
    if (route.special === 'equip_item' &&
        (!slotAddressIsValid(args?.sourceAddress) || !slotAddressIsValid(args?.destinationAddress)))
      return { status: 'blocked', compatible: true, executable: false, source: resolvedSource,
        command: normalizedCommand, reason: 'valid_source_and_equipment_slot_addresses_required' };
    if (route.special === 'transfer_items' &&
        (!slotAddressIsValid(args?.sourceAddress) || !slotAddressIsValid(args?.destinationAddress)))
      return { status: 'blocked', compatible: true, executable: false, source: resolvedSource,
        command: normalizedCommand, reason: 'valid_source_and_destination_slot_addresses_required' };
    if (route.special === 'drop_item' && !slotAddressIsValid(args?.sourceAddress))
      return { status: 'blocked', compatible: true, executable: false, source: resolvedSource,
        command: normalizedCommand, reason: 'valid_player_inventory_slot_address_required' };
    if (route.skillId === 'plan_resource_progression' &&
        !['mine_wood_log', 'mine_cobblestone', 'mine_coal_ore', 'mine_five_coal_ores'].includes(args?.goalId ?? args?.goal))
      return { status: 'blocked', compatible: true, executable: false, source: resolvedSource,
        command: normalizedCommand, targetSkillId: route.skillId,
        reason: 'supported_resource_goal_id_required' };
    return {
      status: 'preview',
      compatible: true,
      executable: ['inspect_world', 'inspect_inventory'].includes(route.special) ? true
        : route.special === 'stop_autonomy' ? true
          : route.capability ? ['ready', 'experimental', 'partial', 'manual_experimental'].includes(capability?.state)
            : skill?.canStart === true,
      source: resolvedSource,
      command: normalizedCommand,
      family: route.family,
      targetSkillId: route.skillId,
      targetSkillStatus: skill?.status ?? 'not_evaluated',
      targetSkillReason: skill?.reason ?? capability?.reason ?? 'live_skill_preflight_not_supplied',
      targetCapability: route.capability ?? null,
      targetCapabilityState: capability?.state ?? null,
      summary: route.summary,
      requiresConfirmation: !(route.readOnly || ['inspect_inventory', 'stop_autonomy'].includes(route.special)),
      ...(route.needsPosition ? { position: { x: args.position.x, y: args.position.y, z: args.position.z } } : {}),
      ...(route.autoSelectTarget ? { targetSelection: 'fresh_nearby_decoded_terrain',
        ...(positionIsValid(args?.position) ? { position: { x: args.position.x, y: args.position.y, z: args.position.z } } : {}) } : {}),
      ...(route.needsSupportPosition ? { supportPosition: { x: args.supportPosition.x, y: args.supportPosition.y, z: args.supportPosition.z } } : {}),
      ...(route.special ? { special: route.special } : {}),
      dispatch: route.special ? { action: route.special }
        : { action: 'native_skill_start', skillId: route.skillId,
            ...(route.needsPosition ? { args: { position: { x: args.position.x, y: args.position.y, z: args.position.z } } } : {}),
            ...(route.autoSelectTarget && positionIsValid(args?.position) ? { args: { position: {
              x: args.position.x, y: args.position.y, z: args.position.z } } } : {}),
            ...(route.needsSupportPosition ? { args: { supportPosition: { x: args.supportPosition.x, y: args.supportPosition.y, z: args.supportPosition.z }, face: args.face } } : {}),
            ...(route.skillId === 'plan_resource_progression' ? { args: { goalId: args.goalId ?? args.goal } } : {}) }
    };
  }

  if (normalizedCommand === 'craft') {
    const skillId = typeof args?.odysseySkillId === 'string' ? args.odysseySkillId.trim() : '';
    if (!/^odyssey_[a-z0-9_]{2,80}$/.test(skillId) || !VALID_ODYSSEY_SKILLS.has(skillId.slice('odyssey_'.length)))
      return { status: 'blocked', compatible: true, executable: false, source: resolvedSource,
        command: normalizedCommand, reason: 'explicit_registered_bedrock_crafting_skill_id_required',
        detail: 'Recipe execution is limited to the existing Bedrock recipe/dependency executors.' };
    return { status: 'preview', compatible: true, executable: true, source: resolvedSource,
      command: normalizedCommand, targetSkillId: skillId, requiresConfirmation: true,
      dispatch: { action: 'native_skill_start', skillId, execute: true, args: { execute: true,
        ...(Number.isInteger(args.count) && args.count > 0 && args.count <= 64 ? { count: args.count } : {}) } },
      summary: 'Use the registered Bedrock recipe/dependency workflow; unsupported recipe layouts remain blocked.' };
  }

  const reason = UNSUPPORTED[normalizedCommand] ?? 'no_safe_authenticated_player_adapter_for_command';
  return { status: 'blocked', compatible: false, executable: false, source: resolvedSource,
    command: normalizedCommand, reason,
    policy: 'No NPC entity, direct world mutation, arbitrary script execution or unverified player action is permitted.' };
}

function buildAddonCommandCompatibility(manifest = {}) {
  const commands = Object.entries(ROUTES).map(([command, route]) => {
    const skill = route.skillId ? skillEvidence(manifest, route.skillId) : null;
    const capability = route.capability && Array.isArray(manifest?.skills)
      ? manifest.skills.find(item => item?.name === route.capability) ?? null : null;
    return {
      command, family: route.family, targetSkillId: route.skillId ?? null,
      status: route.special ? (['stop_autonomy', 'inspect_inventory', 'inspect_world'].includes(route.special) ? 'ready'
        : route.capability ? capability?.state ?? 'blocked' : 'manual_experimental') : skill?.status ?? 'not_evaluated',
      canStart: ['inspect_world', 'inspect_inventory', 'stop_autonomy'].includes(route.special) ? true
        : route.capability ? ['ready', 'experimental', 'partial', 'manual_experimental'].includes(
          (manifest?.skills ?? []).find(entry => entry?.name === route.capability)?.state)
          : skill?.canStart === true,
      requiresConfirmation: !(route.readOnly || ['inspect_inventory', 'stop_autonomy'].includes(route.special)),
      targetCapability: route.capability ?? null,
      summary: route.summary,
      sources: [...route.sources]
    };
  });
  const unsupported = Object.entries(UNSUPPORTED).map(([command, reason]) => ({
    command, status: 'blocked', canStart: false, reason
  }));
  return {
    version: VERSION,
    mode: 'authenticated_player_behavior_adapter',
    sources: SOURCES.map(source => ({ id: source.id })),
    commands,
    unsupported,
    policy: {
      sourceScriptsExecuted: false,
      sourceNpcEntitiesCreated: false,
      arbitraryCodeExecution: false,
      directWorldMutation: false,
      singleBedrockActionOwner: true,
      freshServerEvidenceRequired: true,
      serverPostconditionsRequired: true
    }
  };
}

module.exports = { VERSION, SOURCES, ROUTES, UNSUPPORTED, normalize, sourceId,
  resolveAddonCommand, buildAddonCommandCompatibility };
