'use strict';
const {searchVoxelAStar,GoalBlock}=require('./runtime/bedrock/navigation/voxel.cjs');
const {octileDistance}=require('./runtime/bedrock/navigation/astar.cjs');
const {estimateStepCost}=require('./runtime/bedrock/navigation/costs.cjs');
const CARDINAL=[[1,0],[-1,0],[0,1],[0,-1]];
const HAZARD_BUFFER=[[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]];
function tileIsSafe(terrain,dimension,x,y,z){
 if(!terrain||typeof terrain.tile!=='function')return false;
 try{if(terrain.tile(dimension,x,y,z)!=='walkable')return false;
  for(const [dx,dz] of HAZARD_BUFFER)if(terrain.tile(dimension,x+dx,y,z+dz)==='hazard')return false;
  return true;}catch{return false;}
}
function hazardBufferClear(terrain,dimension,x,y,z){
 if(typeof terrain?.movementCell!=='function')return tileIsSafe(terrain,dimension,x,y,z);
 try{for(const [dx,dz] of HAZARD_BUFFER)if(terrain.movementCell(dimension,x+dx,y,z+dz)==='hazard')return false;return true;}catch{return false;}
}
function classifyCell(terrain,dimension,x,y,z){
 if(typeof terrain?.movementCell!=='function')return tileIsSafe(terrain,dimension,x,y,z)?'walk':null;
 try{
  if(!hazardBufferClear(terrain,dimension,x,y,z))return null;
  const feet=terrain.movementCell(dimension,x,y,z),head=terrain.movementCell(dimension,x,y+1,z),ground=terrain.movementCell(dimension,x,y-1,z);
  if(feet==='air'&&head==='air'&&ground==='solid'&&tileIsSafe(terrain,dimension,x,y,z))return 'walk';
  if(feet==='water'&&['water','air'].includes(head))return 'water';
  if(['air','climbable'].includes(feet)&&['air','climbable'].includes(head)&&(feet==='climbable'||head==='climbable'))return 'climb';
  return null;
 }catch{return null;}
}
function planLocalRoute(terrain,dimension,start,target,options={}){
 const fail=(reason,expanded=0)=>({status:'unverified',reason,waypoint:null,path:[],expanded,cost:null,executed:false,jump:false,swim:false,climb:false,sprint:false,sprintJump:false});
 if(!terrain||typeof terrain.tile!=='function'||![dimension,start?.x,start?.y,start?.z,target?.x,target?.y,target?.z].every(Number.isFinite))return fail('invalid_position');
 if(!Number.isInteger(dimension)||![0,1,2].includes(dimension))return fail('invalid_dimension');
 const s={x:Math.floor(start.x),y:Math.floor(start.y-1.62+0.01),z:Math.floor(start.z)},g={x:Math.floor(target.x),y:Math.floor(target.y-1.62+0.01),z:Math.floor(target.z)};
 const radius=Math.max(2,Math.min(24,Number.isFinite(options.radius)?Math.floor(options.radius):9));
 const verticalRadius=Math.max(0,Math.min(6,Number.isFinite(options.verticalRadius)?Math.floor(options.verticalRadius):4));
 const blocked=new Set(Array.isArray(options.blockedCells)?options.blockedCells.slice(0,96):[]);
 const typeAt=(x,y,z)=>classifyCell(terrain,dimension,x,y,z);
 const safe=(x,y,z)=>!blocked.has(`${dimension}:${x},${y},${z}`)&&!blocked.has([dimension,x,y,z].join(':'))&&typeAt(x,y,z)!==null;
 if(Math.abs(s.x-g.x)>radius||Math.abs(s.z-g.z)>radius)return fail('target_outside_verified_local_radius');
 if(Math.abs(s.y-g.y)>verticalRadius)return fail('target_outside_verified_vertical_radius');
 if(!safe(s.x,s.y,s.z))return fail('start_not_verified_walkable');
 // A bounded waypoint can land inside a newly observed obstacle even when a
 // valid route exists around it. Try nearby verified endpoints instead of
 // rejecting the whole goal; the A* search still proves every traversed cell.
 const endpointCandidates=[];
 if(safe(g.x,g.y,g.z))endpointCandidates.push(g);
 else{
  // Only detour around a positively observed solid obstruction. Unknown or
  // hazardous terrain remains a hard blocker; nearby air is not evidence that
  // the intended endpoint is safe.
  let endpointTerrain='unknown';
  try{endpointTerrain=terrain.tile(dimension,g.x,g.y,g.z);}catch{}
  if(endpointTerrain!=='blocked')return fail('target_not_verified_walkable');
  for(let ring=1;ring<=2;ring++)for(let dx=-ring;dx<=ring;dx++)for(let dz=-ring;dz<=ring;dz++){
   if(Math.max(Math.abs(dx),Math.abs(dz))!==ring)continue;
   const candidate={x:g.x+dx,y:g.y,z:g.z+dz};
   if(Math.abs(s.x-candidate.x)>radius||Math.abs(s.z-candidate.z)>radius)continue;
   if(safe(candidate.x,candidate.y,candidate.z))endpointCandidates.push(candidate);
  }
  endpointCandidates.sort((a,b)=>
   (Math.abs(b.x-s.x)+Math.abs(b.z-s.z))-(Math.abs(a.x-s.x)+Math.abs(a.z-s.z))||
   (Math.abs(a.x-g.x)+Math.abs(a.z-g.z))-(Math.abs(b.x-g.x)+Math.abs(b.z-g.z)));
 }
 if(!endpointCandidates.length)return fail('target_not_verified_walkable');
 const neighbors=p=>{
  const out=[],from=typeAt(p.x,p.y,p.z);
  for(const [dx,dz] of CARDINAL){
   const x=p.x+dx,z=p.z+dz,y=p.y,to=typeAt(x,y,z);
   if(to&&safe(x,y,z)){
    let mode=null;
    if(from==='walk'&&to==='walk')mode='walk';
    else if((from==='water'||to==='water')&&['walk','water'].includes(from)&&['walk','water'].includes(to))mode='swim';
    else if((from==='climb'||to==='climb')&&['walk','climb'].includes(from)&&['walk','climb'].includes(to))
      mode=from==='climb'&&to==='climb'?'climb':from==='walk'?'climb_attach':'climb_detach';
    if(mode)out.push({position:{x,y,z},mode,verified:true});
   }
   for(const dy of [1,-1]){
    const sy=y+dy,st=typeAt(x,sy,z);
    if(st&&safe(x,sy,z)&&from==='walk'&&st==='walk')out.push({position:{x,y:sy,z},mode:dy>0?'jump':'fall',verified:true});
   }
  }
  // Swim-up and swim-down are both explicit, observed-water transitions.
  const up=typeAt(p.x,p.y+1,p.z);
  if(from==='water'&&up==='water'&&safe(p.x,p.y+1,p.z))out.push({position:{x:p.x,y:p.y+1,z:p.z},mode:'swim',verified:true});
  const down=typeAt(p.x,p.y-1,p.z);
  if(from==='water'&&down==='water'&&safe(p.x,p.y-1,p.z))out.push({position:{x:p.x,y:p.y-1,z:p.z},mode:'swim',verified:true});
  for(const dy of [1,-1]){
   const y=p.y+dy,to=typeAt(p.x,y,p.z);
   if(to&&safe(p.x,y,p.z)&&from==='climb'&&to==='climb')out.push({position:{x:p.x,y,z:p.z},mode:'climb',verified:true});
  }
  return out;
 };
 let result=null,lastFailure=null;
 for(const endpoint of endpointCandidates){
  result=searchVoxelAStar({start:s,goal:new GoalBlock(endpoint.x,endpoint.y,endpoint.z),isStandable:safe,getNeighbors:neighbors,
  canTraverse:(from,to,edge)=>{
   const a=typeAt(from.x,from.y,from.z),b=typeAt(to.x,to.y,to.z),mode=edge?.mode;
   const dx=Math.abs(to.x-from.x),dy=Math.abs(to.y-from.y),dz=Math.abs(to.z-from.z);
   if(mode==='walk')return dx+dz===1&&dy===0&&a==='walk'&&b==='walk';
   // A one-block step-up/down is a diagonal voxel transition: one horizontal
   // cell plus one vertical cell. Keep it distinct from cardinal walking.
   if(mode==='jump'||mode==='fall')return dx+dz===1&&dy===1&&a==='walk'&&b==='walk';
   if(mode==='swim')return ((dx+dz===1&&dy===0)||(dx+dz===0&&Math.abs(dy)===1))&&
     (a==='water'||b==='water')&&['water','walk'].includes(a)&&['water','walk'].includes(b);
   if(mode==='climb')return a==='climb'&&b==='climb'&&dx+dz===0&&Math.abs(dy)===1;
   if(mode==='climb_attach')return a==='walk'&&b==='climb'&&dy===0&&dx+dz===1;
   if(mode==='climb_detach')return a==='climb'&&b==='walk'&&dy===0&&dx+dz===1;
   return false;
  },
  cost:(from,to,edge)=>estimateStepCost({mode:['climb_attach','climb_detach'].includes(edge?.mode)?'climb':edge?.mode,verified:edge?.verified===true}),
  horizontalRadius:radius,verticalRadius,maxExpanded:options.maxExpanded??768,maxPath:options.maxPathLength??96});
  if(result.status==='preview'&&result.path.length>=2)break;
  lastFailure=result;
 }
 if(!result||result.status!=='preview')return fail(lastFailure?.reason??'no_verified_endpoint_route',lastFailure?.expanded??0);
 if(result.path.length<2)return fail('target_already_reached',result.expanded);
 for(let i=0;i<result.path.length;i++){
  const p=result.path[i];if(!safe(p.x,p.y,p.z))return fail('route_cell_not_safe',result.expanded);
  if(i>0){
   const prev=result.path[i-1],dx=Math.abs(p.x-prev.x)+Math.abs(p.z-prev.z),dy=Math.abs(p.y-prev.y),mode=p.mode;
   const valid=mode==='walk'?(dx===1&&dy===0):
    (mode==='jump'||mode==='fall')?(dx===1&&dy===1):
    mode==='swim'?((dx===1&&dy===0)||(dx===0&&Math.abs(dy)===1)):
    mode==='climb'?(dx===0&&Math.abs(dy)===1):
    (mode==='climb_attach'||mode==='climb_detach')?(dx===1&&dy===0):false;
   if(!valid)return fail('route_discontinuous',result.expanded);
  }
 }
 const path=result.path.map(p=>({x:p.x+0.5,y:p.y+1.62,z:p.z+0.5,mode:p.mode??'start'}));
 const first=path[1],waypointMode=first.mode,jump=waypointMode==='jump',swim=waypointMode==='swim';
 const climb=['climb','climb_attach','climb_detach'].includes(waypointMode);
 const straight=nodes=>nodes.length>=4&&nodes.every(p=>Math.abs(p.y-nodes[0].y)<0.01)&&
  nodes.slice(1).every((p,i)=>Math.abs(p.x-nodes[i].x)+Math.abs(p.z-nodes[i].z)===1)&&
  nodes.slice(2).every((p,i)=>p.x-nodes[i+1].x===nodes[1].x-nodes[0].x&&p.z-nodes[i+1].z===nodes[1].z-nodes[0].z);
 const sprint=waypointMode==='walk'&&straight(path.slice(0,4));
 const sprintJump=jump&&path.length>=5&&path.slice(2,5).every(p=>p.mode==='walk')&&straight(path.slice(1,5));
 return {status:'route_found',reason:'verified_voxel_route_found',waypoint:{x:first.x,y:first.y,z:first.z},waypointMode,path,expanded:result.expanded,cost:result.cost,executed:false,jump,swim,climb,sprint:sprint||sprintJump,sprintJump};
}
module.exports={planLocalRoute,tileIsSafe,octileDistance,classifyCell};
