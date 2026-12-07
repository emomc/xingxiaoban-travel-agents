'use strict';
// Actual server/SDK/HTTP/SQLite boundary, isolated from production. Only the
// read-only supplier dependency and model packet are synthetic.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{randomBytes}=require('node:crypto'),{createRequire}=require('node:module');
const {Store}=require('./core.cjs');
const sdkPackage=[process.env.EMC_SDK_PACKAGE,'/opt/emc-site/package.json',path.resolve(__dirname,'../tmp/weather-sdk/package.json')].filter(Boolean).find(file=>{try{if(!fs.existsSync(file))return false;const r=createRequire(file);r.resolve('@modelcontextprotocol/server');r.resolve('zod/v4');return true;}catch{return false;}});
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function freePort(){const server=net.createServer();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
test('真实HTTP复合人数修改先01确认再查餐馆，保留主预算/后续任务，重复回传不重复查询', {skip:sdkPackage?false:'A preinstalled MCP SDK is required; set EMC_SDK_PACKAGE'},async()=>{
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'emc-compound-http-')),secret=randomBytes(32).toString('hex'),database=path.join(data,'conversations.sqlite');
 const identity={tenantId:'353067',actorId:'isolated-compound-http',conversationId:'synthetic-only'},fixture=new Store(database,secret),opened=fixture.open(identity);
 fixture.patch(opened.scope,{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',tripDays:2,travelTimeIncluded:true,groupSize:20,budget:'人均不超过500元',budgetLimit:500,budgetBasis:'per_person',studyDirection:'注重实践',planningMode:'guided'},0);
 let seeded=fixture.load(opened.scope);seeded.state.confirmedDestination=true;seeded.state.artifacts['02']={taskId:'synthetic-prior-city-decision',complete:true,stale:false,result:{role:'02',status:'draft',data:{candidates:[{city:'包头'}]}}};fixture.save(opened.scope,seeded.state,seeded.revision);fixture.db.close();
 const callsFile=path.join(data,'synthetic-supplier-calls.json'),preload=path.join(data,'deny-network.cjs');
 fs.writeFileSync(callsFile,'[]');
 fs.writeFileSync(preload,`'use strict';const fs=require('node:fs'),Module=require('node:module'),load=Module._load;globalThis.fetch=async()=>{throw Error('ALL_EXTERNAL_NETWORK_DISABLED');};Module._load=function(name,parent){const value=load.apply(this,arguments);if(name==='./compound-resource.cjs'&&parent?.filename===${JSON.stringify(path.join(__dirname,'server.cjs'))})return {...value,runFocusedContinuation:args=>value.runFocusedContinuation({...args,search:async(query,city)=>{const calls=JSON.parse(fs.readFileSync(${JSON.stringify(callsFile)}));calls.push({query,city});fs.writeFileSync(${JSON.stringify(callsFile)},JSON.stringify(calls));return {ok:true,summary:'合成素食餐馆：团体接待及真实报价仍待确认',links:['https://example.invalid/compound-restaurant']};}})};return value;};`,{flag:'wx',mode:0o600});
 const port=await freePort(),base='http://127.0.0.1:'+port;
 const child=spawn(process.execPath,['--require',preload,path.join(__dirname,'server.cjs')],{env:{...process.env,NODE_OPTIONS:'',PORT:String(port),MCP_ACCESS_TOKEN:secret,BRIDGE_KEY:'',EMC_UNIT_ID:'353067',EMC_AGENTS_DATA:data,EMC_SDK_PACKAGE:sdkPackage,EMC_WEATHER_AUTO_REVIEW:'',EMC_WEATHER_USAGE_MODE:'',EMC_WEATHER_LICENSE_ACKNOWLEDGED:''},stdio:['ignore','ignore','ignore']});
 let check;
 try{
  let ready=false;for(let n=0;n<50;n++){if(child.exitCode!==null)break;try{if((await fetch(base+'/api/agents/health')).ok){ready=true;break;}}catch{}await pause(100);}assert.equal(ready,true);
  check=new Store(database,secret);
  const post=async(body,actor=identity.actorId)=>{const response=await fetch(base+'/api/agents/run',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+secret},body:JSON.stringify({...identity,actorId:actor,scopeToken:opened.scopeToken,tripId:opened.snapshot.tripId,...body})});return {http:response.status,body:await response.json()};};
  const first=await post({op:'begin',entryMode:'continue',requestId:'compound-http-edit',userMessage:'这次改成21人，顺便帮我找包头素食餐馆，人均50元'});
  assert.equal(first.http,200);assert.equal(first.body.roleId,'01');assert.equal(JSON.parse(fs.readFileSync(callsFile)).length,0);
  const completeBody={op:'complete',taskId:first.body.taskId,modelOutput:JSON.stringify({role:'01',status:'draft',data:{}})};
  assert.equal((await post(completeBody,'other-synthetic-user')).http,403);assert.equal(JSON.parse(fs.readFileSync(callsFile)).length,0);
  const completed=await post(completeBody);assert.equal(completed.http,200);assert.equal(completed.body.focusedContinuation.status,'completed');assert.equal(completed.body.roleId,'04');assert.ok(completed.body.taskId);assert.equal(check.snapshot(opened.scope).state.preScenicTransport,true);assert.match(completed.body.focusedSearchResult.replyText,/合成素食餐馆/);
  const calls=JSON.parse(fs.readFileSync(callsFile));assert.equal(calls.length,1);assert.equal(calls[0].city,'包头');assert.match(calls[0].query,/21/);assert.match(calls[0].query,/50/);assert.match(calls[0].query,/素食/);
  const state=check.snapshot(opened.scope).state;assert.equal(state.requirements.groupSize,21);assert.equal(state.requirements.budgetLimit,500);assert.equal(state.requirements.tripDays,2);assert.equal(state.run.focusedContinuation.status,'completed');assert.equal(state.focusedSearch.conditions.groupSize,21);
  const duplicate=await post(completeBody);assert.equal(duplicate.http,200);assert.equal(JSON.parse(fs.readFileSync(callsFile)).length,1);
  for(const value of [secret,opened.scopeToken])assert.ok(!JSON.stringify(completed.body.focusedSearchResult).includes(value));
 }finally{
  if(check)check.db.close();child.kill('SIGTERM');await Promise.race([new Promise(resolve=>{if(child.exitCode!==null||child.signalCode!==null)return resolve();child.once('exit',resolve);}),pause(1500)]);if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
 }
});
