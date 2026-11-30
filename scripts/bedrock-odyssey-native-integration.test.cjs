'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CATALOG } = require('./bedrock-odyssey-skill-library.cjs');
const {
  API_ADAPTERS, FAMILY_CONTRACTS, HARD_BLOCKED_CAPABILITIES,
  buildBedrockNativeOdysseyCatalog, summarizeBedrockNativeOdysseyCatalog, planBedrockNativeOdysseySkill,
  validateBedrockNativeOdysseyCatalog
} = require('./bedrock-odyssey-native-integration.cjs');

test('all 183 ODYSSEY compositions become MinePilot-owned Bedrock entries without ID loss', () => {
  assert.equal(validateBedrockNativeOdysseyCatalog(), true);
  const library = buildBedrockNativeOdysseyCatalog({});
  assert.equal(library.total, 183);
  assert.equal(library.compositionCount, 183);
  assert.equal(library.skills.length, 183);
  assert.equal(new Set(library.skills.map(skill => skill.upstreamId)).size, 183);
  assert.deepEqual(
    library.skills.map(skill => skill.upstreamId).sort(),
    CATALOG.compositions.map(skill => skill.id).sort()
  );
  assert.equal(Object.values(library.familyCounts).reduce((sum, count) => sum + count, 0), 183);
  assert.deepEqual(library.familyCounts, CATALOG.familyCounts);
});

test('Android Skills asset matches all runtime ODYSSEY source identities and requirements', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const assetPath = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'odyssey_native_skill_catalog.json');
  const android = JSON.parse(fs.readFileSync(assetPath, 'utf8'));
  assert.equal(android.total, 183);
  assert.equal(android.skills.length, 183);
  assert.deepEqual(android.familyCounts, CATALOG.familyCounts);
  const byId = new Map(android.skills.map(skill => [skill.upstreamId, skill]));
  assert.equal(byId.size, 183);
  for (const source of CATALOG.compositions) {
    const item = byId.get(source.id);
    assert.ok(item, source.id);
    assert.equal(item.id, 'odyssey_' + source.id);
    assert.equal(item.family, source.family);
    assert.equal(item.description, source.description);
    assert.deepEqual(item.requiredCapabilities, source.requiredCapabilities);
    assert.deepEqual(item.primitiveCalls, source.primitiveCalls);
    assert.deepEqual(item.dependencies, source.dependencies);
  }
});
test('live status uses compact 183-skill summary instead of resending the verbose catalogue', () => {
  const summary = summarizeBedrockNativeOdysseyCatalog({});
  assert.equal(summary.total, 183);
  assert.equal(summary.compositionCount, 183);
  assert.equal(summary.catalogIncludedInStatus, false);
  assert.equal(Object.hasOwn(summary, 'skills'), false);
  assert.equal(Object.values(summary.statusCounts).reduce((sum, count) => sum + count, 0), 183);
  assert.equal(summary.crossConnectedSkillCount, 183);
  assert.equal(summary.executableCount, 0);
});
test('all 16 families have explicit Bedrock cross-connection contracts', () => {
  assert.equal(Object.keys(FAMILY_CONTRACTS).length, 16);
  const library = buildBedrockNativeOdysseyCatalog({});
  for (const skill of library.skills) {
    const contract = FAMILY_CONTRACTS[skill.family];
    assert.ok(contract, skill.upstreamId);
    assert.ok(contract.connectsTo.length > 0, skill.upstreamId);
    for (const targetFamily of contract.connectsTo)
      assert.ok(FAMILY_CONTRACTS[targetFamily], skill.upstreamId + ' -> ' + targetFamily);
    assert.ok(contract.consumes.length > 0, skill.upstreamId);
    assert.ok(contract.produces.length > 0, skill.upstreamId);
    assert.ok(skill.crossConnections.connectsToFamilies.length > 0, skill.upstreamId);
    assert.equal(skill.crossConnections.connected, true, skill.upstreamId);
    for (const dependency of skill.requirements.directDependencies)
      assert.ok(skill.crossConnections.prerequisiteSkillIds.includes('odyssey_' + dependency));
  }
  assert.equal(library.crossConnectedSkillCount, 183);
});

