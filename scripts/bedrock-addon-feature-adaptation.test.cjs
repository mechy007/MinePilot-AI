'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAddonFeatureAdaptation, SOURCES } = require('./bedrock-addon-feature-adaptation.cjs');

test('registers the useful behavior families from both source add-ons', () => {
  const result = buildAddonFeatureAdaptation();
  assert.equal(result.sources.length, 2);
  assert.equal(result.featureCount, SOURCES.reduce((sum, source) => sum + source.features.length, 0));
  assert.equal(result.sourceFilesExecuted, false);
  assert.equal(result.thirdPartyCodeOrAssetsCopied, false);
  assert.equal(result.authenticatedPlayerRuntime, true);
  assert.ok(result.counts.blocked > 0);
});

test('maps capability readiness conservatively and never promotes unsupported features', () => {
  const manifest = { skills: [
    { name: 'explore', state: 'experimental', reason: 'verified_route_only' },
    { name: 'mine', state: 'manual_experimental', reason: 'confirmation_required' },
    { name: 'attack_hostile', state: 'unsupported', reason: 'no_attack_executor' }
  ] };
  const result = buildAddonFeatureAdaptation(manifest);
  const nav = result.sources[0].features.find(item => item.id === 'navigation_and_obstacle_recovery');
  const combat = result.sources[0].features.find(item => item.id === 'combat_and_defense');
  assert.equal(nav.state, 'experimental');
  assert.equal(nav.executable, true);
  assert.equal(combat.state, 'blocked');
  assert.equal(combat.executable, false);
  assert.equal(combat.reason, 'no_attack_executor');
});

test('retains NPC and beta API migration constraints as explicit policy', () => {
  const result = buildAddonFeatureAdaptation();
  assert.equal(result.policy.NPCEntityFeaturesMustBeReimplementedForAuthenticatedPlayer, true);
  assert.equal(result.policy.betaScriptApiIsNotRuntimeDependency, true);
  assert.equal(result.externalNpcEntityRequired, false);
});
