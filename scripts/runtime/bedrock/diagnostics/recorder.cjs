'use strict';

const ALLOWED=new Set(['status','inspect','plan_obtain','plan_follow','plan_return','plan_collect','plan_workflow','manual_move','manual_stop','stop_movement','agent_start','agent_stop','learning_start','learning_stop','native_skill_start','verified_step','experimental_break','immediate_respawn','autonomy_follow','follow_player','autonomy_stop','odyssey_observe','odyssey_execute']);
const PACKET_FIELDS=new Set(['position','delta','move_vector','input_data','input_mode','play_mode','interaction_model','yaw','pitch','head_yaw','tick','current_tick','dimension','window_id','container_id','slot','selected_slot','count','network_id','runtime_entity_id','runtime_id','block_position','block_runtime_id','movement_authority','on_ground','teleport','state','mode','action_type','movement_type','reason','status','entryCount','recordCount']);
function safeSummary(input={}) {
  const output={};
  for(const [key,value] of Object.entries(input??{})){
    if(!PACKET_FIELDS.has(key))continue;
    if(typeof value==='boolean'||(typeof value==='number'&&Number.isFinite(value))||
      (typeof value==='string'&&value.length<=96)){
      output[key]=value;continue;
    }
    if(value&&typeof value==='object'&&!Array.isArray(value)&&
      ['x','y','z'].every(axis=>Number.isFinite(value[axis]))){
      output[key]={x:value.x,y:value.y,z:value.z};continue;
    }
    if(Array.isArray(value)&&value.length<=32&&value.every(v=>typeof v==='string'&&v.length<=48))
      output[key]=value.slice();
  }
  return output;
}
class RuntimeRecorder {
  constructor(options={}) {
    this.clock=options.clock??Date.now;
    this.capacity=Math.max(16,Math.min(512,options.capacity??128));
    this.packetCapacity=Math.max(16,Math.min(128,options.packetCapacity??64));
    this.events=[];this.packetEvents=[];this.sequence=0;this.packetSequence=0;
  }
  recordCommand(command,result) {
    const action=ALLOWED.has(command?.action)?command.action:'unknown';
    const statuses=new Set(['ok','accepted','preview','blocked','rejected','failed','running']);
    const status=statuses.has(result?.status)?result.status:'unknown';
    const reason=typeof result?.reason==='string'?result.reason.slice(0,96):'unspecified';
    const requestId=typeof command?.requestId==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(command.requestId)?command.requestId:null;
    const event={action,status,reason,requestId,serverVerified:result?.serverVerified===true};
    for(const key of ['inputReceivedAt','dispatchedAt','serverAckAt','postconditionVerifiedAt'])
      if(Number.isFinite(result?.[key]))event[key]=result[key];
    this.push(event);
  }
  recordPacket(direction,type,summary={}) {
    if(!['in','out'].includes(direction)||typeof type!=='string'||!/^[a-zA-Z0-9_]{1,64}$/.test(type))return false;
    this.packetEvents.push({sequence:++this.packetSequence,at:this.clock(),direction,type,summary:safeSummary(summary)});
    if(this.packetEvents.length>this.packetCapacity)this.packetEvents.shift();
    return true;
  }
  recordSystem(type,detail={}) {
    const allowed=new Set(['session_started','session_closed','protocol_warning','task_outcome','movement_watchdog','action_recovery']);
    this.push({type:allowed.has(type)?type:'system_event',outcome:typeof detail.outcome==='string'?detail.outcome.slice(0,48):null,reason:typeof detail.reason==='string'?detail.reason.slice(0,96):null});
  }
  push(event) {
    this.events.push({sequence:++this.sequence,at:this.clock(),...event});
    if(this.events.length>this.capacity)this.events.shift();
  }
  snapshot(limit=32) {
    return this.events.slice(-Math.max(0,Math.min(this.capacity,limit))).map(x=>({...x}));
  }
  packetSnapshot(limit=32) {
    return this.packetEvents.slice(-Math.max(0,Math.min(this.packetCapacity,limit))).map(x=>({...x,summary:{...x.summary}}));
  }
  clear(){this.events=[];this.packetEvents=[];}
}
module.exports={RuntimeRecorder,ALLOWED,PACKET_FIELDS,safeSummary};
