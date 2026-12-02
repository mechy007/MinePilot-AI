'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {CapabilityRecoveryEngine}=require('../recovery/engine.cjs');
const {ActionRecoveryCoordinator}=require('../recovery/action-coordinator.cjs');
const {RuntimeRecorder}=require('../diagnostics/recorder.cjs');
const {createRuntimeExtensions}=require('../index.cjs');
const {StuckRecovery}=require('../navigation/stuck-recovery.cjs');
const {detectCompatibility,selectAdapter}=require('../compatibility/adapter-selector.cjs');
const {WorldKnowledgeStore}=require('../world/knowledge-store.cjs');
const {createWorldPerception}=require('../world/perception.cjs');
const {BoundedTaskRunner}=require('../tasks/runner.cjs');
const {TaskExecutionCoordinator}=require('../tasks/execution-coordinator.cjs');
test('capability gate reports missing requirements and chooses only compatible strategy',()=>{
 const e=new CapabilityRecoveryEngine({clock:()=>5000});
 const partial=e.assess({sessionOpen:true,spawned:true});
 assert.deepEqual(partial.missing,['movement','terrain','inventory','recipeCatalog']);
 const full={sessionOpen:true,spawned:true,movementCapability:'ready',terrainReady:true,inventoryFresh:true,recipeCatalogFresh:true};
 assert.equal(e.assess(full).canExecute,true);
 assert.equal(e.choose(full,[{id:'move',requires:['movement'],run(){}}]).strategy,'move');
});
test('recovery attempts are bounded and cooldown protected',()=>{
 let now=5000;const e=new CapabilityRecoveryEngine({clock:()=>now,maxAttempts:2,cooldownMs:1000});
 assert.equal(e.recordAttempt('path',{status:'failed'}).allowed,true);
 assert.equal(e.recordAttempt('path',{status:'failed'}).allowed,false);
 now+=1000;assert.equal(e.recordAttempt('path',{status:'failed'}).allowed,false);
 assert.equal(e.recordAttempt('other',{status:'failed'}).allowed,true);
});
test('stuck recovery detects no horizontal progress but ignores neutral or corrected movement',()=>{
 let now=1000;const s=new StuckRecovery({clock:()=>now,windowMs:5000,threshold:4,minProgress:0.1});
 let result;for(let i=0;i<4;i++){result=s.observe({position:{x:1+i*.001,y:64,z:1},inputActive:true,at:now});now+=1000;}
 assert.equal(result.stuck,true);assert.equal(result.executable,false);
 assert.equal(s.observe({position:{x:1,y:64,z:1},inputActive:false}).stuck,false);
 assert.equal(s.snapshot().automaticMovementMutation,false);
});
test('version selector fails closed for unknown or partial version metadata',()=>{
 assert.equal(detectCompatibility({gameVersion:'1.26.66.1',protocol:2225}).verified,false);
 assert.equal(detectCompatibility({gameVersion:'1.26.60',protocol:2225}).verified,true);
 assert.equal(detectCompatibility({protocol:2225}).verified,false);
 assert.equal(selectAdapter({gameVersion:'1.26.66.1',protocol:2225},[{id:'bedrock-protocol-pinned',validate:()=>true}]).usable,false);
});
test('world perception marks observations stale and only returns observed entities',()=>{
 let now=1000;const store=new WorldKnowledgeStore({clock:()=>now});
 store.apply({type:'world.session.started',dimension:0,at:now});
 store.apply({type:'world.block.updated',dimension:0,position:{x:1,y:2,z:3},runtimeId:7,at:now});
 store.apply({type:'world.entity.added',dimension:0,entityId:'42',entityType:'mob',position:{x:2,y:2,z:3},at:now});
 const p=createWorldPerception(store,{clock:()=>now,maxAgeMs:500});
 assert.equal(p.blockObservation(0,1,2,3).status,'observed');
 assert.equal(p.nearbyEntities({x:1,y:2,z:3}).entities.length,1);
 now=2000;assert.equal(p.blockObservation(0,1,2,3).status,'stale');
 store.close();
});
test('task execution coordinator requires capabilities and server-observed outcomes',async()=>{
 const runner=new BoundedTaskRunner();let verified=false;
 const capabilities=new CapabilityRecoveryEngine();
 const adapter={snapshot:()=>({sessionOpen:true,spawned:true,movementCapability:'ready',terrainReady:true,inventoryFresh:true,recipeCatalogFresh:true}),
  async executeIntent(){return {status:'accepted'};},async verifyOutcome(){return {status:'succeeded',serverObservedSuccess:verified};}};
 const c=new TaskExecutionCoordinator({runner,capabilities,adapter});
 const task={id:'test',steps:[{type:'wait_for_observation'}]};
 assert.equal((await c.execute(task)).status,'failed');
 verified=true;assert.equal((await c.execute(task)).status,'completed');
});

