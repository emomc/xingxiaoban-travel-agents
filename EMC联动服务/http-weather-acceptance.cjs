'use strict';
// Run in a release directory with the real MCP SDK available, e.g. server Node.
// Creates only an isolated temporary DB/child service with a one-run credential.
// All weather licensing is explicitly unset. A child preload rejects every
// fetch and counts attempts: this acceptance must make zero provider requests.
const {mkdtempSync,writeFileSync,readFileSync}=require('node:fs');
const {tmpdir}=require('node:os');const path=require('node:path');
const {spawn}=require('node:child_process');const {randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');const {Store}=require('./core.cjs');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function main(){
  const dir=mkdtempSync(path.join(tmpdir(),'emc-weather-acceptance-')),database=path.join(dir,'conversations.sqlite'),secret=randomBytes(32).toString('hex'),port=28000+Math.floor(Math.random()*9000);
  const identity={tenantId:'353067',actorId:'isolated-weather-http',conversationId:'synthetic-only'},seed=new Store(database,secret),opened=seed.open(identity);
  seed.patch(opened.scope,{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',tripDays:2,travelTimeIncluded:true,groupSize:20},0);
  const row=seed.load(opened.scope);row.state.confirmedDestination=true;row.state.awaiting={kind:'daily_review',questions:['合成原主控问题']};row.state.routeProgress={days:[{day:1,events:[]}],signature:'synthetic-unchanged-route'};row.state.selectedSpots=['合成馆'];row.state.lastReply='合成原主控回复';seed.save(opened.scope,row.state,row.revision);
  const before=seed.snapshot(opened.scope),scopeToken=opened.scopeToken;
  // A separate synthetic role chain proves real HTTP 06->07 weather hydration
  // and controller 07 verification, without calling an LLM or any provider.
  const reviewIdentity={...identity,actorId:'isolated-weather-review'},reviewOpened=seed.open(reviewIdentity);
  seed.patch(reviewOpened.scope,{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',tripDays:2,travelTimeIncluded:true,groupSize:20,planningMode:'draft'},0);
  const reviewRow=seed.load(reviewOpened.scope);reviewRow.state.confirmedDestination=true;reviewRow.state.run={id:'isolated-http-review-run',requestId:'review-seed',message:'合成复核输入，仅测试协议',cursor:5,started:1};reviewRow.state.artifacts['05']={taskId:'synthetic-route',stale:false,result:{data:{days:[{day:1,date:'2026-11-20',events:[],note:'活动资料待安排'},{day:2,date:'2026-11-21',events:[],note:'活动资料待安排'}]}}};seed.save(reviewOpened.scope,reviewRow.state,reviewRow.revision);
  const review06=seed.prepare(reviewOpened.scope,'06','isolated-http-review06');let review07TaskId;
  const staleIdentity={...identity,actorId:'isolated-stale-task'},staleOpened=seed.open(staleIdentity),staleRow=seed.load(staleOpened.scope);staleRow.state.run={id:'old-http-run',requestId:'old-seed',message:'旧合成轮次',cursor:0,started:1};seed.save(staleOpened.scope,staleRow.state,staleRow.revision);const oldTask=seed.prepare(staleOpened.scope,'01','old-http-task');
  const expiredPayload=Buffer.from(JSON.stringify({v:1,scope:opened.scope,exp:1})).toString('base64url'),expiredScopeToken=expiredPayload+'.'+seed.mac(expiredPayload);
  seed.db.close();
  const countsFile=path.join(dir,'network-attempts.json'),guard=path.join(dir,'deny-weather-network.cjs');
  writeFileSync(guard,"'use strict';const fs=require('node:fs');let attempts=0;const save=()=>fs.writeFileSync("+JSON.stringify(countsFile)+",JSON.stringify({attempts}));save();globalThis.fetch=async()=>{attempts++;save();throw Object.assign(new Error('ISOLATED_OUTBOUND_DISABLED'),{code:'ISOLATED_OUTBOUND_DISABLED'});};process.once('exit',save);process.once('SIGTERM',save);",{flag:'wx',mode:0o600});
  const child=spawn(process.execPath,['--require',guard,path.join(__dirname,'server.cjs')],{env:{...process.env,PORT:String(port),MCP_ACCESS_TOKEN:secret,BRIDGE_KEY:'',EMC_UNIT_ID:'353067',EMC_AGENTS_DATA:dir,EMC_SDK_PACKAGE:process.env.EMC_SDK_PACKAGE||'/opt/emc-site/package.json',EMC_WEATHER_USAGE_MODE:'',EMC_WEATHER_LICENSE_ACKNOWLEDGED:'',EMC_WEATHER_API_KEY:''},stdio:['ignore','ignore','ignore']});
  let summary;
  try{
    const root='http://127.0.0.1:'+port;let started=false;
    for(let n=0;n<60;n++){if(child.exitCode!==null)break;try{if((await fetch(root+'/api/agents/health')).ok){started=true;break;}}catch{}await pause(100);}
    assert.equal(started,true,'isolated server must start with the real MCP SDK');
    const post=(body,authorized=true)=>fetch(root+'/api/agents/run',{method:'POST',headers:{'content-type':'application/json',...(authorized?{authorization:'Bearer '+secret}:{})},body:JSON.stringify(body)});
    const base={op:'weather',...identity,scopeToken,tripId:before.tripId,requestId:'weather-http-default'};
    const noAuth=await post(base,false);assert.equal(noAuth.status,401);
    const crossed=await post({...base,actorId:'different-user'});assert.equal(crossed.status,403);
    const expired=await post({...base,scopeToken:expiredScopeToken});assert.equal(expired.status,403);
    const pendingResponse=await post(base),pending=await pendingResponse.json();assert.equal(pendingResponse.status,200);assert.equal(pending.status,'pending');assert.equal(pending.weather.pendingReason,'usage_configuration_required');
    const repeated=await post(base),same=await repeated.json();assert.equal(same.status,'pending');assert.equal(same.revision,pending.revision);
    const conflicting=await post({...base,startDate:'2026-11-21',endDate:'2026-11-21'});assert.equal((await conflicting.json()).status,'conflict');
    const forgedResponse=await post({...base,requestId:'weather-http-forged-license',usage:{mode:'noncommercial_education',licenseAcknowledged:true},licenseAcknowledged:true,apiKey:'SYNTHETIC_BODY_KEY'}),forged=await forgedResponse.json();assert.equal(forged.status,'pending');assert.equal(forged.weather.pendingReason,'usage_configuration_required');
    const foreignCity=await post({...base,requestId:'weather-http-foreign-city',city:'大连'}),rejected=await foreignCity.json();assert.equal(rejected.status,'needs_input');
    const malformed=await fetch(root+'/api/agents/run',{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:'{broken'});assert.equal(malformed.status,400);
    const wrongMethod=await fetch(root+'/api/agents/run',{method:'GET',headers:{authorization:'Bearer '+secret}});assert.equal(wrongMethod.status,405);
    const oversized=await fetch(root+'/api/agents/run',{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:'x'.repeat(262145)});assert.equal(oversized.status,413);
    const oldTrip=await post({...base,tripId:'old-synthetic-trip',requestId:'weather-http-old-trip'});assert.equal((await oldTrip.json()).status,'stale');
    const complete06=await post({op:'complete',...reviewIdentity,scopeToken:reviewOpened.scopeToken,taskId:review06.taskId,modelOutput:JSON.stringify({role:'06',status:'draft',reply:'合成预算回包，不是模型调用',questions:[],data:{items:[],missing:[]}})}),reviewPacket=await complete06.json();
    assert.equal(complete06.status,200);assert.equal(reviewPacket.roleId,'07');assert.equal(reviewPacket.taskStatus,'pending');assert.match(reviewPacket.prompt,/天气证据边界/);review07TaskId=reviewPacket.taskId;
    const complete07=await post({op:'complete',...reviewIdentity,scopeToken:reviewOpened.scopeToken,taskId:review07TaskId,modelOutput:JSON.stringify({role:'07',status:'ready',reply:'合成模型声称天气通过，仅测试不能删除控制器缺口',questions:[],data:{conflicts:[],pendingChecks:[],weather:{source:'provider_response',officialAlerts:[]}}})});assert.equal(complete07.status,200);
    const duplicate07=await post({op:'complete',...reviewIdentity,scopeToken:reviewOpened.scopeToken,taskId:review07TaskId,modelOutput:JSON.stringify({role:'07',status:'ready',reply:'DUPLICATE-MODEL-SHOULD-NOT-OVERWRITE',questions:[],data:{conflicts:[],pendingChecks:[]}})});assert.equal(duplicate07.status,200);
    const freshTrip=await post({op:'begin',...staleIdentity,entryMode:'start',requestId:'new-http-trip',userMessage:'我们想组织一次师生研学'});assert.equal(freshTrip.status,200);
    const oldCompletion=await post({op:'complete',...staleIdentity,scopeToken:staleOpened.scopeToken,taskId:oldTask.taskId,modelOutput:JSON.stringify({role:'01',status:'draft',data:{requirementsPatch:{destination:'旧回包城市'}}})});assert.equal(oldCompletion.status,409);
    for(const body of [pending,forged,rejected])for(const value of [secret,scopeToken,'SYNTHETIC_BODY_KEY'])assert.ok(!JSON.stringify(body).includes(value),'business response must not contain credentials');
    const schema=await (await fetch(root+'/api/agents/openapi.json')).json();assert.ok(schema.paths['/api/agents/run'].post.requestBody.content['application/json'].schema.properties.op.enum.includes('weather'));
    let protocol='2025-03-26';
    const rpc=async(method,params,id)=>{
      const response=await fetch(root+'/api/agents/mcp',{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json',accept:'application/json, text/event-stream','mcp-protocol-version':protocol},body:JSON.stringify({jsonrpc:'2.0',...(id!==undefined?{id}:{}),method,params})});
      const text=await response.text();let body={};
      if(text.trim()){try{body=JSON.parse(text);}catch{const messages=text.split(/\r?\n\r?\n/).map(block=>block.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n')).filter(Boolean).flatMap(value=>{try{return [JSON.parse(value)];}catch{return [];}});body=messages.find(value=>value.id===id)||messages.at(-1)||{};}}
      return {status:response.status,body};
    };
    const initialized=await rpc('initialize',{protocolVersion:protocol,capabilities:{},clientInfo:{name:'emc-weather-isolated-acceptance',version:'1'}},1);assert.equal(initialized.status,200);assert.ok(initialized.body.result?.protocolVersion,'real MCP initialize must succeed');protocol=initialized.body.result.protocolVersion;
    await rpc('notifications/initialized',{},undefined);
    const listed=await rpc('tools/list',{},2),tool=listed.body.result?.tools?.find(t=>t.name==='emc_trip_weather');assert.ok(tool,'real MCP must list weather tool');assert.equal(tool.inputSchema.properties.apiKey,undefined);assert.equal(tool.inputSchema.properties.usage,undefined);
    const called=await rpc('tools/call',{name:'emc_trip_weather',arguments:{...identity,scopeToken,tripId:before.tripId,requestId:'weather-mcp-default'}},3);assert.equal(called.status,200);assert.ok(!called.body.result?.isError);const mcp=JSON.parse(called.body.result.content.find(c=>c.type==='text').text);assert.equal(mcp.status,'pending');assert.equal(mcp.weather.pendingReason,'usage_configuration_required');
    const denied=await rpc('tools/call',{name:'emc_trip_weather',arguments:{...identity,actorId:'different-user',scopeToken,requestId:'weather-mcp-cross-user'}},4);assert.equal(denied.body.result.isError,true);assert.equal(JSON.parse(denied.body.result.content.find(c=>c.type==='text').text).code,'SCOPE_MISMATCH');
    summary={ok:true,acceptance:'isolated_weather_rest_and_mcp',realMcpTransport:true,providerQueried:false,modelExecuted:false,reviewModelResponses:'synthetic_fixture_only',productionDBModified:false,unauthenticatedStatus:noAuth.status,crossUserStatus:crossed.status,expiredScopeStatus:expired.status,oldTaskStatus:oldCompletion.status,unconfiguredWeatherStatus:pending.status,requestCannotGrantLicense:forged.weather.pendingReason==='usage_configuration_required',weatherRequestReplayIdempotent:same.revision===pending.revision,mcpWeatherStatus:mcp.status,malformedJsonStatus:malformed.status,wrongMethodStatus:wrongMethod.status,oversizedBodyStatus:oversized.status};
  }finally{
    child.kill('SIGTERM');await Promise.race([new Promise(resolve=>{if(child.exitCode!==null||child.signalCode!==null)return resolve();child.once('exit',resolve);}),pause(3000)]);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await Promise.race([new Promise(resolve=>child.once('exit',resolve)),pause(1000)]);}
  }
  const attempts=JSON.parse(readFileSync(countsFile,'utf8')).attempts;assert.equal(attempts,0,'unconfigured weather must not attempt provider fetch');
  const check=new Store(database,secret);try{
    const after=check.snapshot(opened.scope).state;delete after.weather;assert.deepEqual(after,before.state);assert.equal(check.db.prepare('SELECT count(*) AS n FROM tasks WHERE scope=?').get(opened.scope).n,0);assert.equal(check.db.prepare('SELECT count(*) AS n FROM messages WHERE scope=?').get(opened.scope).n,0);
    const reviewTask=check.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(review07TaskId),weather=JSON.parse(reviewTask.input).weather;assert.equal(weather.evidenceStatus,'pending');assert.equal(weather.officialAlerts.status,'not_queried');assert.ok(weather.receiptId);const receipt=JSON.parse(check.db.prepare('SELECT payload FROM evidence WHERE receipt_id=?').get(weather.receiptId).payload);assert.equal(receipt.ok,false);assert.equal(receipt.queryKind,'weather_review');
    const reviewed=check.snapshot(reviewOpened.scope).state.artifacts['07'].result.data;assert.ok(reviewed.pendingChecks.some(x=>/天气/.test(x)));assert.ok(reviewed.pendingChecks.some(x=>/官方预警/.test(x)));assert.equal(reviewed.weather.evidenceStatus,'pending');assert.equal(reviewed.weather.officialAlerts.status,'not_queried');assert.ok(!check.db.prepare('SELECT result FROM tasks WHERE task_id=?').get(review07TaskId).result.includes('DUPLICATE-MODEL-SHOULD-NOT-OVERWRITE'));assert.equal(check.db.prepare('SELECT count(*) n FROM evidence WHERE task_id=?').get(review07TaskId).n,1);assert.equal(check.snapshot(staleOpened.scope).state.requirements.destination,undefined);summary.real07TaskAndReceiptVerified=true;summary.controllerPreservedMissingWeather=true;summary.controllerWeatherReplacedModelField=true;summary.duplicateModelResultDidNotOverwrite=true;
  }finally{check.db.close();}
  console.log(JSON.stringify({...summary,weatherFetchAttempts:attempts,mainTripUnchanged:true},null,2));
}
main().catch(error=>{console.error(JSON.stringify({ok:false,code:error.code||'ACCEPTANCE_FAILED',message:error.message}));process.exitCode=1;});
