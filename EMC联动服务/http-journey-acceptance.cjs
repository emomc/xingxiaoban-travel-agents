'use strict';
// Real installed MCP SDK + HTTP + SQLite; all provider/model responses below
// are synthetic protocol fixtures. No real supplier, account or booking.
const fs=require('node:fs'),path=require('node:path'),{tmpdir}=require('node:os'),{spawn}=require('node:child_process'),{randomBytes}=require('node:crypto'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs'),{buildJourneyLegs}=require('./journey-legs.cjs'),orchestrator=require('./journey-orchestrator.cjs');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
// Keep fixtures in this script so a release needs no separate test helper.
// Canonical source=user_constraint below represents synthetic test input,
// never a claim that these are a real user's confirmed travel conditions.
function seedJourney(store,identity,{draft=false,venuesComplete=true}={}){
 const opened=store.open(identity);store.patch(opened.scope,{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',returnDate:'2026年11月26日',returnDateExact:'2026-11-26',tripDays:7,travelTimeIncluded:true,groupSize:20,transportMode:'高铁或飞机或包车',studyDirection:'实践研学',budget:'人均不超过500元',budgetLimit:500,budgetBasis:'per_person',planningMode:draft?'draft':'guided'},0);
 const row=store.load(opened.scope),s=row.state;s.journeyStops=[['a','包头',2,'20','21'],['b','大同',2,'22','23'],['c','北京',3,'24','26']].map(([id,city,stayDays,from,to],i)=>({id:'synthetic-stop-'+id,order:i+1,city,stayDays,travelTimeIncluded:true,startDateExact:'2026-11-'+from,endDateExact:'2026-11-'+to,source:'user_constraint',raw:`合成用户明确第${i+1}站${city}${stayDays}天，2026年11月${from}日至${to}日`}));
 s.journeyReturnIntent={city:'天津',source:'user_constraint',raw:'合成用户明确最后回天津'};s.requirements.returnDestination='天津';s.journeyLegPlan=buildJourneyLegs(s);
 s.journeyLegIntents=s.journeyLegPlan.legs.slice(1,-1).map((l,i)=>({legId:l.id,from:l.from,to:l.to,dateRaw:'2026年11月'+['22','24'][i]+'日',dateExact:'2026-11-'+['22','24'][i],mode:'高铁或飞机或包车',source:'user_constraint',raw:'合成用户明确分段出发日'}));s.journeyLegPlan=buildJourneyLegs(s);s.run={id:'synthetic-journey-run',requestId:'synthetic-seed',message:'合成多城市验收数据',cursor:2,started:1};s.confirmedDestination=true;
 const e=orchestrator.ensure(s);if(venuesComplete)for(const stop of s.journeyStops){const entry=e.stops[stop.id];entry.venue={taskId:'synthetic-venues-'+stop.id,signature:orchestrator.entitySignature(s,'city_venues',stop.id),complete:true,stale:false,result:{role:'03',status:'draft',data:{candidates:[]}},resourceReceipts:[]};entry.selectedSpots=[];entry.explicitBlank=true;entry.selectionConfirmed=true;entry.selectionSource='user_input';}
 store.save(opened.scope,s,row.revision);return {...opened,identity};
}
function syntheticProvider(query){
 const match=/查询(\d{4}-\d{2}-\d{2})(.+?)至(.+?)的/.exec(query);if(!match)return {ok:true,status:'success',providerFixture:'synthetic_only',markdown:'合成资源发现：无已核实班次或价格。',links:[]};
 const [,date,from,to]=match,link='https://example.org/synthetic-ticket/'+encodeURIComponent(from+'-'+to)+'?date='+date,option={name:'G123合成参考',train:'G123',from,to,depart:'09:00',arrive:'11:00',price:80,link};
 return {ok:true,status:'success',providerFixture:'synthetic_only',markdown:`[合成协议验收 G123 ${from}→${to} ${date} 09:00出发 ${date} 11:00到达 单人80元](${link})`,links:[link],fixtureOption:option};
}
const legOption=jt=>syntheticProvider(`查询${jt.leg.dateExact}${jt.leg.from}至${jt.leg.to}的高铁`).fixtureOption;
async function main({sdkPackage=process.env.EMC_SDK_PACKAGE||'/opt/emc-site/package.json'}={}){
 const dir=fs.mkdtempSync(path.join(tmpdir(),'emc-journey-http-')),database=path.join(dir,'conversations.sqlite'),secret=randomBytes(32).toString('hex'),port=28000+Math.floor(Math.random()*9000),seed=new Store(database,secret),base={tenantId:'353067',actorId:'isolated-journey-http',conversationId:'synthetic-only'};
 const opened=seedJourney(seed,base,{venuesComplete:false}),initial=seed.envelope(opened.scope,seed.prepareJourney(opened.scope,'http-first'));
 const scopeCases={};for(const [kind,mode]of [['empty','公路空返回测试'],['failure','铁路故障测试'],['late','铁路迟到测试']]){const id={...base,actorId:'isolated-journey-'+kind},o=seedJourney(seed,id,{draft:true}),row=seed.load(o.scope);row.state.requirements.transportMode=mode;seed.save(o.scope,row.state,row.revision);scopeCases[kind]={...o,identity:id,packet:seed.envelope(o.scope,seed.prepareJourney(o.scope,'http-'+kind))};}seed.db.close();
 const callsFile=path.join(dir,'synthetic-provider-calls.json'),guard=path.join(dir,'synthetic-provider-only.cjs');
 fs.writeFileSync(guard,`'use strict';const fs=require('node:fs'),syntheticProvider=(${syntheticProvider.toString()});const calls=[];const save=()=>fs.writeFileSync(${JSON.stringify(callsFile)},JSON.stringify(calls));save();globalThis.fetch=async(url,options)=>{const u=new URL(url);if(u.origin!=='http://127.0.0.1:3210'||u.pathname!=='/api/meituan')throw new Error('NON_SYNTHETIC_NETWORK_DENIED');const query=u.searchParams.get('query');calls.push({query,city:u.searchParams.get('city')});save();if(query.includes('迟到测试'))await new Promise(r=>setTimeout(r,180));let data=query.includes('故障测试')?{ok:false,status:'error',code:'SYNTHETIC_PROVIDER_DOWN',links:[]}:query.includes('空返回测试')?{ok:true,status:'success',markdown:'',links:[]}:syntheticProvider(query);return new Response(JSON.stringify({...data,resourceTarget:{tripId:'FORGED_UPSTREAM'}}),{headers:{'content-type':'application/json'}});};`,{flag:'wx',mode:0o600});
 const child=spawn(process.execPath,['--require',guard,path.join(__dirname,'server.cjs')],{env:{...process.env,PORT:String(port),MCP_ACCESS_TOKEN:secret,BRIDGE_KEY:'',EMC_UNIT_ID:'353067',EMC_AGENTS_DATA:dir,EMC_SDK_PACKAGE:sdkPackage,EMC_WEATHER_USAGE_MODE:'',EMC_WEATHER_LICENSE_ACKNOWLEDGED:'',EMC_WEATHER_API_KEY:''},stdio:['ignore','ignore','ignore']});
 let summary,check;
 try{
  const root='http://127.0.0.1:'+port;let ready=false;for(let n=0;n<70;n++){if(child.exitCode!==null)break;try{if((await fetch(root+'/api/agents/health')).ok){ready=true;break;}}catch{}await pause(100);}assert.equal(ready,true,'real SDK child service must start');check=new Store(database,secret);
  const request=(endpoint,body,authorized=true)=>fetch(root+endpoint,{method:'POST',headers:{'content-type':'application/json',...(authorized?{authorization:'Bearer '+secret}:{})},body:JSON.stringify(body)});
  const post=async(o,extra)=>{const response=await request('/api/agents/run',{...o.identity,scopeToken:o.scopeToken,...extra});return {http:response.status,body:await response.json()};};
  const taskInput=p=>JSON.parse(check.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input),state=o=>check.snapshot(o.scope).state;
  const complete=(o,p,data)=>post(o,{op:'complete',taskId:p.taskId,modelOutput:JSON.stringify({role:p.roleId,status:'draft',reply:'合成角色输出，未调用真实模型',questions:[],data})});
  const begin=(o,message,id)=>post(o,{op:'begin',tripId:o.snapshot.tripId,entryMode:'continue',requestId:id,userMessage:message});
  const main={...opened,identity:base},unauthorized=await request('/api/agents/run',{op:'read',...base,scopeToken:opened.scopeToken},false);assert.equal(unauthorized.status,401);const crossed=await post({...main,identity:{...base,actorId:'different-user'}},{op:'read'});assert.equal(crossed.http,403);
  // A real task context is bound to a canonical query, not an arbitrary request.
  const context=check.resourceContext(initial.taskId),wrong=await request('/api/agents/travel',{query:'查询2099-01-01大连机票',city:'大连',taskContext:context});assert.equal(wrong.status,403);
  let p=initial;const cities=[],legs=[],completed=[],dailyConfirmedStops=[];let dailyInteractionMessages=0;
  for(let step=0;step<35&&!p.done;step++){
   const input=taskInput(p),j=input.journeyTask;
   if(p.roleId==='03'){
    cities.push(j.target.city);const query=require('./resource-queries.cjs').resourcePlan('03',state(main),input).queries[0];const hyd=await request('/api/agents/travel',{query:query.query,city:query.city,taskContext:check.resourceContext(p.taskId)});assert.equal(hyd.status,200);
    const c=await complete(main,p,{candidates:[]});assert.equal(c.http,200);assert.equal(c.body.awaitingUser,true);assert.equal(state(main).awaiting.kind,'journey_daily');
    for(const [index,message]of ['使用这份作息','每天上午0、下午0、晚上0','确认每日景点'].entries()){const b=await begin(main,message,'daily-'+j.stopId+'-'+index);assert.equal(b.http,200);dailyInteractionMessages++;p=b.body;if(index<2){assert.equal(p.awaitingUser,true);assert.equal(state(main).awaiting.kind,'journey_daily');}}
    const daily=state(main).journeyExecution.stops[j.stopId].dailyPlan;assert.equal(daily.routine.confirmed,true);assert.equal(daily.confirmed,true);assert.ok(Object.values(daily.days).every(slots=>Object.values(slots).every(slot=>!slot.names?.length)));dailyConfirmedStops.push(j.stopId);continue;
   }
   if(p.roleId==='04'){
    legs.push([j.leg.from,j.leg.to,j.leg.dateExact]);
    // Parent can enter the first task via seed, so hydrate its canonical query
    // explicitly if it has not already been hydrated by the previous REST call.
    for(const query of require('./resource-queries.cjs').resourcePlan('04',state(main),input).queries){const h=await request('/api/agents/travel',{query:query.query,city:query.city,taskContext:check.resourceContext(p.taskId)});assert.equal(h.status,200);}
    const c=await complete(main,p,{options:[legOption(j)]});assert.equal(c.http,200);assert.equal(c.body.awaitingUser,true);assert.equal(state(main).journeyExecution.legs[j.legId].selected,null);completed.push(p.taskId);
    const bad=await begin(main,'不要选1','negative-'+j.legId);assert.equal(bad.http,200);assert.equal(state(main).journeyExecution.legs[j.legId].selected,null);
    const chosen=await begin(main,'1','select-'+j.legId);assert.equal(chosen.http,200,chosen.body.code+":"+chosen.body.message);assert.equal(state(main).journeyExecution.legs[j.legId].selected.train,'G123');assert.equal(state(main).journeyExecution.legs[j.legId].selected.bookingActionsPerformed,false);p=chosen.body;continue;
   }
   if(p.roleId==='05'){
    const data={days:input.routeRequest.expectedDays.map(d=>({day:d.day,date:d.date,events:[],note:'合成测试留白，场馆和接待未核实'})),conflicts:[]};const c=await complete(main,p,data);assert.equal(c.http,200);p=c.body;continue;
   }
   if(p.roleId==='06'){const c=await complete(main,p,{items:[],missing:['合成供应方未提供住宿餐饮实价']});assert.equal(c.http,200);p=c.body;continue;}
   if(p.roleId==='07'){const c=await complete(main,p,{conflicts:[],pendingChecks:['合成测试：跨腿接驳和团体余量待核实']});assert.equal(c.http,200);p=c.body;continue;}
   if(p.roleId==='08'){const c=await complete(main,p,{summary:'合成讨论草案',missing:['真实供应方未验证']});assert.equal(c.http,200);p=c.body;continue;}
   throw new Error('Unexpected role '+p.roleId);
  }
  assert.deepEqual(cities,['包头','大同','北京']);assert.deepEqual(legs,[['呼和浩特','包头','2026-11-20'],['包头','大同','2026-11-22'],['大同','北京','2026-11-24'],['北京','天津','2026-11-26']]);
  const evidence=check.db.prepare('SELECT task_id,payload FROM evidence WHERE scope=?').all(opened.scope).map(row=>({...JSON.parse(row.payload),taskId:row.task_id}));
  for(const role of ['03','04','06']){const tasks=check.db.prepare('SELECT task_id,input FROM tasks WHERE scope=? AND role=?').all(opened.scope,role);assert.equal(tasks.length,role==='04'?4:3,'all scopes of '+role+' must execute');for(const task of tasks){const input=JSON.parse(task.input),rows=evidence.filter(e=>e.taskId===task.task_id);assert.ok(rows.length>=1&&rows.length<=2);for(const e of rows){assert.equal(e.resourceTarget.tripId,opened.snapshot.tripId);assert.equal(e.resourceTarget.signature,input.journeyTask.signature);assert.equal(e.resourceTarget.conditionRevision,input.journeyTask.conditionRevision);if(role==='04')assert.equal(e.resourceTarget.legId,input.journeyTask.legId);else assert.equal(e.resourceTarget.city,input.journeyTask.target.city);assert.equal(e.bookingActionsPerformed,false);}}}
  for(const kind of ['empty','failure']){
   const o=scopeCases[kind],query=require('./resource-queries.cjs').resourcePlan('04',state(o),taskInput(o.packet)).queries[0],ctx=check.resourceContext(o.packet.taskId),call={query:query.query,city:query.city,taskContext:ctx};
   const first=await request('/api/agents/travel',call),value=await first.json();assert.equal(first.status,200);assert.equal(value.ok,kind==='empty');const before=JSON.parse(fs.readFileSync(callsFile,'utf8')).length;await request('/api/agents/travel',call);assert.equal(JSON.parse(fs.readFileSync(callsFile,'utf8')).length,before);
   const c=await complete(o,o.packet,{options:[legOption(taskInput(o.packet).journeyTask)]});assert.equal(c.http,200);assert.equal(state(o).journeyExecution.legs[taskInput(o.packet).journeyTask.legId].options.length,0);
  }
  const late=scopeCases.late,lateInput=taskInput(late.packet),q=require('./resource-queries.cjs').resourcePlan('04',state(late),lateInput).queries[0],beforeCalls=JSON.parse(fs.readFileSync(callsFile,'utf8')).length,pending=request('/api/agents/travel',{query:q.query,city:q.city,taskContext:check.resourceContext(late.packet.taskId)});for(let n=0;n<40&&JSON.parse(fs.readFileSync(callsFile,'utf8')).length===beforeCalls;n++)await pause(5);const changed=check.load(late.scope);changed.state.requirements.transportMode='包车';check.save(late.scope,changed.state,changed.revision);const stale=await pending;assert.equal(stale.status,409);assert.equal(check.db.prepare('SELECT COUNT(*) n FROM evidence WHERE task_id=?').get(late.packet.taskId).n,0);
  // Real MCP SDK initialization, list and authorization boundary.
  let protocol='2025-03-26';const rpc=async(method,params,id)=>{const r=await fetch(root+'/api/agents/mcp',{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json',accept:'application/json, text/event-stream','mcp-protocol-version':protocol},body:JSON.stringify({jsonrpc:'2.0',...(id===undefined?{}:{id}),method,params})}),raw=await r.text();let body;try{body=JSON.parse(raw);}catch{body=raw.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>JSON.parse(x.slice(5))).find(x=>x.id===id);}return {http:r.status,body};};
  const init=await rpc('initialize',{protocolVersion:protocol,capabilities:{},clientInfo:{name:'synthetic-journey-acceptance',version:'1'}},1);assert.equal(init.http,200);protocol=init.body.result.protocolVersion;await rpc('notifications/initialized',{},undefined);const list=await rpc('tools/list',{},2);assert.ok(list.body.result.tools.some(x=>x.name==='emc_travel_search'));
  const denied=await rpc('tools/call',{name:'emc_travel_search',arguments:{query:'查询任意其他城市',city:'大连',taskContext:context}},3);assert.equal(denied.body.result.isError,true);const error=JSON.parse(denied.body.result.content.find(c=>c.type==='text').text);assert.ok(['STALE_TASK','TASK_QUERY_SCOPE_DENIED'].includes(error.code));
  summary={ok:true,acceptance:'isolated_journey_real_sdk_http',realMcpTransport:true,realSQLiteStore:true,providerResponses:'synthetic_fixture_only',modelResponses:'synthetic_fixture_only',realSupplierQueried:false,productionDBModified:false,cities:3,dailyConfirmedStops:dailyConfirmedStops.length,dailyInteractionMessages,transportLegs:4,finalReturnCity:'天津',perTaskQueriesAtMost:2,selectedOnlyAfterUser:true,crossUserStatus:crossed.http,unauthenticatedStatus:unauthorized.status,foreignQueryStatus:wrong.status,staleProviderStatus:stale.status,failedAndEmptyNoCandidate:true,sourceBoundToTaskLegAndRevision:true,officialAlertsQueried:false,terminalStatus:p.status};
 }finally{if(check)check.db.close();child.kill('SIGTERM');await Promise.race([new Promise(r=>{if(child.exitCode!==null||child.signalCode!==null)return r();child.once('exit',r);}),pause(1500)]);if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}
 console.log(JSON.stringify(summary,null,2));return summary;
}
if(require.main===module)main().catch(error=>{console.error(JSON.stringify({ok:false,code:error.code||'ACCEPTANCE_FAILED',message:error.message}));process.exitCode=1;});
module.exports={main};
