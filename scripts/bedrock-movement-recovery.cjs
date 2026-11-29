'use strict';
const EYE_HEIGHT=1.62;
function finite3(p){return p&&[p.x,p.y,p.z].every(Number.isFinite);}
class BedrockMovementRecovery{
 constructor(options={}){this.clock=options.clock??Date.now;this.cooldownMs=Number.isInteger(options.cooldownMs)?Math.max(1000,Math.min(120000,options.cooldownMs)):15000;this.maxEntries=Number.isInteger(options.maxEntries)?Math.max(1,Math.min(128,options.maxEntries)):48;this.blocked=new Map();this.lastFailure=null;}
 key(dimension,position){if(!Number.isInteger(dimension)||dimension<0||dimension>2||!finite3(position))return null;return `${dimension}:${Math.floor(position.x)},${Math.floor(position.y-EYE_HEIGHT+0.01)},${Math.floor(position.z)}`;}
 blockWaypoint(dimension,position,reason='movement_no_progress'){const key=this.key(dimension,position);if(!key)return false;const now=this.clock();this.blocked.delete(key);this.blocked.set(key,{expiresAt:now+this.cooldownMs,reason:String(reason).slice(0,96)});while(this.blocked.size>this.maxEntries)this.blocked.delete(this.blocked.keys().next().value);this.lastFailure={key,reason:String(reason).slice(0,96),at:now};return true;}
 clearWaypoint(dimension,position){const key=this.key(dimension,position);return key?this.blocked.delete(key):false;}
 prune(){const now=this.clock();for(const [key,value] of this.blocked)if(value.expiresAt<=now)this.blocked.delete(key);}
 blockedCells(){this.prune();return [...this.blocked.keys()];}
 snapshot(){this.prune();return {blockedWaypoints:[...this.blocked.entries()].map(([key,value])=>({key,expiresAt:value.expiresAt,reason:value.reason})),count:this.blocked.size,lastFailure:this.lastFailure?{...this.lastFailure}:null,cooldownMs:this.cooldownMs};}
}
module.exports={BedrockMovementRecovery};