test('every source API and primitive has an explicit audited Bedrock contract', () => {
  const apis = new Set(CATALOG.compositions.flatMap(skill => skill.directBotApis ?? []));
  const primitives = new Set(CATALOG.compositions.flatMap(skill => skill.primitiveCalls ?? []));
  for (const api of apis) assert.ok(API_ADAPTERS[api], api);
  for (const primitive of primitives) {
    assert.ok(CATALOG.compositions.some(skill => skill.primitiveCalls.includes(primitive)));
  }
  for (const [api, contract] of Object.entries(API_ADAPTERS)) {
    assert.ok(contract.bedrock);
    assert.ok(contract.status);
    assert.ok(contract.note);
  }
});

test('external ODYSSEY autopilot, Mineflayer runtime and arbitrary execution stay disabled', () => {
  const library = buildBedrockNativeOdysseyCatalog({});
  assert.equal(library.policy.upstreamMineflayerRuntime, false);
  assert.equal(library.policy.externalOdysseyAutopilot, false);
  assert.equal(library.policy.generatedCodeExecution, false);
  assert.equal(library.policy.unsupportedCapabilitiesFailClosed, true);
  assert.equal(library.executableCount, 0);
  for (const skill of library.skills) {
    assert.equal(skill.migration.externalAutopilotEnabled, false);
    assert.equal(skill.migration.upstreamExecutableCodeImported, false);
    assert.equal(skill.migration.arbitraryCodeExecution, false);
    assert.equal(skill.compatibility.executable, false);
    assert.equal(skill.compatibility.dispatchAllowed, false);
  }
});

test('caller-provided ready flags cannot unlock hard-blocked Bedrock action families', () => {
  const forced = Object.fromEntries([...HARD_BLOCKED_CAPABILITIES].map(name => [name, 'ready']));
  const library = buildBedrockNativeOdysseyCatalog(forced);
  for (const skill of library.skills) {
    const hardBlocked = skill.requirements.capabilities.filter(name => HARD_BLOCKED_CAPABILITIES.has(name));
    if (hardBlocked.length) {
      assert.ok(skill.compatibility.status === 'blocked', skill.upstreamId);
      assert.equal(skill.compatibility.executable, false);
    }
  }
});

test('native plans are read-only previews and never dispatch unsupported compositions', () => {
  const plan = planBedrockNativeOdysseySkill('craft_wooden_pickaxe', {
    world_observation: 'ready', spatial_observation: 'ready', inventory_read: 'ready',
    navigation: 'experimental', mine: 'manual_experimental', craft: 'ready',
    hotbar_selection: 'experimental'
  });
  assert.notEqual(plan.status, 'rejected');
  assert.equal(plan.executable, false);
  assert.equal(plan.dispatchAllowed, false);
  assert.equal(plan.execution, 'bedrock_native_composition_preview_only');
  assert.ok(Array.isArray(plan.remainingGaps));
  const unknown = planBedrockNativeOdysseySkill('not_a_skill', {});
  assert.equal(unknown.status, 'rejected');
  assert.equal(unknown.executable, false);
});

test('four mining candidates are identified without claiming end-to-end readiness', () => {
  const caps = {
    world_observation: 'ready', spatial_observation: 'ready', inventory_read: 'ready',
    navigation: 'experimental', mine: 'manual_experimental', hotbar_selection: 'experimental'
  };
  const library = buildBedrockNativeOdysseyCatalog(caps);
  const candidates = library.skills.filter(skill =>
    ['mine_coal_ore', 'mine_cobblestone', 'mine_five_coal_ores', 'mine_wood_log'].includes(skill.upstreamId));
  assert.equal(candidates.length, 4);
  for (const skill of candidates) {
    assert.notEqual(skill.compatibility.status, 'ready');
    assert.equal(skill.compatibility.executable, false);
    assert.ok(skill.bedrockAdaptation.remainingGaps.length > 0, skill.upstreamId);
    assert.ok(skill.bedrockAdaptation.remainingGaps.some(gap => gap.includes('primitive:') || gap.includes('manual_')),
      skill.upstreamId);
  }
});
