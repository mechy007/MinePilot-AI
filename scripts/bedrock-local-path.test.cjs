'use strict';
const assert=require('node:assert/strict');const {test}=require('node:test');
const {planLocalRoute,octileDistance}=require('./bedrock-local-path.cjs');
const key=(x,y,z)=>[x,y,z].join(',');
function world({walkable=null,blocked=new Set(),unknown=new Set(),hazard=new Set()}={}){
 return {tile(_d,x,y,z){const k=key(x,y,z);if(hazard.has(k))return 'hazard';if(blocked.has(k))return 'blocked';
  if(unknown.has(k))return 'unknown';return walkable===null||walkable.has(k)?'walkable':'unknown';}};
}
const pos=(x,z,y=65.62)=>({x:x+0.5,y,z:z+0.5}),cell=(x,y,z)=>key(x,y,z);
test('voxel A* returns bounded cardinal paths and does not cut diagonally',()=>{
 const r=planLocalRoute(world(),0,pos(0,0),pos(3,3));assert.equal(r.status,'route_found',r.reason);assert.equal(r.path.length,7);
 for(let i=1;i<r.path.length;i++)assert.equal(Math.abs(Math.floor(r.path[i-1].x)-Math.floor(r.path[i].x))+
  Math.abs(Math.floor(r.path[i-1].z)-Math.floor(r.path[i].z)),1);
 assert.equal(r.executed,false);assert.equal(r.jump,false);assert.equal(r.cost,6);
});
test('A* routes around blocked cells using observed walkable terrain',()=>{
 const t=world({blocked:new Set([cell(1,64,0),cell(0,64,1)])}),r=planLocalRoute(t,0,pos(0,0),pos(1,1));
 assert.equal(r.status,'route_found');assert.ok(r.path.length>3);
 assert.equal(r.path.some(p=>t.tile(0,Math.floor(p.x),Math.floor(p.y-1.62),Math.floor(p.z))==='blocked'),false);
});
test('unknown destination terrain is rejected without guessing',()=>{
 const r=planLocalRoute(world({unknown:new Set([cell(1,64,1)])}),0,pos(0,0),pos(1,1));
 assert.equal(r.status,'unverified');assert.equal(r.reason,'target_not_verified_walkable');
});
test('one-block rise produces a jump-enabled first step',()=>{
 const t=world({walkable:new Set([cell(0,64,0),cell(1,65,0),cell(2,65,0)])});
 const r=planLocalRoute(t,0,pos(0,0),pos(2,0,66.62));assert.equal(r.status,'route_found',r.reason);
 assert.equal(r.jump,true);assert.equal(r.waypointMode,'jump');assert.equal(r.path[1].y,66.62);
});
test('one-block descent is allowed while a sudden two-block drop is rejected',()=>{
 const down=world({walkable:new Set([cell(0,65,0),cell(1,64,0)])});
 const r=planLocalRoute(down,0,pos(0,0,66.62),pos(1,0,65.62));
 assert.equal(r.status,'route_found',r.reason);assert.equal(r.waypointMode,'fall');
 const cliff=world({walkable:new Set([cell(0,65,0),cell(1,63,0)])});
 assert.equal(planLocalRoute(cliff,0,pos(0,0,66.62),pos(1,0,64.62)).status,'unverified');
});
test('hazards remain hard route barriers',()=>{
 const t=world({walkable:new Set([cell(0,64,0),cell(1,64,0),cell(2,64,0)]),hazard:new Set([cell(1,64,0)])});
 assert.equal(planLocalRoute(t,0,pos(0,0),pos(2,0)).status,'unverified');
});
test('search and path budgets remain bounded',()=>{
 const r=planLocalRoute(world(),0,pos(0,0),pos(24,24),{radius:24,maxExpanded:16});
 assert.equal(r.status,'unverified');assert.equal(r.reason,'search_budget_exceeded');assert.ok(r.expanded<=16);
});
test('octile heuristic remains correct for straight and diagonal distances',()=>{
 assert.equal(octileDistance(4,0),4);assert.ok(Math.abs(octileDistance(4,4)-4*Math.SQRT2)<1e-9);
});


