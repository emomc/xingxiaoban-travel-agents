'use strict';
// Evaluate the real server request handler and tool registrations with an
// in-memory Store and a synthetic provider. The MCP SDK transport is stubbed;
// actual SDK/HTTP transport is covered by http-weather-acceptance.cjs on server.
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
const localRequire=createRequire(path.join(__dirname,'server.cjs')),core=require('./core.cjs'),{runWeather}=require('./weather-service.cjs');
const identity={tenantId:'353067',actorId:'weather-contract',conversationId:'synthetic-only'},SECRET='synthetic-isolated-server-secret-0000000000000';
function server(t,weatherEnv={},options={}){
  let requestHandler,store,queries=0,capturedUsage;
  const tools=new Map(),z={};const shape=()=>new Proxy({},{get:(target,key)=>()=>shape()});for(const method of ['string','number','enum','boolean'])z[method]=()=>shape();
  class MemoryStore extends core.Store{constructor(unused,secret){super(':memory:',secret);store=this;}}
  const serverObject={listen(){},close(fn){if(fn)fn();}};
  const sdk={McpServer:class{registerTool(name,config,handler){tools.set(name,{config,handler});}},createMcpHandler:factory=>{factory();return {fetch:async()=>new Response('{}')};}};
  const context=vm.createContext({Buffer,URL,URLSearchParams,Headers,Request,Response,AbortSignal,setTimeout,clearTimeout,console:{log(){},error(){}},process:{env:{PORT:'33220',MCP_ACCESS_TOKEN:SECRET,BRIDGE_KEY:'',EMC_UNIT_ID:'353067',EMC_AGENTS_DATA:'unused-memory-only',...weatherEnv},on(){}},require:name=>{
    if(name==='node:http')return {createServer:handler=>{requestHandler=handler;return serverObject;}};
    if(name==='node:fs')return {...fs,mkdirSync(){}};
    if(name==='node:module')return {createRequire:()=>name=>name==='@modelcontextprotocol/server'?sdk:{z}};
    if(name==='./core.cjs')return {...core,Store:MemoryStore};
    if(name==='./weather-service.cjs')return {runWeather:args=>{capturedUsage=args.usage;return runWeather({...args,queryWeather:async(q,d)=>{queries++;return options.queryWeather?options.queryWeather(q,d):{ok:false,status:'pending',pendingReason:'forecast_unavailable'};}});}};
    return localRequire(name);
  }});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'server.cjs'),'utf8'),context,{filename:'server.cjs'});t.after(()=>store.db.close());
  const opened=store.open(identity);store.patch(opened.scope,{departCity:'呼和浩特',destination:'包头',travelDateExact:'2026-11-20',travelDate:'2026年11月20日',tripDays:2,travelTimeIncluded:true,groupSize:20},0);
  const row=store.load(opened.scope);row.state.confirmedDestination=true;row.state.run={id:'server-weather-review-run',requestId:'seed',message:'合成主控已有条件',cursor:0,started:1};row.state.awaiting={kind:'daily_review',questions:['原主控问题']};row.state.routeProgress={days:[{day:1,events:[]}],signature:'synthetic-only'};store.save(opened.scope,row.state,row.revision);
  return {store,scope:opened.scope,token:opened.scopeToken,tripId:opened.snapshot.tripId,tools,get queries(){return queries;},get usage(){return capturedUsage;},
    prepare07(){return store.envelope(opened.scope,store.prepare(opened.scope,'07','server-weather-review'));},
    hydrate:packet=>vm.runInContext('hydrateResources',context)(packet),
    async request(body,{authorized=true,url='/api/agents/run',method='POST'}={}){
      const bytes=Buffer.from(typeof body==='string'?body:body?JSON.stringify(body):''),req={url,method,headers:{host:'127.0.0.1:33220','content-type':'application/json',...(authorized?{authorization:'Bearer '+SECRET}:{})},async *[Symbol.asyncIterator](){if(bytes.length)yield bytes;}};
      let status=200,responseBody='';const res={setHeader(){},writeHead(code){status=code;},write(bytes){responseBody+=bytes;},end(bytes){if(bytes)responseBody+=bytes;}};
      await requestHandler(req,res);return {status,body:JSON.parse(responseBody)};
    },args(extra={}){return {op:'weather',...identity,scopeToken:opened.scopeToken,tripId:opened.snapshot.tripId,requestId:'weather-contract-id',...extra};}};
}
const strip=state=>{const out=JSON.parse(JSON.stringify(state));delete out.weather;return out;};

