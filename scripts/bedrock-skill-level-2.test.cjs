'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {SKILLS,skillProgressionSnapshot,getSkillProgression}=require('./bedrock-skill-progression.cjs');
const {DEFINITIONS,bedrockNativeSkillCatalog}=require('./bedrock-native-skill-system.cjs');

test('the Level 2 baseline remains intact and six foundations are explicitly Level 1',()=>{
 const level2=['world_inspection','inventory_observation','terrain_awareness','layered_world_analysis',
  'entity_awareness','player_follow','return_home','pathfinding','obstacle_avoidance','automated_jump',
  'automated_sprint','swimming_navigation','climb_navigation','movement_recovery','manual_movement','movement_priority','survival_safety','observation_freshness',
  'observed_drop_retrieval','single_block_mining','single_recipe_crafting','crafting_table_setup','single_block_placement','wood_gathering','stone_gathering',
  'resource_progression','guardian_companion','scout_and_return','collect_and_return','escort_and_return',
  'container_open','container_transfer'];
 const level1=['inspect_block_above','inspect_blocks_around','find_safe_position','count_logs','count_planks','recipe_knowledge'];
 assert.deepEqual(SKILLS.filter(s=>(s.level??2)===2).map(s=>s.id),level2);
 assert.deepEqual(SKILLS.filter(s=>s.level===1).map(s=>s.id),level1);
 for(const id of level2){const profile=getSkillProgression(id);assert.equal(profile.level,2);
  assert.equal(profile.previousLevel,1);assert.equal(profile.liveValidation,'required');
  assert.ok(profile.upgrades.length>0);assert.ok(profile.requiredEvidence.length>0);}
 for(const id of level1){const profile=getSkillProgression(id);assert.equal(profile.level,1);
  assert.equal(profile.previousLevel,0);assert.equal(profile.foundation,true);
  assert.equal(profile.upgrades.length,0);assert.ok(profile.requiredEvidence.length>0);}
});

test('Level 2 means implementation tier; CI is not live-world proof',()=>{
 const snapshot=skillProgressionSnapshot({worldReady:true,navigationReady:true});
 assert.equal(snapshot.currentLevel,2);assert.equal(snapshot.skillCount,38);
 assert.deepEqual(snapshot.levelCounts,{level1:6,level2:32});assert.equal(snapshot.liveWorldValidationRequired,true);
 assert.equal(snapshot.policy.ciAloneProvesLiveGameplay,false);
 assert.equal(snapshot.policy.unsupportedCapabilitiesRemainBlocked,true);
});

test('native catalogue reports Level 2 without unlocking unsupported actions',()=>{
 const world={closed:false,spawned:true,position:{x:0,y:64,z:0},positionUsable:()=>true,
  commandsEnabled:false,permissionLevel:'member',lifeSenses:{},intelligence:{},clock:()=>1000,
  inventoryLedger:{playerInventory:()=>({known:false,fresh:false,registryKnown:false,unresolvedItemCount:0})}};
 const manifest={worldReady:true,localNavigationReady:true,skills:[
  {name:'follow_player',state:'experimental'},{name:'return_home',state:'experimental'},
  {name:'collect_observed_drops',state:'experimental'},{name:'hotbar_selection',state:'experimental'},
  {name:'mine',state:'manual_experimental'}]};
 const catalog=bedrockNativeSkillCatalog(world,manifest);
 assert.equal(catalog.progression.currentLevel,2);
 for(const definition of DEFINITIONS){const row=catalog.skills.find(skill=>skill.id===definition.id);
  assert.equal(row.progression.level,getSkillProgression(definition.progressionId).level,definition.id);}
 assert.equal(catalog.roadmap.find(item=>item.id==='combat').status,'unsupported');
 assert.equal(catalog.policy.unsupportedSkillsCanExecute,false);
});
