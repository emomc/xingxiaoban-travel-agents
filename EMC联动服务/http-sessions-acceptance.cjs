'use strict';
// Manually run with the release's Node on Linux. This is a separate child HTTP
// service with a temporary SQLite DB, not the production endpoint or database.
// Synthetic role01 packets exercise the API; no model or provider is executed.
const {mkdtempSync,writeFileSync,rmSync}=require('node:fs');
const path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const report={ok:false,isolatedServiceStarted:false,isolatedTemporaryDB:true,productionDBModified:false,realModelExecuted:false,providerQueried:false,unexpectedOutboundAttempted:false};
async function freePort(){
 const probe=net.createServer();await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve);});const port=probe.address().port;await new Promise((resolve,reject)=>probe.close(error=>error?reject(error):resolve()));return port;
}
async function stopChild(child){
 if(!child||child.exitCode!==null||child.signalCode)return;
 child.kill('SIGTERM');for(let i=0;i<20&&child.exitCode===null&&!child.signalCode;i++)await delay(100);
 if(child.exitCode===null&&!child.signalCode){child.kill('SIGKILL');for(let i=0;i<20&&child.exitCode===null&&!child.signalCode;i++)await delay(100);}
}
async function main(){
 const tempRoot=path.resolve(os.tmpdir()),data=mkdtempSync(path.join(tempRoot,'emc-sessions-http-')),secret=randomBytes(32).toString('hex');
 const id={tenantId:'353067',actorId:'isolated-http-session-user',conversationId:'synthetic-session-only'},halfId={...id,actorId:'isolated-http-halfday-user'};
 let fixture=null,child=null;
 try{
  fixture=new Store(path.join(data,'conversations.sqlite'),secret);const opened=fixture.open(id),halfOpened=fixture.open(halfId);
  fixture.patch(opened.scope,{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',tripDays:2,travelTimeIncluded:true,groupSize:20,budget:'人均不超过500元',budgetLimit:500,budgetBasis:'per_person',studyDirection:'注重实践',planningMode:'draft'},0);
  const seeded=fixture.load(opened.scope);seeded.state.confirmedDestination=true;fixture.save(opened.scope,seeded.state,seeded.revision);fixture.db.close();fixture=null;
  // Even an unexpected progression past role02 cannot query a vendor. No
  // destination, credential, user message or response is emitted by this guard.
  const guard=path.join(data,'deny-outbound.cjs');
  writeFileSync(guard,"'use strict';\nconst deny=()=>{if(process.send)process.send({unexpectedOutboundAttempted:true});const e=new Error('Isolated acceptance blocks outbound connections');e.code='ACCEPTANCE_OUTBOUND_BLOCKED';throw e;};\nglobalThis.fetch=async()=>deny();\nfor(const name of ['node:http','node:https']){const mod=require(name);mod.request=deny;mod.get=deny;}\nconst net=require('node:net');net.connect=deny;net.createConnection=deny;net.Socket.prototype.connect=deny;require('node:tls').connect=deny;\n",{mode:0o600});
  const port=await freePort();
  child=spawn(process.execPath,['--require',guard,path.join(__dirname,'server.cjs')],{env:{...process.env,NODE_OPTIONS:'',PORT:String(port),MCP_ACCESS_TOKEN:secret,BRIDGE_KEY:'',EMC_UNIT_ID:'353067',EMC_AGENTS_DATA:data,EMC_SDK_PACKAGE:process.env.EMC_SDK_PACKAGE||'/opt/emc-site/package.json'},stdio:['ignore','ignore','ignore','ipc']});
  let startupError=false;child.on('error',()=>{startupError=true;});child.on('message',value=>{if(value?.unexpectedOutboundAttempted===true)report.unexpectedOutboundAttempted=true;});
  const base=`http://127.0.0.1:${port}`;
  for(let i=0;i<60;i++){
   if(startupError||child.exitCode!==null||child.signalCode)break;
   try{const response=await fetch(base+'/api/agents/health',{signal:AbortSignal.timeout(1000)});if(response.ok){report.isolatedServiceStarted=true;break;}}catch{}
   await delay(100);
  }
  assert.equal(report.isolatedServiceStarted,true);
  const call=async(body,auth=true)=>{const response=await fetch(base+'/api/agents/run',{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:'Bearer '+secret}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});return {status:response.status,body:await response.json()};};
  const read=async(identity,scopeToken)=>{const response=await call({op:'read',...identity,scopeToken});assert.equal(response.status,200);return JSON.parse(response.body.tripStateJson);};

  const unauthenticated=await call({op:'read',...id,scopeToken:opened.scopeToken},false);report.unauthenticatedHttpStatus=unauthenticated.status;assert.equal(unauthenticated.status,401);
  const first=await call({op:'begin',...id,entryMode:'continue',tripId:seeded.trip_id,userMessage:'我们要在合成馆参加木工课程，必须参加。',requestId:'isolated-session-incomplete'});
  report.incompleteSessionHttpStatus=first.status;report.incompleteSessionNeedsInput=first.body.done===true&&first.body.status==='needs_input'&&first.body.awaitingUser===true;
  assert.equal(first.status,200);assert.equal(report.incompleteSessionNeedsInput,true);
  const initialState=await read(id,first.body.scopeToken);report.incompleteSessionPersisted=initialState.pendingFixedSessions.length===1&&initialState.fixedSessions.length===0;assert.equal(report.incompleteSessionPersisted,true);

  const filled=await call({op:'begin',...id,entryMode:'continue',tripId:first.body.tripId,userMessage:'2026年11月21日14:00-15:30，人数改21',requestId:'isolated-session-fill'});
  report.filledSessionHttpStatus=filled.status;report.filledSessionRole01Ready=filled.body.done===false&&filled.body.status==='task_ready'&&filled.body.roleId==='01';assert.equal(filled.status,200);assert.equal(report.filledSessionRole01Ready,true);
  const filledState=await read(id,filled.body.scopeToken),course=filledState.fixedSessions[0];
  report.sessionDateIsActivityDate=course?.date==='2026-11-21'&&course.start==='14:00'&&course.end==='15:30';
  report.departurePreservedBeforeModel=filledState.requirements.travelDateExact==='2026-11-20';report.headcountUpdatedTo21=filledState.requirements.groupSize===21;report.providerConfirmationUnknown=course?.providerConfirmation==='unknown';
  for(const key of ['sessionDateIsActivityDate','departurePreservedBeforeModel','headcountUpdatedTo21','providerConfirmationUnknown'])assert.equal(report[key],true);

  const completed=await call({op:'complete',...id,scopeToken:filled.body.scopeToken,taskId:filled.body.taskId,modelOutput:JSON.stringify({role:'01',status:'draft',data:{requirementsPatch:{travelDate:'2026年11月21日',travelDateExact:'2026-11-21',groupSize:17}}})});
  report.complete01HttpStatus=completed.status;report.stoppedAtRole02=completed.body.done===false&&completed.body.roleId==='02';assert.equal(completed.status,200);assert.equal(report.stoppedAtRole02,true);
  const protectedState=await read(id,completed.body.scopeToken);report.maliciousDeparturePatchRejected=protectedState.requirements.travelDateExact==='2026-11-20';report.maliciousHeadcountPatchRejected=protectedState.requirements.groupSize===21;report.fixedSessionPreservedAfterModel=protectedState.fixedSessions.length===1&&protectedState.fixedSessions[0].date==='2026-11-21'&&protectedState.fixedSessions[0].providerConfirmation==='unknown';
  for(const key of ['maliciousDeparturePatchRejected','maliciousHeadcountPatchRejected','fixedSessionPreservedAfterModel'])assert.equal(report[key],true);

  const half=await call({op:'begin',...halfId,entryMode:'continue',tripId:halfOpened.snapshot.tripId,userMessage:'2026年11月20日从呼和浩特出发去包头，研学半天，包含往返，20名师生，研学方向注重实践，先出草案。上午还是下午还没确定。',requestId:'isolated-halfday-unknown'});
  report.halfdayHttpStatus=half.status;report.halfdayNeedsInput=half.body.done===true&&half.body.status==='needs_input'&&half.body.awaitingUser===true;assert.equal(half.status,200);assert.equal(report.halfdayNeedsInput,true);
  const halfState=await read(halfId,half.body.scopeToken);report.halfdayPreserved=halfState.requirements.tripDays===0.5;report.halfdayNotSilentlyAssigned=Boolean(halfState.pendingClarifications?.partialPortion||halfState.pendingClarifications?.durationSpec||halfState.pendingClarifications?.durationDays);assert.equal(report.halfdayPreserved,true);assert.equal(report.halfdayNotSilentlyAssigned,true);
  const cross=await call({op:'read',...halfId,scopeToken:completed.body.scopeToken});report.crossUserHttpStatus=cross.status;assert.equal(cross.status,403);
  assert.equal(report.unexpectedOutboundAttempted,false);report.ok=true;
 }finally{
  if(fixture)fixture.db.close();await stopChild(child);
  // Only remove the exact mkdtemp directory under the OS temporary root.
  if(path.dirname(path.resolve(data))===tempRoot&&path.basename(data).startsWith('emc-sessions-http-'))rmSync(data,{recursive:true,force:true});
 }
}
main().catch(()=>{report.ok=false;report.acceptanceFailed=true;process.exitCode=1;}).finally(()=>{console.log(JSON.stringify(report,null,2));});
