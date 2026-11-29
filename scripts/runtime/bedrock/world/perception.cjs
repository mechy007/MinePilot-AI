'use strict';
const HOSTILE=new Set(['zombie','husk','drowned','skeleton','stray','bogged','creeper','spider','cave_spider','witch','pillager','vindicator','ravager','phantom','slime','magma_cube','blaze','ghast','piglin_brute','wither_skeleton','warden']);
const PASSIVE=new Set(['cow','mooshroom','sheep','pig','chicken','rabbit','horse','donkey','mule','llama','trader_llama','cat','ocelot','parrot','turtle','fox','axolotl','allay','sniffer','camel','armadillo','goat','squid','glow_squid','cod','salmon','tropical_fish','pufferfish','bat','villager']);
const NEUTRAL=new Set(['wolf','bee','enderman','piglin','polar_bear','dolphin','iron_golem']);
const identifier=value=>typeof value==='string'?value.replace(/^minecraft:/,'').toLowerCase():'';
function classifyEntity(entity){
 if(entity.entityType==='player')return 'player';
 if(entity.entityType==='item_drop')return 'item_drop';
 if(entity.entityType!=='mob')return 'unknown';
 const name=identifier(entity.identifier);
 if(HOSTILE.has(name))return 'hostile';
 if(PASSIVE.has(name))return 'passive';
 if(NEUTRAL.has(name))return 'neutral';
 return 'unknown';
}
const LAYERS=[
 {id:'primary',power:'maximum',role:'immediate_safety_and_footing',radius:3,stride:1,verticalOffsets:[0,1,-1],entityRadius:8},
 {id:'secondary',power:'high',role:'tactical_surroundings_and_route_shape',radius:7,stride:3,verticalOffsets:[0,1,-1],entityRadius:28},
 {id:'tertiary',power:'strategic',role:'wide_area_patterns_and_exploration_context',radius:15,stride:5,verticalOffsets:[0],entityRadius:64}
];
function countEntities(entities){
 const counts={players:0,hostiles:0,passive:0,neutral:0,drops:0,unknown:0};
 for(const e of entities){const key={player:'players',hostile:'hostiles',passive:'passive',neutral:'neutral',item_drop:'drops'}[e.classification]??'unknown';counts[key]++;}
 return counts;
}
function analyzeLayer(config,terrain,dimension,position,entities){
 const result={id:config.id,power:config.power,role:config.role,radius:config.radius,samplingStride:config.stride,
  verticalBands:config.verticalOffsets.slice(),status:'unknown',sampledCells:0,walkable:0,blocked:0,hazard:0,unknown:0,
  coverage:0,levels:{},entityCount:entities.length,entities:countEntities(entities)};
 if(!terrain||typeof terrain.tile!=='function'){result.reason='verified_terrain_unavailable';return result;}
 const baseY=Math.floor(position.y-1.62+0.01);
 const coordinates=[...new Set(Array.from({length:Math.floor(config.radius/config.stride)*2+1},
  (_,index)=>(index-Math.floor(config.radius/config.stride))*config.stride).concat([0]))];
 for(const offset of config.verticalOffsets){
  const level={offset,walkable:0,blocked:0,hazard:0,unknown:0};
  for(const dx of coordinates){
   for(const dz of coordinates){
    let tile='unknown';
    try{tile=terrain.tile(dimension,Math.floor(position.x)+dx,baseY+offset,Math.floor(position.z)+dz);}catch{}
    if(!['walkable','blocked','hazard'].includes(tile))tile='unknown';
    level[tile]++;result.sampledCells++;
    if(offset===0)result[tile]++;
   }
  }
  result.levels[String(offset)]=level;
 }
 const surface=result.levels['0'];
 const known=result.walkable+result.blocked+result.hazard;
 const surfaceSamples=surface?surface.walkable+surface.blocked+surface.hazard+surface.unknown:0;
 result.surfaceSampledCells=surfaceSamples;
 result.coverage=surfaceSamples?Number((known/surfaceSamples).toFixed(3)):0;
 result.status=result.unknown===0?'observed':known>0?'partial':'unknown';
 result.risk={hazards:result.hazard,obstructions:result.blocked,unknown:result.unknown,
  immediateThreats:result.entities.hostiles+result.entities.players};
 return result;
}
function createWorldPerception(store,options={}){
 const clock=options.clock??Date.now,maxAgeMs=Math.max(250,Math.min(30000,options.maxAgeMs??5000));
 const maxEntityAgeMs=Math.max(1000,Math.min(60000,options.maxEntityAgeMs??15000));
 return {
  nearbyEntities(position,query={}){
   if(!store||typeof store.nearestEntities!=='function')return {status:'unavailable',entities:[],reason:'world_knowledge_store_unavailable'};
   if(!position||!['x','y','z'].every(k=>Number.isFinite(position[k])))return {status:'unavailable',entities:[],reason:'position_unavailable'};
   const now=clock();
   const result=store.nearestEntities(position,{...query,limit:Math.min(32,query.limit??16)});
   const entities=[];let staleExcluded=0;
   for(const e of result){
    if(!e?.position||!['x','y','z'].every(k=>Number.isFinite(e.position[k])))continue;
    const ageMs=Number.isFinite(e.ageMs)?e.ageMs:(Number.isFinite(e.seenAt)?now-e.seenAt:null);
    if(ageMs===null||ageMs<0||ageMs>maxEntityAgeMs){staleExcluded++;continue;}
    entities.push({...e,distance:Math.hypot(e.position.x-position.x,e.position.y-position.y,e.position.z-position.z),classification:classifyEntity(e),ageMs,fresh:true,serverObserved:true});
   }
   return {status:'ok',entities,staleExcluded,observedCount:result.length,freshCount:entities.length,observedOnly:true};
  },
  blockObservation(dimension,x,y,z){
   const v=store?.getBlockUpdate?.(dimension,x,y,z);if(!v)return {status:'unknown',reason:'block_not_observed'};
   const ageMs=clock()-v.at;if(ageMs<0||ageMs>maxAgeMs)return {status:'stale',ageMs,reason:'block_observation_expired'};
   return {status:'observed',runtimeId:v.runtimeId,ageMs,serverObserved:true};
  },
  freshness(){
   const at=store?.snapshot?.()?.lastSpatialObservationAt??null,ageMs=at==null?null:clock()-at;
   return {fresh:ageMs!==null&&ageMs>=0&&ageMs<=maxAgeMs,ageMs,maxAgeMs,lastSpatialObservationAt:at};
  },
  snapshot(input={}){
   const {position,dimension,terrain}=input,freshness=this.freshness();
   if(!position||!['x','y','z'].every(k=>Number.isFinite(position[k]))||!Number.isInteger(dimension)||dimension<0||dimension>2)
    return {status:'unavailable',reason:'world_position_or_dimension_unavailable',freshness,entities:[],
     terrain:{status:'unknown',sampledCells:0,walkable:0,blocked:0,hazard:0,unknown:0},
     layers:Object.fromEntries(LAYERS.map(layer=>[layer.id,{id:layer.id,power:layer.power,status:'unavailable',reason:'world_position_or_dimension_unavailable'}]))};
   const radius=Math.max(1,Math.min(8,Number.isFinite(input.radius)?Math.floor(input.radius):4));
   // One bounded entity read feeds the summary and every analysis layer.
   const entitySnapshot=this.nearbyEntities(position,{dimension,radius:64,limit:32});
   const allEntities=entitySnapshot.entities??[];
   const summaryRadius=Math.min(64,radius*4);
   const entities=allEntities.filter(entity=>entity.distance<=summaryRadius);
   const terrainSummary={status:'unknown',radius,sampledCells:0,walkable:0,blocked:0,hazard:0,unknown:0,levels:{}};
   if(terrain&&typeof terrain.tile==='function'){
    const baseY=Math.floor(position.y-1.62+0.01);
    for(const offset of [0,1,-1]){
     const level={offset,walkable:0,blocked:0,hazard:0,unknown:0};
     for(let dx=-radius;dx<=radius;dx++)for(let dz=-radius;dz<=radius;dz++){
      let tile='unknown';try{tile=terrain.tile(dimension,Math.floor(position.x)+dx,baseY+offset,Math.floor(position.z)+dz);}catch{}
      if(!['walkable','blocked','hazard'].includes(tile))tile='unknown';
      level[tile]++;if(offset===0)terrainSummary[tile]++;
     }
     terrainSummary.levels[String(offset)]=level;
    }
    terrainSummary.sampledCells=(radius*2+1)**2;terrainSummary.status=terrainSummary.unknown===0?'observed':'partial';
   }
   const counts=countEntities(entities);
   // All layers consume the same position, dimension and observation generation.
   // Sampling resolution and scope differ; no layer invents unseen terrain.
   const layers={};
   for(const config of LAYERS){
    const nearby=allEntities.filter(entity=>entity.distance<=config.entityRadius);
    layers[config.id]=analyzeLayer(config,terrain,dimension,position,nearby);
    layers[config.id].freshness={...freshness};
    layers[config.id].entityObservation={fresh:nearby.length,staleExcluded:entitySnapshot.staleExcluded??0};
   }
   return {status:freshness.fresh?'observed':'stale',reason:freshness.fresh?'fresh_server_observations':'spatial_observation_stale',
    observedOnly:true,dimension,freshness,entityCount:entities.length,counts,entities,terrain:terrainSummary,layers,
    analysis:{mode:'same_snapshot_multi_resolution',layers:['primary','secondary','tertiary'],entitySnapshotReads:1,staleEntitiesExcluded:entitySnapshot.staleExcluded??0,entityMaxAgeMs,unknownTerrainPolicy:'never_assume_safe'}};
  }
 };
}
module.exports={createWorldPerception,classifyEntity,LAYERS};