test('action recovery verifies server postconditions and never retries ambiguous dispatches',()=>{
 let now=1000;const r=new ActionRecoveryCoordinator({clock:()=>now,timeoutMs:1000,maxRetries:1});
 r.begin({requestId:'sent-action',action:'place_block',preconditionFingerprint:'world:1'});
 r.markDispatched('sent-action','sent');now+=1001;r.expire();
 assert.equal(r.find('sent-action').status,'uncertain');
 assert.equal(r.retryDecision('sent-action',{delivery:'not_sent',preconditionsFresh:true,preconditionFingerprint:'world:1'}).allowed,false);
});
test('action recovery retries only proven not-sent requests with fresh unchanged preconditions',()=>{
 let now=5000;const r=new ActionRecoveryCoordinator({clock:()=>now,maxRetries:1,cooldownMs:500});
 r.begin({requestId:'busy-transfer',action:'inventory_transfer',preconditionFingerprint:'inventory:7:12'});
 r.markDispatched('busy-transfer','not_sent');
 const evidence={delivery:'not_sent',preconditionsFresh:true,preconditionFingerprint:'inventory:7:12'};
 assert.equal(r.retryDecision('busy-transfer',evidence).allowed,true);
 assert.equal(r.retryDecision('busy-transfer',evidence).reason,'safe_retry_budget_exhausted');
 r.begin({requestId:'stale-transfer',action:'inventory_transfer',preconditionFingerprint:'inventory:7:12'});
 r.markDispatched('stale-transfer','not_sent');
 assert.equal(r.retryDecision('stale-transfer',{...evidence,preconditionsFresh:false}).reason,'fresh_matching_preconditions_required');
});
test('action recovery requires acknowledgement and verified postcondition',()=>{
 let now=7000;const r=new ActionRecoveryCoordinator({clock:()=>now});
 r.begin({requestId:'verified-place',action:'place_block'});r.markDispatched('verified-place','sent');
 r.acknowledge('verified-place',true,now+10);
 const result=r.verify('verified-place',{serverObserved:true,postconditionVerified:true,observedAt:now+20});
 assert.equal(result.status,'verified');
});
test('stuck detection treats vertical ladder and swimming progress as movement',()=>{
 let now=1000;const s=new StuckRecovery({clock:()=>now,windowMs:5000,threshold:4,minProgress:0.12});let result;
 for(let i=0;i<4;i++){result=s.observe({position:{x:1,y:64+i*0.2,z:1},inputActive:true,at:now});now+=1000;}
 assert.equal(result.stuck,false);assert.equal(result.reason,'progress_detected');
});
test('two-hour simulated runtime keeps packet and recovery telemetry bounded',()=>{
 let now=1000;const recorder=new RuntimeRecorder({clock:()=>now,capacity:32,packetCapacity:16});
 const recovery=new ActionRecoveryCoordinator({clock:()=>now,maxHistory:16});
 const stuck=new StuckRecovery({clock:()=>now});
 for(let tick=0;tick<72000;tick++){
  now+=100;
  recorder.recordPacket('out','player_auth_input',{tick,position:{x:tick/1000,y:64,z:0},xuid:'private'});
  if(tick%1000===0){const id='soak_'+tick;recovery.begin({requestId:id,action:'manual_move',preconditionFingerprint:'soak'});recovery.markDispatched(id,'not_sent');}
  stuck.observe({position:{x:0,y:64,z:0},inputActive:false,at:now});
 }
 assert.equal(recorder.packetSnapshot().length,16);
 assert.equal(recorder.snapshot().length,0);
 assert.equal(recovery.snapshot().recent.length,16);
 assert.equal(stuck.snapshot().samples,0);
 assert.equal(JSON.stringify(recorder.packetSnapshot()).includes('private'),false);
});

