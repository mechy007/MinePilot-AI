'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const SCHEMA = 'minepilot.experience.v1';
const EVENT_TYPES = new Set(['session_started','session_closed','action_command','action_result','visual_observation','world_observation','packet_observation','system_event','learning_candidate']);
const ARTIFACT_NAMES = new Set(['manifest.json','learning-report.json','improvement-candidates.json','codegen-request.json']);
const SAFE_KEYS = new Set([
'action','operation','primitive','skillId','taskId','requestId','status','reason','outcome','delivery',
'serverAcknowledged','postconditionVerified','serverVerified','serverObservedSuccess','dispatchAttempted','notDispatched',
'inputReceivedAt','dispatchedAt','serverAckAt','postconditionVerifiedAt','completedAt','durationMs','phase','source','direction',
'packetType','eventName','sequence','capturedAtMs','processedAtMs','ageMs','frameAgeMs','width','height','dimension',
'x','y','z','position','playerPosition','positionBefore','positionAfter','worldPosition','yaw','pitch','health','hunger',
'inventoryRevision','score','label','trackId','serverCorroborated','serverEntityId','relativeScreenDegrees',
'serverDistance','serverObservationAgeMs','box','left','top','right','bottom','detections','entityType','blockName',
'item','count','stepCount','routeLength','decision','latencyClass','requiresServerVerificationForFollowup','confidence',
'confidenceLevel','observedAt','verified','accepted','rejected','attempts','verifiedSuccesses','failureCount',
'sourceSession','sourceSequence','patternId','candidateId','kind','category','reasonCode','modelStatus',
'modelLatencyMs','inferenceMs','captureFps','thermalStatus','batteryPercent','memoryBytes',
'gridWidth','gridHeight','grid','categories','summary','regions','fraction','cells'
]);
const NESTED_KEYS = new Set(['position','playerPosition','positionBefore','positionAfter','worldPosition','box','decision','detections']);
const CRITICAL_TYPES = new Set(['action_command','action_result','session_closed']);
function safeSessionId(value) {
  const text = typeof value === 'string' ? value : '';
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(text) ? text : randomUUID();
}
function redactSecretText(value) {
  return value
    .replace(/\\bBearer\\s+[A-Za-z0-9._~+/-]{16,}=?/gi, 'Bearer [REDACTED]')
    .replace(/\\bnvapi-[A-Za-z0-9_-]{16,}\\b/gi, '[REDACTED]')
    .replace(/\\bgh[pousr]_[A-Za-z0-9]{20,}\\b/g, '[REDACTED]')
    .replace(/\\bsk-[A-Za-z0-9_-]{16,}\\b/g, '[REDACTED]')
    .replace(/\\bAIza[0-9A-Za-z_-]{30,}\\b/g, '[REDACTED]');
}
function cleanValue(value, depth = 0, arrayLimit = 64) {
  if (depth > 4 || value == null) return value == null ? null : undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    if (value.length > 160 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) return undefined;
    return redactSecretText(value);
  }
  if (Array.isArray(value)) return value.slice(0,arrayLimit).map(item=>cleanValue(item,depth+1,64)).filter(item=>item!==undefined);
  if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return undefined;
  const out={};
  for (const [key,item] of Object.entries(value)) {
    if (!SAFE_KEYS.has(key)) continue;
    const arrayLimit = key === 'grid' ? 576 : key === 'categories' ? 32 : key === 'detections' ? 32 : 64;
    const cleaned=cleanValue(item,depth+1,arrayLimit);
    if (cleaned!==undefined) out[key]=cleaned;
  }
  return out;
}
function sanitizePayload(input) {
  if (!input || typeof input!=='object' || Array.isArray(input)) return {};
  const out={};
  for (const [key,value] of Object.entries(input)) {
    if (!SAFE_KEYS.has(key)) continue;
    const arrayLimit = key === 'grid' ? 576 : key === 'categories' ? 32 : key === 'detections' ? 32 : 64;
    const cleaned=cleanValue(value,NESTED_KEYS.has(key)?1:0,arrayLimit);
    if (cleaned!==undefined) out[key]=cleaned;
  }
  return out;
}
class ExperienceRecorder {
  constructor(options={}) {
    this.clock=options.clock??Date.now;
    this.rootDirectory=typeof options.rootDirectory==='string'&&options.rootDirectory.trim()?path.resolve(options.rootDirectory):null;
    this.sessionId=safeSessionId(options.sessionId);
    this.directory=this.rootDirectory?path.join(this.rootDirectory,'sessions',this.sessionId):null;
    this.maxQueueEvents=Math.max(32,Math.min(4096,options.maxQueueEvents??512));
    this.maxQueueBytes=Math.max(64*1024,Math.min(4*1024*1024,options.maxQueueBytes??1024*1024));
    this.maxLineBytes=Math.max(1024,Math.min(32*1024,options.maxLineBytes??12*1024));
    this.maxSegmentBytes=Math.max(256*1024,Math.min(32*1024*1024,options.maxSegmentBytes??8*1024*1024));
    this.maxSegments=Math.max(1,Math.min(16,options.maxSegments??8));
    this.queue=[];this.queueBytes=0;this.sequence=0;this.counts={};this.dropped=0;
    this.writeFailures=0;this.lastError=null;this.segment=1;this.segmentBytes=0;
    this.writeChain=Promise.resolve();this.drainScheduled=false;this.closed=false;
    this.enabled=!!this.directory;this.ready=this.enabled?this.initialize():Promise.resolve(false);
  }
  async initialize() {
    try {
      await fsp.mkdir(this.directory,{recursive:true,mode:0o700});
      if (!(await fsp.stat(this.directory)).isDirectory()) throw new Error('invalid_experience_directory');
      this.createdAt=this.clock();
      this.record('session_started',{source:'android_bedrock_session',phase:'started'},{priority:'critical'});
      return true;
    } catch(error) {
      this.enabled=false;
      this.lastError=error?.code==='EACCES'?'storage_permission_denied':'storage_unavailable';
      this.writeFailures++;
      return false;
    }
  }
  filePath(segment=this.segment) {
    return path.join(this.directory,'events-'+String(segment).padStart(4,'0')+'.jsonl');
  }
  record(type,payload={},options={}) {
    if(!this.enabled||this.closed||!EVENT_TYPES.has(type)) return null;
    const event={schema:SCHEMA,sessionId:this.sessionId,sequence:++this.sequence,at:this.clock(),type,data:sanitizePayload(payload)};
    let line;
    try{line=JSON.stringify(event)+'\n';}catch{this.dropped++;return null;}
    const bytes=Buffer.byteLength(line);
    if(bytes>this.maxLineBytes){this.dropped++;return null;}
    const critical=options.priority==='critical'||CRITICAL_TYPES.has(type);
    if(this.queue.length>=this.maxQueueEvents||this.queueBytes+bytes>this.maxQueueBytes) {
      if(!critical){this.dropped++;return null;}
      const removable=this.queue.findIndex(item=>!item.critical);
      if(removable>=0){const removed=this.queue.splice(removable,1)[0];this.queueBytes-=removed.bytes;this.dropped++;}
      else if(this.queue.length>=this.maxQueueEvents*2||this.queueBytes+bytes>this.maxQueueBytes*2){this.dropped++;return null;}
    }
    this.queue.push({line,bytes,critical});this.queueBytes+=bytes;
    this.counts[type]=(this.counts[type]??0)+1;this.scheduleDrain();
    return event;
  }
  scheduleDrain() {
    if(this.drainScheduled||!this.enabled)return;
    this.drainScheduled=true;
    setImmediate(()=>{this.drainScheduled=false;this.drain();});
  }
  drain() {
    if(!this.enabled||this.queue.length===0)return this.writeChain;
    const batch=this.queue.splice(0,64),body=batch.map(item=>item.line).join('');
    const bytes=batch.reduce((sum,item)=>sum+item.bytes,0);
    this.queueBytes=Math.max(0,this.queueBytes-bytes);
    this.writeChain=this.writeChain.then(async()=>{
      await this.ready;
      if(!this.enabled)return;
      if(this.segmentBytes+bytes>this.maxSegmentBytes){
        if(this.segment>=this.maxSegments){this.dropped+=batch.length;this.lastError='experience_segment_limit_reached';return;}
        this.segment++;this.segmentBytes=0;
      }
      await fsp.appendFile(this.filePath(),body,{encoding:'utf8',mode:0o600});
      this.segmentBytes+=bytes;
    }).catch(error=>{
      this.writeFailures++;this.lastError=error?.code==='ENOSPC'?'storage_full':'write_failed';
    });
    if(this.queue.length)this.scheduleDrain();
    return this.writeChain;
  }
  async flush() {
    if(!this.enabled)return {status:'disabled'};
    while(this.queue.length){this.drainScheduled=false;this.drain();await this.writeChain;}
    await this.writeChain;
    return {status:this.writeFailures?'degraded':'flushed',pending:this.queue.length};
  }
  async writeArtifact(name,value) {
    if(!this.enabled||!ARTIFACT_NAMES.has(name))return false;
    await this.ready;if(!this.enabled)return false;
    const target=path.join(this.directory,name),temporary=target+'.'+randomUUID()+'.tmp';
    const body=typeof value==='string'?value:JSON.stringify(value,null,2);
    if(Buffer.byteLength(body)>2*1024*1024)return false;
    try{
      await fsp.writeFile(temporary,body+'\n',{encoding:'utf8',mode:0o600,flag:'wx'});
      await fsp.rename(temporary,target);return true;
    }catch{
      try{await fsp.unlink(temporary);}catch{}
      this.writeFailures++;this.lastError='artifact_write_failed';return false;
    }
  }
  manifest(status='recording') {
    return {schema:'minepilot.experience.manifest.v1',sessionId:this.sessionId,status,
      createdAt:this.createdAt??this.clock(),updatedAt:this.clock(),eventSchema:SCHEMA,format:'jsonl',
      segments:this.segment,counts:{...this.counts},droppedEvents:this.dropped,writeFailures:this.writeFailures,
      privacy:{screenshotsStoredByDefault:false,optionalVisualDataset:'user_opt_in_only',screenshotsUploaded:false,chatRecorded:false,credentialsRecorded:false,
        worldCoordinatesMayBeIncluded:true,userControlledExport:true}};
  }
  async writeManifest(status) {
    await this.ready;
    if(!this.enabled)return false;
    const files=[];
    for(let index=1;index<=this.segment;index++){
      const file=this.filePath(index);
      try{
        const bytes=await fsp.readFile(file);
        files.push({
          name:path.basename(file),
          sizeBytes:bytes.byteLength,
          sha256:createHash('sha256').update(bytes).digest('hex')
        });
      }catch(error){
        if(error?.code!=='ENOENT'){
          this.writeFailures++;
          this.lastError='manifest_hash_failed';
        }
      }
    }
    return this.writeArtifact('manifest.json',{
      ...this.manifest(status),
      segmentFiles:files
    });
  }
  snapshot() {
    return {enabled:this.enabled,sessionId:this.sessionId,status:this.closed?'closed':this.enabled?'recording':'disabled',
      queuedEvents:this.queue.length,queuedBytes:this.queueBytes,eventCounts:{...this.counts},
      droppedEvents:this.dropped,writeFailures:this.writeFailures,lastError:this.lastError,directory:this.directory};
  }
  async close() {
    if(this.closed)return this.flush();
    this.record('session_closed',{phase:'closed'},{priority:'critical'});
    this.closed=true;
    const flushed=await this.flush();
    await this.writeManifest('closed');
    return flushed;
  }
}
module.exports={ExperienceRecorder,SCHEMA,EVENT_TYPES,ARTIFACT_NAMES,sanitizePayload,safeSessionId};
