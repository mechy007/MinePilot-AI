'use strict';

// Behavior-level migration map for the two user-supplied Bedrock add-ons.
// No upstream scripts, assets, entities, manifests, or external runtimes are
// copied or executed. Every feature is routed to a MinePilot-owned capability.
const VERSION = 'minepilot.addon-adaptation.v1';

const SOURCES = Object.freeze([
  {
    id: 'ai-multiplayer-1.9',
    title: 'AI Multiplayer 1.9',
    runtime: 'Bedrock Script API entity/NPC add-on',
    api: '@minecraft/server 2.12.0-beta',
    features: [
      ['navigation_and_obstacle_recovery', 'Navigation, movement ownership, obstacle detection, water escape and sprint-jump', ['explore']],
      ['wood_and_ore_tasks', 'Tree/log gathering, mining, ore search, drop collection and task progress', ['mine', 'collect_observed_drops']],
      ['survival_and_environment', 'Threat awareness, retreat, water escape, weather shelter and night camp', ['recognize_hostiles', 'explore', 'eat_food']],
      ['combat_and_defense', 'Target selection, weapon switching, combos, strafing, shields and advanced combat utilities', ['attack_hostile']],
      ['shelter_and_building', 'Shelter construction, builder jobs, bridge and escape-block placement', ['build_shelter', 'block_placement']],
      ['companionship_and_social_memory', 'Greetings, conversation, mood, sympathy, friendship and persistent social memory', ['conversation_system', 'social_memory']],
      ['quests_and_trading', 'Player quests, trade offers, container-based deals and reward handling', ['quest_engine', 'trade_engine']],
      ['items_and_equipment', 'Ground-item pickup, food handling, torch placement and mount interactions', ['collect_observed_drops', 'eat_food']],
      ['factions_and_duels', 'Faction relationships, consensual duels and ally/enemy classification', ['faction_relationships', 'consensual_duels']]
    ]
  },
  {
    id: 'ai-player-plus-v3',
    title: 'AI Player+ v3.0',
    runtime: 'Bedrock Script API companion entity add-on',
    api: '@minecraft/server 1.15.0 / @minecraft/server-ui 1.3.0',
    features: [
      ['companion_modes', 'Follow, stay, explore, gather, mine, farm, clear and temporary hide modes', ['follow_player', 'explore', 'mine']],
      ['resource_work', 'Wood chopping, stone/coal mining, ore finding, crop farming and land clearing', ['mine', 'collect_observed_drops']],
      ['inventory_and_loot', '27-slot companion backpack, item transfer, loot drop and pickup', ['container_transfer', 'collect_observed_drops']],
      ['crafting', 'Eight- recipe auto-crafting and recipe menu', ['craft']],
      ['combat', 'Hostile targeting, sword equipment, combo attacks and shockwave knockback', ['attack_hostile']],
      ['building_and_utility', 'Structure builder, auto-torch and medic/heal support', ['build_shelter', 'block_placement', 'eat_food']],
      ['emotes_and_identity', 'Rename, wave, sit, dance, cheer, bow and idle emotes', ['companion_identity_and_emotes']]
    ]
  }
]);

const STATE_RANK = Object.freeze({
  ready: 5, experimental: 4, manual_experimental: 3, partial: 2,
  protocol_only: 1, preview_only: 1, unsupported: 0, blocked: 0
});

function readCapability(manifest, name) {
  return manifest?.skills?.find(item => item.name === name) ?? {
    name, state: 'blocked', reason: 'capability_not_reported'
  };
}

function adaptFeature(feature, manifest) {
  const requirements = feature[2].map(name => readCapability(manifest, name));
  const weakest = requirements.reduce((best, item) =>
    (STATE_RANK[item.state] ?? 0) < (STATE_RANK[best.state] ?? 0) ? item : best,
  requirements[0] ?? { state: 'blocked', reason: 'no_native_capability_mapping' });
  const states = requirements.map(item => item.state);
  const state = requirements.length && states.every(value => value === 'ready')
    ? 'ready'
    : requirements.length && states.every(value => ['ready', 'experimental'].includes(value))
      ? 'experimental'
      : requirements.length && states.some(value => ['manual_experimental', 'partial', 'preview_only', 'protocol_only'].includes(value))
        ? 'partial'
        : 'blocked';
  return {
    id: feature[0],
    title: feature[0].replace(/_/g, ' '),
    sourceDescription: feature[1],
    nativeCapabilities: feature[2],
    state,
    executable: state === 'ready' || state === 'experimental',
    reason: state === 'blocked' ? weakest.reason : 'delegated_to_existing_minepilot_bedrock_runtime',
    capabilityEvidence: requirements.map(item => ({
      name: item.name, state: item.state, reason: item.reason
    }))
  };
}

function buildAddonFeatureAdaptation(manifest = {}) {
  const sources = SOURCES.map(source => {
    const features = source.features.map(feature => adaptFeature(feature, manifest));
    const counts = { ready: 0, experimental: 0, partial: 0, blocked: 0 };
    for (const feature of features) counts[feature.state]++;
    return {
      id: source.id, title: source.title, sourceRuntime: source.runtime,
      declaredApi: source.api, featureCount: features.length, counts, features
    };
  });
  const features = sources.flatMap(source => source.features);
  return {
    version: VERSION,
    migration: 'behavior_level_only',
    sourceFilesExecuted: false,
    thirdPartyCodeOrAssetsCopied: false,
    externalNpcEntityRequired: false,
    authenticatedPlayerRuntime: true,
    featureCount: features.length,
    counts: features.reduce((acc, item) => {
      acc[item.state] = (acc[item.state] ?? 0) + 1;
      return acc;
    }, { ready: 0, experimental: 0, partial: 0, blocked: 0 }),
    sources,
    policy: {
      oneBedrockActionOwner: true,
      freshServerEvidenceRequired: true,
      verifyPostconditionsBeforeSuccess: true,
      unsupportedFeaturesFailClosed: true,
      NPCEntityFeaturesMustBeReimplementedForAuthenticatedPlayer: true,
      betaScriptApiIsNotRuntimeDependency: true
    }
  };
}

module.exports = { VERSION, SOURCES, buildAddonFeatureAdaptation };
