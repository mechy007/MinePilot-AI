'use strict';
const assert=require('node:assert/strict');
const {test:it}=require('node:test');
const {createWorldPerception,LAYERS}=require('./runtime/bedrock/world/perception.cjs');

function fixture(tile){
 const now=10000;
 const entities=[
  {entityId:'1',entityType:'mob',identifier:'minecraft:zombie',dimension:0,position:{x:2,y:64,z:0},seenAt:now},
  {entityId:'2',entityType:'player',identifier:null,dimension:0,position:{x:20,y:64,z:0},seenAt:now},
  {entityId:'3',entityType:'mob',identifier:'minecraft:cow',dimension:0,position:{x:45,y:64,z:0},seenAt:now}
 ];
 let nearestReads=0;
 const store={
  snapshot:()=>({lastSpatialObservationAt:now}),
  nearestEntities:(position,options={})=>{nearestReads++;return entities
   .filter(e=>e.dimension===(options.dimension??0))
   .map(e=>({...e,ageMs:Number.isFinite(e.seenAt)?now-e.seenAt:0,distance:Math.hypot(e.position.x-position.x,e.position.y-position.y,e.position.z-position.z)}))
   .filter(e=>e.distance<=(options.radius??32)).slice(0,options.limit??32);}
 };
 return {perception:createWorldPerception(store,{clock:()=>now}),terrain:{tile},position:{x:0,y:65.62,z:0},dimension:0,nearestReads:()=>nearestReads,entities};
}

it('runs primary, secondary and tertiary analysis together against one fresh world snapshot',()=>{
 const {perception,terrain,position,dimension}=fixture(()=> 'walkable');
 const result=perception.snapshot({position,dimension,terrain});
 assert.deepEqual(Object.keys(result.layers),['primary','secondary','tertiary']);
 assert.equal(result.analysis.mode,'same_snapshot_multi_resolution');
 assert.equal(result.layers.primary.entities.hostiles,1);
 assert.equal(result.layers.secondary.entities.players,1);
 assert.equal(result.layers.tertiary.entities.passive,1);
 assert.equal(result.layers.primary.radius,3);
 assert.equal(result.layers.secondary.radius,7);
 assert.equal(result.layers.tertiary.radius,15);
 assert.equal(result.layers.primary.power,'maximum');
 assert.equal(result.layers.secondary.power,'high');
 assert.equal(result.layers.tertiary.power,'strategic');
 assert.ok(result.layers.primary.sampledCells>result.layers.secondary.sampledCells);
 assert.ok(result.layers.secondary.sampledCells>result.layers.tertiary.sampledCells);
 assert.ok(result.layers.primary.freshness.fresh);
});

it('preserves unknown terrain instead of promoting it to safe ground',()=>{
 const {perception,terrain,position,dimension}=fixture(()=> 'unknown');
 const result=perception.snapshot({position,dimension,terrain});
 for(const id of ['primary','secondary','tertiary']){
  assert.equal(result.layers[id].status,'unknown');
  assert.equal(result.layers[id].unknown,result.layers[id].levels['0'].unknown);
  assert.equal(result.layers[id].risk.unknown,result.layers[id].unknown);
 }
 assert.equal(result.analysis.unknownTerrainPolicy,'never_assume_safe');
});

it('keeps hazards and blocked cells visible at each analysis depth',()=>{
 const {perception,terrain,position,dimension}=fixture((d,x,y,z)=>x===0&&z===0?'hazard':(x===z&&Math.abs(x)>0&&Math.abs(x)<=5?'blocked':'walkable'));
 const result=perception.snapshot({position,dimension,terrain});
 for(const id of ['primary','secondary','tertiary']){
  assert.ok(result.layers[id].hazard>0);
  assert.ok(result.layers[id].blocked>0);
  assert.ok(result.layers[id].walkable>0);
 }
});

it('uses different spatial analysis profiles rather than three labels on one scan',()=>{
 assert.deepEqual(LAYERS.map(x=>[x.id,x.radius,x.stride,x.verticalOffsets.length]),[
  ['primary',3,1,3],['secondary',7,3,3],['tertiary',15,5,1]
 ]);
});


test('uses one entity read for all layers and excludes stale and future observations',()=>{
 const {perception,terrain,position,dimension,nearestReads,entities}=fixture(()=> 'walkable');
 entities.push(
  {entityId:'4',entityType:'mob',identifier:'minecraft:creeper',dimension:0,position:{x:1,y:64,z:0},seenAt:-10000},
  {entityId:'5',entityType:'mob',identifier:'minecraft:creeper',dimension:0,position:{x:1,y:64,z:0},seenAt:11000}
 );
 const result=perception.snapshot({position,dimension,terrain});
 assert.equal(nearestReads(),1);
 assert.equal(result.analysis.entitySnapshotReads,1);
 assert.equal(result.analysis.staleEntitiesExcluded,2);
 assert.equal(result.layers.primary.entities.hostiles,1);
});
