'use strict';
// Real handler and SQLite Store; only MCP transport is stubbed here. The
// separate http-journey-acceptance script exercises the installed real SDK.
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
const requireLocal=createRequire(path.join(__dirname,'server.cjs')),core=require('./core.cjs'),resources=require('./resource-queries.cjs'),{seedJourney,syntheticProvider}=require('./journey-resource-fixture.cjs');
function fixture(t,options={}){
 let store,calls=0;const tools=new Map(),shape=()=>new Proxy({},{get:()=>()=>shape()}),z=Object.fromEntries(['string','number','enum','boolean'].map(k=>[k,()=>shape()]));
 class MemoryStore extends core.Store{constructor(unused,key){super(':memory:',key);store=this;}}
 const sdk={McpServer:class{registerTool(name,config,handler){tools.set(name,{config,handler});}},createMcpHandler:factory=>{factory();return {fetch:async()=>new Response('{}')};}};
 const context=vm.createContext({Buffer,URL,URLSearchParams,Headers,Request,Response,AbortSignal,setTimeout,clearTimeout,console:{log(){},error(){}},process:{env:{PORT:'33221',MCP_ACCESS_TOKEN:'synthetic-server-journey-secret-000000000',BRIDGE_KEY:'',EMC_UNIT_ID:'353067',EMC_AGENTS_DATA:'unused'},on(){}},fetch:async(url,init)=>{calls++;const u=new URL(url);assert.equal(u.origin,'http://127.0.0.1:3210');assert.equal(u.pathname,'/api/meituan');const data=options.provider?await options.provider(u,init):syntheticProvider(u.searchParams.get('query'));return new Response(JSON.stringify(data),{status:options.providerHttpStatus||200,headers:{'content-type':'application/json'}});},require:name=>{
  if(name==='node:http')return {createServer:()=>({listen(){},close(){}})};
  if(name==='node:fs')return {...fs,mkdirSync(){}};
  if(name==='node:module')return {createRequire:()=>name=>name==='@modelcontextprotocol/server'?sdk:{z}};
  if(name==='./core.cjs')return {...core,Store:MemoryStore};
  if(name==='./resource-queries.cjs'&&options.timeoutMs)return {...resources,executeQueries:(queries,search)=>resources.executeQueries(queries,search,{timeoutMs:options.timeoutMs})};
  return requireLocal(name);
 }});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'server.cjs'),'utf8'),context,{filename:'server.cjs'});t.after(()=>store.db.close());
 const identity={tenantId:'353067',actorId:'server-journey-contract',conversationId:'synthetic-only'},opened=seedJourney(store,identity,{draft:true});
 const packet=()=>store.envelope(opened.scope,store.prepareJourney(opened.scope,'test-prepare'));
 return {store,...opened,tools,packet,context,get calls(){return calls;},hydrate:p=>vm.runInContext('hydrateResources',context)(p),search:(...args)=>vm.runInContext('travelSearch',context)(...args),state:()=>store.snapshot(opened.scope).state,evidence:p=>store.taskEvidence(store.resourceContext(p.taskId)),plan:p=>{const task=store.db.prepare('SELECT * FROM tasks WHERE task_id=?').get(p.taskId);return resources.resourcePlan(task.role,store.load(opened.scope).state,JSON.parse(task.input));}};
}
const wait=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
test('server水合按真实任务绑定单腿并复用回执，伪packet全局城市和供应方resourceTarget不能改归属',async t=>{
 const f=fixture(t,{provider:async u=>({...syntheticProvider(u.searchParams.get('query')),resourceTarget:{tripId:'FORGED',legId:'OTHER'}})}),p=f.packet(),plan=f.plan(p);assert.equal(p.roleId,'04');assert.ok(plan.queries.length>=1&&plan.queries.length<=2);
 const tampered={...p,tripStateJson:JSON.stringify({requirements:{destination:'大连',travelDateExact:'2099-01-01'}})},[one,two]=await Promise.all([f.hydrate(tampered),f.hydrate(tampered)]);assert.equal(f.calls,plan.queries.length);assert.match(one.prompt,/单腿交通/);assert.match(two.prompt,/原始链接/);
 const evidence=f.evidence(p);assert.equal(evidence.length,plan.queries.length);for(const e of evidence){assert.equal(e.resourceTarget.tripId,p.tripId);assert.equal(e.resourceTarget.legId,plan.queries[0].resourceTarget.legId);assert.equal(e.resourceTarget.departureDateExact,'2026-11-20');assert.equal(e.bookingActionsPerformed,false);assert.match(e.query,/呼和浩特至包头/);assert.doesNotMatch(e.query,/大连|2099/);}
 await f.hydrate(p);assert.equal(f.calls,plan.queries.length);
});
test('MCP任务查询拒绝未列出的城市/日期/额外查询，不把任意查询伪盖成本腿来源',async t=>{
 const f=fixture(t),p=f.packet(),context=f.store.resourceContext(p.taskId),q=f.plan(p).queries[0];
 await assert.rejects(f.search('查询2099-01-01北京到大连机票','大连',context),e=>e.code==='TASK_QUERY_SCOPE_DENIED');assert.equal(f.calls,0);assert.equal(f.evidence(p).length,0);
 await f.search(q.query,q.city,context);await f.search(q.query,q.city,context);assert.equal(f.calls,1);assert.equal(f.evidence(p).length,1);
});
test('server失败和空返回保留真实未完成状态，不重复查或制造来源报价',async t=>{
 for(const provider of [async()=>({ok:false,status:'error',code:'SYNTHETIC_PROVIDER_DOWN',links:[]}),async()=>({ok:true,status:'success',markdown:'',links:[]})]){
  const f=fixture(t,{provider}),p=f.packet(),n=f.plan(p).queries.length;await f.hydrate(p);await f.hydrate(p);assert.equal(f.calls,n);assert.equal(f.evidence(p).length,n);assert.ok(f.evidence(p).every(x=>!x.markdown&&!x.links.length));
 }
});
test('server资源总deadline可终止不遵守signal的上游，迟到成功不能再写第二份receipt',async t=>{
 const gate=wait(),f=fixture(t,{timeoutMs:15,provider:async u=>{await gate.promise;return syntheticProvider(u.searchParams.get('query'));}}),p=f.packet(),n=f.plan(p).queries.length;
 const output=await f.hydrate(p);assert.match(output.prompt,/RESOURCE_LOOKUP_TIMEOUT/);assert.equal(f.evidence(p).length,n);assert.ok(f.evidence(p).every(x=>x.ok===false));gate.resolve();await new Promise(r=>setTimeout(r,20));assert.equal(f.evidence(p).length,n);assert.ok(f.evidence(p).every(x=>x.ok===false));await f.hydrate(p);assert.equal(f.calls,n);
});
test('server等待上游时即使遗漏revision递增但交通方式改变，旧签名回包也不写receipt',async t=>{
 const gate=wait(),started=wait(),f=fixture(t,{provider:async u=>{started.resolve();await gate.promise;return syntheticProvider(u.searchParams.get('query'));}}),p=f.packet(),pending=f.hydrate(p);await started.promise;
 const row=f.store.load(f.scope);row.state.requirements.transportMode='包车';f.store.save(f.scope,row.state,row.revision);gate.resolve();await assert.rejects(pending,e=>e.code==='STALE_TASK');assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM evidence WHERE task_id=?').get(p.taskId).n,0);
});
test('server缺本腿明确日期不拿全局日期猜，零查询并显示日期缺口',async t=>{
 const f=fixture(t),row=f.store.load(f.scope);row.state.requirements.travelDate=null;row.state.requirements.travelDateExact=null;f.store.save(f.scope,row.state,row.revision);const p=f.packet();assert.equal(p.roleId,'04');await f.hydrate(p);assert.equal(f.calls,0);assert.equal(f.evidence(p).length,0);
});
test('真实server路径保留HTTP200和oktrue原语义，但业务拒绝不得伪称查到班次；同任务不自动重查',async t=>{
 const markdown='这些业务目前还不在小团的服务范围内！不过我可以帮你制定目的地攻略。',f=fixture(t,{provider:async()=>({ok:true,status:'success',markdown,summary:markdown,links:[]})}),p=f.packet(),n=f.plan(p).queries.length,packet=await f.hydrate(p);
 assert.equal(f.calls,n);for(const r of f.evidence(p)){assert.equal(r.ok,true);assert.equal(r.status,'success');assert.equal(r.upstreamHttpStatus,200);assert.equal(r.httpAvailable,true);assert.equal(r.providerReportedSuccess,true);assert.equal(r.businessStatus,'unsupported');assert.equal(r.usableEvidence,false);assert.equal(r.priceEvidenceStatus,'not_eligible');assert.equal(r.markdown,markdown);assert.deepEqual(r.links,[]);}
 assert.match(packet.prompt,/HTTP成功或ok=true不等于业务有结果/);assert.match(packet.prompt,/"businessStatus":"unsupported"/);assert.match(packet.prompt,/"usableEvidence":false/);await f.hydrate(p);assert.equal(f.calls,n);
});
test('server以实际HTTP503覆盖上游自报业务成功，空壳HTTP200独立标empty而不丢原ok/status',async t=>{
 const failed=fixture(t,{providerHttpStatus:503,provider:async()=>({ok:true,status:'success',markdown:'供应方正文',links:[]})}),p=failed.packet(),q=failed.plan(p).queries[0],result=await failed.search(q.query,q.city,failed.store.resourceContext(p.taskId));assert.equal(result.ok,true);assert.equal(result.status,'success');assert.equal(result.upstreamHttpStatus,503);assert.equal(result.httpAvailable,false);assert.equal(result.businessStatus,'error');assert.equal(result.usableEvidence,false);assert.equal(result.businessReason,'http_unsuccessful');
 const empty=fixture(t,{provider:async()=>({ok:true,status:'success',markdown:'',links:[]})}),ep=empty.packet();await empty.hydrate(ep);for(const r of empty.evidence(ep)){assert.equal(r.upstreamHttpStatus,200);assert.equal(r.businessStatus,'empty');assert.equal(r.usableEvidence,false);}
});
test('旧已保存receipt投影重算业务元数据，不信伪usable；无价场馆正文仍是业务返回',async t=>{
 const f=fixture(t),p=f.packet(),plan=f.plan(p);for(const q of plan.queries)f.store.resourceReceipt(f.store.resourceContext(p.taskId),q.query,{ok:true,status:'success',query:q.query,resourceTarget:q.resourceTarget,queryKind:q.kind,upstreamHttpStatus:200,markdown:'这些业务目前还不在小团的服务范围内。',summary:'',links:[],businessStatus:'returned',usableEvidence:true});const out=await f.hydrate(p);assert.equal(f.calls,0);assert.match(out.prompt,/"businessStatus":"unsupported"/);assert.match(out.prompt,/"usableEvidence":false/);
 const intro=fixture(t,{provider:async()=>({ok:true,status:'success',markdown:'合成馆地址：包头市合成路。开放、费用、预约待核实。',links:[]})}),result=await intro.search('查询包头场馆介绍','包头');assert.equal(result.businessStatus,'returned');assert.equal(result.usableEvidence,true);assert.equal(result.priceEvidenceStatus,'not_present');
});
test('0.9.2公开OpenAPI准确描述原生导出开关、history游标及平台payload/旅行包装接口',t=>{
 const f=fixture(t),schema=JSON.parse(vm.runInContext('JSON.stringify(schema)',f.context)),run=schema.paths['/api/agents/run'].post.requestBody.content['application/json'].schema,props=run.properties,travel=schema.paths['/api/agents/travel'];assert.match(schema.info.version,/^\d+\.\d+\.\d+$/);assert.equal(props.nativeExportEnabled.type,'boolean');assert.equal(props.afterSeq.type,'integer');assert.equal(props.afterSeq.minimum,0);assert.deepEqual(props.entryMode.enum,['start','continue','auto']);assert.equal(props.tripId.maxLength,200);assert.equal(props.payload.type,'string');assert.ok(run.anyOf.some(x=>x.required.includes('payload')));
 const ts=travel.post.requestBody.content['application/json'].schema;assert.equal(ts.properties.query.maxLength,200);assert.equal(ts.properties.city.maxLength,40);assert.equal(ts.properties.taskContext.maxLength,1500);assert.ok(ts.properties.params);assert.ok(ts.properties.input);assert.ok(travel.get.parameters.find(x=>x.name==='query').required);assert.equal(f.calls,0);
});
