'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {BedrockMovementRecovery}=require('./bedrock-movement-recovery.cjs');
test('failed waypoints are dimension-scoped and temporarily blocked from replanning',()=>{
 let now=1000;const recovery=new BedrockMovementRecovery({clock:()=>now,cooldownMs:5000});
 assert.equal(recovery.blockWaypoint(0,{x:1.5,y:65.62,z:2.5},'server_correction_not_verified_progress'),true);
 assert.deepEqual(recovery.blockedCells(),['0:1,64,2']);
 assert.equal(recovery.blockedCells().includes('1:1,64,2'),false);
 assert.equal(recovery.snapshot().lastFailure.reason,'server_correction_not_verified_progress');
 now+=5001;assert.deepEqual(recovery.blockedCells(),[]);
});
test('successful traversal clears only its matching failed waypoint',()=>{
 const recovery=new BedrockMovementRecovery({clock:()=>1000});
 recovery.blockWaypoint(0,{x:1.5,y:65.62,z:2.5});
 recovery.blockWaypoint(0,{x:2.5,y:65.62,z:2.5});
 assert.equal(recovery.clearWaypoint(0,{x:1.5,y:65.62,z:2.5}),true);
 assert.deepEqual(recovery.blockedCells(),['0:2,64,2']);
});