test('平台packetJson保留明确交互选项，同时省略完整状态快照',async t=>{
  const f=server(t),row=f.store.load(f.scope);
  row.state.awaiting={kind:'daily_routine',questionSpecs:[]};
  f.store.save(f.scope,row.state,row.revision);
  const response=await f.request({payload:JSON.stringify({op:'keep_alive',...identity,tripId:f.tripId})});
  assert.equal(response.status,200);
  const packet=JSON.parse(response.body.packetJson);
  assert.deepEqual(packet.interactionOptions,[{text:'使用这份作息'},{text:'自己修改'},{text:'先提问或聊聊'}]);
  assert.equal(Object.hasOwn(packet,'tripStateJson'),false);
  assert.equal(f.queries,0);
});

test('REST weather默认未配置许可返回pending，body不能授权用途或传密钥，只写天气字段',async t=>{
  const f=server(t),before=f.store.snapshot(f.scope).state,response=await f.request(f.args({usage:{mode:'noncommercial_education',licenseAcknowledged:true},licenseAcknowledged:true,apiKey:'BODY-KEY-MUST-NOT-BE-USED'}));
  assert.equal(response.status,200);assert.equal(response.body.status,'pending');assert.equal(response.body.weather.pendingReason,'usage_configuration_required');assert.equal(f.queries,0);assert.equal(f.usage,undefined);assert.deepEqual(strip(f.store.snapshot(f.scope).state),before);
  for(const value of [SECRET,f.token,'BODY-KEY-MUST-NOT-BE-USED'])assert.ok(!JSON.stringify(response.body).includes(value));
});
test('REST weather无服务授权401、跨用户或会话token403，不读取其他行程',async t=>{
  const f=server(t),before=f.store.snapshot(f.scope);
  assert.equal((await f.request(f.args(),{authorized:false})).status,401);
  assert.equal((await f.request(f.args({actorId:'other-actor'}))).status,403);
  assert.equal((await f.request(f.args({conversationId:'other-conversation'}))).status,403);
  assert.deepEqual(f.store.snapshot(f.scope),before);assert.equal(f.queries,0);
});
test('MCP注册沿用四项身份与scopeToken，新增参数不含usage/key，默认许可缺失不发请求',async t=>{
  const f=server(t),tool=f.tools.get('emc_trip_weather');assert.ok(tool);
  assert.deepEqual(Object.keys(tool.config.inputSchema).sort(),['tenantId','actorId','conversationId','scopeToken','requestId','tripId','city','startDate','endDate','locationId','stopId','allStops'].sort());
  const answer=await tool.handler(f.args({usage:{mode:'noncommercial_education',licenseAcknowledged:true},apiKey:'MCP-BODY-KEY'})),body=JSON.parse(answer.content[0].text);
  assert.equal(body.status,'pending');assert.equal(body.weather.pendingReason,'usage_configuration_required');assert.equal(f.queries,0);assert.ok(!JSON.stringify(body).includes('MCP-BODY-KEY'));
  const denied=await tool.handler(f.args({actorId:'other-actor'}));assert.equal(denied.isError,true);assert.equal(JSON.parse(denied.content[0].text).code,'SCOPE_MISMATCH');
});
test('服务端用途和许可必须同时显式配置；customer缺key不能激活，合法教育配置才调用合成依赖',async t=>{
  for(const env of [{EMC_WEATHER_USAGE_MODE:'noncommercial_education'},{EMC_WEATHER_LICENSE_ACKNOWLEDGED:'true'},{EMC_WEATHER_USAGE_MODE:'commercial_customer',EMC_WEATHER_LICENSE_ACKNOWLEDGED:'true'}]){
    const f=server(t,env),out=await f.request(f.args());assert.equal(out.body.weather.pendingReason,'usage_configuration_required');assert.equal(f.queries,0);
  }
  const f=server(t,{EMC_WEATHER_USAGE_MODE:'noncommercial_education',EMC_WEATHER_LICENSE_ACKNOWLEDGED:'true'}),out=await f.request(f.args());
  assert.equal(f.queries,1);assert.equal(f.usage.mode,'noncommercial_education');assert.equal(out.body.weather.pendingReason,'forecast_unavailable');
});
test('customer密钥只使用服务器配置，响应不泄露配置或接受body覆盖',async t=>{
  const key='SYNTHETIC_CUSTOMER_SERVER_KEY',f=server(t,{EMC_WEATHER_USAGE_MODE:'commercial_customer',EMC_WEATHER_LICENSE_ACKNOWLEDGED:'true',EMC_WEATHER_API_KEY:key}),out=await f.request(f.args({apiKey:'BODY-OVERRIDE',usage:{mode:'noncommercial_education',licenseAcknowledged:true}}));
  assert.equal(f.usage.mode,'commercial_customer');assert.equal(f.usage.apiKey,key);assert.equal(f.queries,1);assert.ok(!JSON.stringify(out.body).includes(key));assert.ok(!JSON.stringify(out.body).includes('BODY-OVERRIDE'));
});
test('公开OpenAPI包含weather字段且不发布许可/key入参，版本与原生导出门控保持',async t=>{
  const f=server(t),schema=(await f.request(null,{url:'/api/agents/openapi.json',method:'GET',authorized:false})).body,properties=schema.paths['/api/agents/run'].post.requestBody.content['application/json'].schema.properties;
  assert.ok(properties.op.enum.includes('weather'));for(const name of ['city','startDate','endDate','locationId'])assert.ok(properties[name]);for(const name of ['usage','apiKey','licenseAcknowledged'])assert.equal(properties[name],undefined);
  const source=fs.readFileSync(path.join(__dirname,'server.cjs'),'utf8'),version=/const VERSION\s*=\s*'([^']+)'/.exec(source)?.[1];assert.ok(version);assert.equal(schema.info.version,version);assert.match(source,/args\.nativeExportEnabled===true\?runNativeExport/);
});
test('实际HTTP模型优先输入先派00，问候不查询资源或修改已确认行程',async t=>{
  const f=server(t),before=f.store.snapshot(f.scope).state.requirements;
  const first=await f.request({payload:JSON.stringify({op:'begin',...identity,dialogueMode:'model_first',entryMode:'auto',nativeExportEnabled:true,userMessage:'在嘛，能先聊聊吗',requestId:'dialogue-hi'})});
  assert.equal(first.status,200);const packet=JSON.parse(first.body.packetJson);assert.equal(packet.roleId,'00');assert.equal(packet.done,false);assert.equal(f.queries,0);
  const second=await f.request({payload:JSON.stringify({op:'complete',...identity,scopeToken:packet.scopeToken,taskId:packet.taskId,modelOutput:JSON.stringify({intent:'reply',reply:'在的，你可以随时说想法。'})})});
  const reply=JSON.parse(second.body.packetJson);assert.equal(reply.status,'conversation_reply');assert.match(reply.replyText,/在的/);assert.deepEqual(f.store.snapshot(f.scope).state.requirements,before);assert.equal(f.queries,0);
});
test('实际HTTP待确认预算在确认回合才提交，仍走现有专业模型链',async t=>{
  const f=server(t),begin=await f.request({op:'begin',...identity,dialogueMode:'model_first',entryMode:'auto',userMessage:'预算四百五吧',requestId:'budget-proposal'}),p=begin.body;
  const proposal=await f.request({op:'complete',...identity,scopeToken:p.scopeToken,taskId:p.taskId,modelOutput:{intent:'propose',meaning:'预算改为人均450元',confirmationReason:'四百五未说明是人均还是全团，需要确认预算口径',normalizedMessage:'人均预算不超过450元',facts:{budget:'人均不超过450元',budgetLimit:450,budgetBasis:'per_person'}}});
  assert.equal(proposal.body.status,'awaiting_meaning_confirmation');assert.equal(f.store.snapshot(f.scope).state.requirements.budgetLimit,undefined);assert.equal(f.queries,0);
  const approve=await f.request({op:'begin',...identity,dialogueMode:'model_first',entryMode:'continue',tripId:f.tripId,userMessage:'就是这个意思',requestId:'approve-budget'}),a=approve.body;
  const committed=await f.request({op:'complete',...identity,scopeToken:a.scopeToken,taskId:a.taskId,modelOutput:{intent:'confirm',confirmationEvidence:'就是这个意思'}});
  assert.equal(committed.status,200);assert.equal(committed.body.roleId,'01');assert.equal(f.store.snapshot(f.scope).state.requirements.budgetLimit,450);assert.equal(f.queries,0);
});
test('实际HTTP导出请求先被模型识别，不能跳过对话理解直出文件',async t=>{
  const f=server(t),out=await f.request({op:'begin',...identity,dialogueMode:'model_first',nativeExportEnabled:true,entryMode:'auto',userMessage:'帮我下个表格',requestId:'export-meaning'});
  assert.equal(out.body.roleId,'00');assert.equal(out.body.exportKind,undefined);assert.equal(f.queries,0);
});
test('payload字符串协议也受同一授权和许可边界，返回packetJson不含token',async t=>{
  const f=server(t),response=await f.request({payload:JSON.stringify(f.args({usage:{mode:'noncommercial_education',licenseAcknowledged:true}}))});
  assert.deepEqual(Object.keys(response.body),['packetJson']);const packet=JSON.parse(response.body.packetJson);assert.equal(packet.status,'pending');assert.equal(f.queries,0);assert.ok(!response.body.packetJson.includes(f.token));assert.ok(!response.body.packetJson.includes(SECRET));
});
const NOW='2026-11-13T04:00:00.000Z',USAGE={mode:'noncommercial_education',licenseAcknowledged:true};
const LOCATION={id:1,name:'包头',latitude:40.65,longitude:109.83,timezone:'Asia/Shanghai',countryCode:'CN',country:'中国',admin1:'内蒙古自治区',admin2:''};
const UNITS={weather_code:'wmo code',temperature_2m_max:'°C',temperature_2m_min:'°C',precipitation_sum:'mm',precipitation_probability_max:'%',wind_speed_10m_max:'m/s'};
const forecast=()=>({ok:true,status:'forecast_available',provider:'Open-Meteo',sourceType:'weather_model_forecast',queriedAt:NOW,location:LOCATION,units:UNITS,days:['2026-11-20','2026-11-21'].map(date=>({date,weather_code:2,weatherDescription:'局部多云',temperature_2m_max:10,temperature_2m_min:0,precipitation_sum:1,precipitation_probability_max:30,wind_speed_10m_max:3})),coverage:{forecastWindowStart:'2026-11-13',forecastWindowEnd:'2026-11-28'},sources:[]});
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
test('07未配置许可时零请求但注入真实pending状态证据，重复水合不重复造receipt',async t=>{
  const f=server(t,{EMC_WEATHER_AUTO_REVIEW:'true'}),p=f.prepare07(),before=f.store.snapshot(f.scope).state;
  const first=await f.hydrate(p),input=JSON.parse(f.store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input);
  assert.equal(f.queries,0);assert.equal(input.weather.evidenceStatus,'pending');assert.equal(input.weather.officialAlerts.status,'not_queried');assert.ok(input.weather.receiptId);assert.match(first.prompt,/不等于天气安全/);
  const receipt=JSON.parse(f.store.db.prepare('SELECT payload FROM evidence WHERE receipt_id=?').get(input.weather.receiptId).payload);assert.equal(receipt.ok,false);assert.equal(receipt.queryKind,'weather_review');assert.equal(receipt.collectedFrom,'authorized_current_trip_weather_state');
  await f.hydrate(p);assert.equal(f.store.db.prepare('SELECT count(*) n FROM evidence WHERE task_id=?').get(p.taskId).n,1);assert.deepEqual(f.store.snapshot(f.scope).state,before);
});
test('已有授权天气结果进入真实07输入及receipt，无需重新请求或自动授予许可',async t=>{
  const f=server(t);await runWeather({store:f.store,scope:f.scope,tripId:f.tripId,requestId:'authorized-synthetic',usage:USAGE,clock:()=>new Date(NOW),queryWeather:async()=>forecast()});
  const p=f.prepare07(),refreshed=await f.hydrate(p),input=JSON.parse(f.store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input);
  assert.equal(f.queries,0);assert.equal(input.weather.evidenceStatus,'available');assert.equal(input.weather.days.length,2);assert.equal(input.weather.queriedAt,NOW);assert.equal(input.weather.officialAlerts.status,'not_queried');
  const receipt=JSON.parse(f.store.db.prepare('SELECT payload FROM evidence WHERE receipt_id=?').get(input.weather.receiptId).payload);assert.equal(receipt.ok,true);assert.equal(receipt.weather.days.length,2);assert.match(refreshed.prompt,/官方预警|officialAlerts/);
  assert.doesNotMatch(JSON.stringify(input.weather),/scopeToken|taskContext|apiKey|jobId|queryFingerprint/);
});
test('自动07查询须服务端用途及单独开关同时显式开启，不能因有许可就自动发请求',async t=>{
  const env={EMC_WEATHER_USAGE_MODE:'noncommercial_education',EMC_WEATHER_LICENSE_ACKNOWLEDGED:'true'};
  const off=server(t,env,{queryWeather:async()=>forecast()});await off.hydrate(off.prepare07());assert.equal(off.queries,0);
  const on=server(t,{...env,EMC_WEATHER_AUTO_REVIEW:'true'},{queryWeather:async()=>forecast()}),p=on.prepare07(),before=on.store.snapshot(on.scope).state;await on.hydrate(p);
  assert.equal(on.queries,1);const now=on.store.snapshot(on.scope).state;assert.equal(now.weather.status,'forecast_available');assert.deepEqual(strip(now),before);const input=JSON.parse(on.store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input);assert.equal(input.weather.evidenceStatus,'available');
});
test('天气同名候选等用户选择时，07水合不自动选第一项也不换批重查',async t=>{
  const f=server(t,{EMC_WEATHER_USAGE_MODE:'noncommercial_education',EMC_WEATHER_LICENSE_ACKNOWLEDGED:'true',EMC_WEATHER_AUTO_REVIEW:'true'});
  await runWeather({store:f.store,scope:f.scope,tripId:f.tripId,requestId:'ambiguous',usage:USAGE,clock:()=>new Date(NOW),queryWeather:async()=>({status:'needs_location',queriedAt:NOW,candidates:[LOCATION,{...LOCATION,id:2,name:'包头机场'}]})});
  const p=f.prepare07();await f.hydrate(p);const input=JSON.parse(f.store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input);assert.equal(f.queries,0);assert.equal(input.weather.reason,'location_confirmation_required');assert.equal(f.store.snapshot(f.scope).state.weather.selectedLocationId,null);
});
test('07等待天气时条件、新run或任务状态变化，旧结果不得进入旧task.input和receipt',async t=>{
  for(const change of ['condition','run','task']){
    const wait=deferred(),started=deferred(),f=server(t,{EMC_WEATHER_USAGE_MODE:'noncommercial_education',EMC_WEATHER_LICENSE_ACKNOWLEDGED:'true',EMC_WEATHER_AUTO_REVIEW:'true'},{queryWeather:async()=>{started.resolve();return wait.promise;}}),p=f.prepare07(),beforeInput=f.store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input;
    const running=f.hydrate(p);await started.promise;
    const row=f.store.load(f.scope);
    if(change==='condition')f.store.patch(f.scope,{destination:'大连'},row.revision);
    if(change==='run'){row.state.run.id='new-main-run';f.store.save(f.scope,row.state,row.revision);}
    if(change==='task')f.store.db.prepare("UPDATE tasks SET status='completed' WHERE task_id=?").run(p.taskId);
    wait.resolve(forecast());await assert.rejects(running,error=>error.code==='STALE_TASK');assert.equal(f.store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input,beforeInput);assert.equal(f.store.db.prepare('SELECT count(*) n FROM evidence WHERE task_id=?').get(p.taskId).n,0);
  }
});
test('天气入口接口故障矩阵：非法JSON/过大正文/GET/不支持操作均有边界，不触发天气请求',async t=>{
  const f=server(t),before=f.store.snapshot(f.scope);
  assert.equal((await f.request('{broken')).status,400);
  assert.equal((await f.request(f.args(),{method:'GET'})).status,405);
  assert.equal((await f.request(f.args({op:'unsupported-weather-op'}))).status,400);
  assert.equal((await f.request('x'.repeat(262145))).status,413);
  assert.equal(f.queries,0);assert.deepEqual(f.store.snapshot(f.scope),before);
});
function multiStop(f){const row=f.store.load(f.scope);row.state.requirements.tripDays=4;row.state.journeyStops=[{id:'weather-a',order:1,city:'包头',stayDays:2,startDateExact:'2026-11-20',endDateExact:'2026-11-21',source:'user_constraint'},{id:'weather-b',order:2,city:'大同',stayDays:2,startDateExact:'2026-11-22',endDateExact:'2026-11-23',source:'user_constraint'}];row.state.journeyDependencies={};f.store.save(f.scope,row.state,row.revision);}
test('REST/MCP逐站入口仍受同一scope授权，默认许可缺失零依赖调用且不吞原awaiting',async t=>{
 const f=server(t);multiStop(f);const before=f.store.snapshot(f.scope).state,out=await f.request(f.args({allStops:true,usage:USAGE,apiKey:'BODY-KEY'}));assert.equal(out.status,200);assert.equal(out.body.status,'pending');assert.equal(out.body.weather.stops.length,2);assert.equal(f.queries,0);assert.deepEqual(strip(f.store.snapshot(f.scope).state),before);assert.equal((await f.request(f.args({allStops:true,actorId:'other-user'}))).status,403);
 const tool=f.tools.get('emc_trip_weather'),response=JSON.parse((await tool.handler(f.args({allStops:true,requestId:'mcp-multi'}))).content[0].text);assert.equal(response.weather.stops.length,2);assert.equal(f.queries,0);assert.ok(tool.config.inputSchema.stopId);assert.ok(tool.config.inputSchema.allStops);
});
test('显式auto+许可的真实07水合逐站注入，已失败天气跨新07任务不隐式重查',async t=>{
 const env={EMC_WEATHER_USAGE_MODE:'noncommercial_education',EMC_WEATHER_LICENSE_ACKNOWLEDGED:'true',EMC_WEATHER_AUTO_REVIEW:'true'},f=server(t,env,{queryWeather:async()=>({status:'pending',pendingReason:'forecast_unavailable',queriedAt:NOW})});multiStop(f);
 const first=f.store.envelope(f.scope,f.store.prepare(f.scope,'07','multi-auto-first',{journeyGlobal:true}));await f.hydrate(first);assert.equal(f.queries,2);const input=JSON.parse(f.store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(first.taskId).input);assert.equal(input.weather.mode,'journey');assert.equal(input.weather.stops.length,2);assert.equal(input.weather.officialAlerts.status,'not_queried');assert.ok(input.weather.receiptId);
 const next=f.store.envelope(f.scope,f.store.prepare(f.scope,'07','multi-auto-next',{journeyGlobal:true}));await f.hydrate(next);assert.equal(f.queries,2);const second=JSON.parse(f.store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(next.taskId).input);assert.equal(second.weather.evidenceStatus,'pending');assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM evidence WHERE task_id=?').get(next.taskId).n,1);
});
test('进度与恢复接口沿用服务授权和本会话token，跨用户拒绝且不改用户条件',async t=>{
 const f=server(t),before=f.store.snapshot(f.scope).state.requirements;
 const ok=await f.request(f.args({op:'progress'}));assert.equal(ok.status,200);assert.match(ok.body.replyText,/当前进度/);
 assert.equal((await f.request(f.args({op:'progress'}),{authorized:false})).status,401);assert.equal((await f.request(f.args({op:'progress',actorId:'other'}))).status,403);assert.equal((await f.request(f.args({op:'resume',conversationId:'other'}))).status,403);
 const resume=await f.request(f.args({op:'resume'}));assert.equal(resume.status,200);assert.equal(resume.body.status,'needs_input');assert.deepEqual(f.store.snapshot(f.scope).state.requirements,before);assert.ok(f.tools.has('emc_trip_progress'));assert.ok(f.tools.has('emc_trip_resume'));assert.ok(f.tools.has('emc_trip_todos'));
});
test('00理解节点卡住后原任务可恢复，原话不会被继续指令覆盖或创建第二个00',async t=>{
 const f=server(t),first=await f.request({op:'begin',...identity,userMessage:'我们想组织一次师生研学',requestId:'new-understanding',dialogueMode:'model_first',entryMode:'continue',tripId:f.tripId});assert.equal(first.status,200);assert.equal(first.body.roleId,'00');
 const next=await f.request({op:'begin',...identity,userMessage:'继续当前步骤',requestId:'resume-understanding',dialogueMode:'model_first',entryMode:'continue',tripId:f.tripId});assert.equal(next.status,200);assert.equal(next.body.taskId,first.body.taskId);assert.equal(next.body.resumed,true);assert.equal(f.store.db.prepare("SELECT count(*) n FROM dialogue_tasks WHERE status='pending'").get().n,1);
 const task=f.store.db.prepare('SELECT input FROM dialogue_tasks WHERE id=?').get(next.body.taskId);assert.equal(JSON.parse(task.input).originalMessage,'我们想组织一次师生研学');
});
test('待办接口产生短文字操作项，原来的待选问题保存为返回目标',async t=>{
 const f=server(t),out=await f.request(f.args({op:'todos'}));assert.equal(out.status,200);const packet=JSON.parse(out.body.packetJson);assert.ok(packet.interactionOptions.some(x=>x.text==='返回当前步骤'));assert.ok(packet.interactionOptions.every(x=>x.text.length<=100));const s=f.store.snapshot(f.scope).state;assert.equal(s.awaiting.kind,'trip_todos');assert.equal(s.todoReturnState.awaiting.kind,'daily_review');
});