test('runtime packet recorder captures bounded input and server summaries without identities',()=>{
 let now=1000;const recorder=new RuntimeRecorder({clock:()=>now,packetCapacity:2});
 recorder.recordPacket('out','player_auth_input',{
  position:{x:1,y:64,z:2},input_data:['up','jump'],tick:42,xuid:'private-xuid'
 });
 now+=100;recorder.recordPacket('in','move_player',{
  position:{x:1.2,y:64,z:2},runtime_entity_id:7,gamertag:'private-name'
 });
 now+=100;recorder.recordPacket('in','inventory_slot',{slot:0,count:3,access_token:'private-token'});
 const packets=recorder.packetSnapshot();
 assert.equal(packets.length,3);
 assert.equal(packets.some(packet=>packet.direction==='in'&&packet.type==='move_player'&&
  packet.summary.runtime_entity_id===7),true);
 const serialized=JSON.stringify(packets);
 for(const secret of ['private-xuid','private-name','private-token','access_token'])
  assert.equal(serialized.includes(secret),false);
});

test('live runtime extension correlates a bridge command with server-confirmed completion',()=>{
 let now=9000;const runtime=createRuntimeExtensions({clock:()=>now});
 const bridge={dimension:0,position:{x:1,y:64,z:2},
  inventoryLedger:{playerInventory:()=>({generation:2,revision:4})}};
 const command={requestId:'runtime-place-1',action:'odyssey_execute',primitive:'placeBlock'};
 assert.equal(runtime.beginAction(command,bridge).status,'pending');
 runtime.recordCommand(command,{status:'accepted',reason:'queued'});
 now+=100;
 runtime.completeAction({requestId:command.requestId,status:'ok',
  serverAcknowledged:true,postconditionVerified:true,serverAckAt:now-10,
  postconditionVerifiedAt:now,completedAt:now});
 const snapshot=runtime.snapshot();
 assert.equal(snapshot.actionRecovery.pending.length,0);
 assert.equal(snapshot.actionRecovery.recent.at(-1).status,'verified');
 assert.equal(snapshot.actionRecovery.recent.at(-1).reason,'server_observed_postcondition_verified');
 runtime.close();
});

test('movement watchdog ignores short no-progress bursts before its observation window elapses',()=>{
 let now=1000;const stuck=new StuckRecovery({clock:()=>now,threshold:5,minObservationMs:3000});
 let result;
 for(let i=0;i<5;i++){result=stuck.observe({position:{x:1,y:64,z:1},inputActive:true,at:now});now+=100;}
 assert.equal(result.stuck,false);
 assert.equal(result.reason,'insufficient_observation_window');
});