test('long verified straight corridor exposes an automated sprint intent',()=>{
 const r=planLocalRoute(world(),0,pos(0,0),pos(4,0));
 assert.equal(r.status,'route_found');assert.equal(r.sprint,true);assert.equal(r.sprintJump,false);
});

test('verified step-up followed by a straight corridor exposes sprint-jump intent',()=>{
 const t=world({walkable:new Set([cell(0,64,0),cell(1,65,0),cell(2,65,0),cell(3,65,0),cell(4,65,0)])});
 const r=planLocalRoute(t,0,pos(0,0),pos(4,0,66.62));
 assert.equal(r.status,'route_found',r.reason);assert.equal(r.jump,true);assert.equal(r.sprintJump,true);
});

test('mode-aware terrain routes through exact observed water cells only',()=>{
 const kinds=new Map();
 for(let x=0;x<=2;x++)for(let y=63;y<=65;y++)kinds.set(cell(x,y,0),y===63?'solid':y===64?'water':'air');
 const t={tile(_d,x,y,z){const k=kinds.get(cell(x,y,z));return k==='solid'?'blocked':'walkable';},
  movementCell(_d,x,y,z){return kinds.get(cell(x,y,z))??null;}};
 const r=planLocalRoute(t,0,pos(0,0),pos(2,0));
 assert.equal(r.status,'route_found');assert.equal(r.swim,true);assert.equal(r.waypointMode,'swim');
});

test('mode-aware terrain permits vertical motion only through continuous verified ladders',()=>{
 const kinds=new Map();
 for(let y=62;y<=68;y++)kinds.set(cell(0,y,0),y===62?'solid':y<=66?'climbable':'air');
 const t={tile(_d,x,y,z){const k=kinds.get(cell(x,y,z));return k==='solid'?'blocked':'walkable';},
  movementCell(_d,x,y,z){return kinds.get(cell(x,y,z))??null;}};
 const r=planLocalRoute(t,0,pos(0,0,65.62),pos(0,0,67.62));
 assert.equal(r.status,'route_found');assert.equal(r.climb,true);assert.equal(r.waypointMode,'climb');
});

test('mode-aware terrain permits vertical descent through observed continuous water',()=>{
 const kinds=new Map();
 for(let y=62;y<=66;y++)kinds.set(cell(0,y,0),'water');
 const t={tile(){return 'walkable';},
  movementCell(_d,x,y,z){return kinds.get(cell(x,y,z))??null;}};
 const r=planLocalRoute(t,0,pos(0,0,65.62),pos(0,0,64.62));
 assert.equal(r.status,'route_found',r.reason);
 assert.equal(r.swim,true);assert.equal(r.waypointMode,'swim');
 assert.equal(r.waypoint.y,64.62);
});

test('mode-aware terrain permits descending a continuous verified ladder',()=>{
 const kinds=new Map();
 for(let y=61;y<=66;y++)kinds.set(cell(0,y,0),y<=65?'climbable':'air');
 const t={tile(){return 'walkable';},
  movementCell(_d,x,y,z){return kinds.get(cell(x,y,z))??null;}};
 const r=planLocalRoute(t,0,pos(0,0,65.62),pos(0,0,64.62));
 assert.equal(r.status,'route_found',r.reason);
 assert.equal(r.climb,true);assert.equal(r.waypointMode,'climb');
 assert.equal(r.waypoint.y,64.62);
});

test('temporarily blocked waypoints are excluded from route expansion',()=>{
 const r=planLocalRoute(world(),0,pos(0,0),pos(2,0),{blockedCells:['0:1,64,0']});
 assert.equal(r.status,'route_found');
 assert.ok(!r.path.some(p=>Math.floor(p.x)===1&&Math.floor(p.y-1.62)===64&&Math.floor(p.z)===0));
});


test('an obstructed long-horizon waypoint falls back to a nearby verified endpoint and detours',()=>{
 const t=world({blocked:new Set([cell(7,64,0),cell(7,65,0)])});
 const r=planLocalRoute(t,0,pos(0,0),pos(7,0));
 assert.equal(r.status,'route_found',r.reason);
 assert.ok(r.path.length>7,'route should detour around the blocked waypoint');
 assert.equal(r.path.some(p=>Math.floor(p.x)===7&&Math.floor(p.z)===0),false);
});