test('live bridge watchdog retains the full 3 second window at 100 ms control cadence',()=>{
 let now=1000;
 const runtime=createRuntimeExtensions({clock:()=>now});
 const position={x:1,y:64,z:1};
 const bridge={
  closed:false,spawned:true,dimension:0,position,
  movement:{
   snapshot:()=>({active:true,lastNonNeutralAt:now,corrections:0,predictedPosition:position}),
   capability:()=> 'ready'
  },
  terrain:{
   snapshot:()=>({decodedSections:1,collisionClassificationReady:true}),
   tile:()=> 'walkable'
  },
  inventoryLedger:{
   playerInventory:()=>({known:true,fresh:true,fullSnapshotFresh:true,registryKnown:true,
    unresolvedItemCount:0,observedAt:now,items:[]})
  },
  recipeCatalog:{snapshot:()=>({observedAt:now,ageMs:0})}
 };
 let assessment;
 for(let tick=0;tick<=30;tick++){
  assessment=runtime.observeBridge(bridge);
  now+=100;
 }
 assert.equal(assessment.stuckRecovery.stuck,true);
 assert.equal(assessment.stuckRecovery.reason,'movement_input_without_server_progress');
 assert.equal(assessment.stuckRecovery.spanMs,3000);
 assert.equal(assessment.stuckRecovery.samples,31);
 assert.equal(runtime.snapshot().stuckRecovery.samples,31);
 runtime.close();
});

test('action recovery bounds retry-key and circuit-breaker registries over long sessions',()=>{
 let now=1000;
 const r=new ActionRecoveryCoordinator({clock:()=>now,maxRetryKeys:16,maxBreakers:8,maxTotalRetryAuthorizations:16});
 for(let i=0;i<40;i++){
  const id='retry_'+i,action='retry_action_'+i,fingerprint='inventory_'+i;
  r.begin({requestId:id,action,preconditionFingerprint:fingerprint});
  r.markDispatched(id,'not_sent');
  r.retryDecision(id,{delivery:'not_sent',preconditionsFresh:true,preconditionFingerprint:fingerprint});
 }
 for(let i=0;i<24;i++){
  const id='fail_'+i,action='failing_action_'+i;
  r.begin({requestId:id,action});r.markDispatched(id,'sent');r.fail(id,{reason:'ambiguous'});
 }
 const snapshot=r.snapshot();
 assert.equal(snapshot.retryKeys,16);
 assert.equal(snapshot.breakers.length,8);
 assert.equal(snapshot.maxRetryKeys,16);
 assert.equal(snapshot.maxBreakers,8);
 assert.equal(snapshot.totalRetryAuthorizations,16);
 assert.equal(snapshot.maxTotalRetryAuthorizations,16);
});

test('full recovery capacity does not consume a half-open circuit-breaker probe',()=>{
 let now=1000;const r=new ActionRecoveryCoordinator({clock:()=>now,failureThreshold:2,breakerCooldownMs:1000,maxPending:8});
 for(let i=1;i<=2;i++){const id='probe_fail_'+i;r.begin({requestId:id,action:'probe_action'});r.markDispatched(id,'sent');r.fail(id,{reason:'timeout'});}
 now+=1000;
 for(let i=0;i<8;i++)r.begin({requestId:'capacity_'+i,action:'other_'+i});
 assert.equal(r.begin({requestId:'probe_full',action:'probe_action'}).reason,'action_recovery_capacity_reached');
 assert.equal(r.snapshot().breakers.find(x=>x.action==='probe_action').probeActive,false);
 r.cancel('capacity_0');
 assert.equal(r.begin({requestId:'probe_available',action:'probe_action'}).status,'pending');
 assert.equal(r.snapshot().breakers.find(x=>x.action==='probe_action').probeActive,true);
});

test('action recovery rejects a postcondition timestamp that predates server acknowledgement',()=>{
 let now=8000;const r=new ActionRecoveryCoordinator({clock:()=>now});
 r.begin({requestId:'out-of-order-evidence',action:'place_block'});
 r.markDispatched('out-of-order-evidence','sent');
 r.acknowledge('out-of-order-evidence',true,now+20);
 const result=r.verify('out-of-order-evidence',{
  serverObserved:true,postconditionVerified:true,observedAt:now+10
 });
 assert.equal(result.status,'uncertain');
 assert.equal(result.reason,'authoritative_postcondition_evidence_missing');
});
