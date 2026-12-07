'use strict';
// Execute the actual server handler and real SQLite Store. The SDK transport
// is stubbed; no browser, supplier, plugin, production DB or network is used.
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
const localRequire=createRequire(path.join(__dirname,'server.cjs')),core=require('./core.cjs');
const SECRET='SYNTHETIC_EXPORT_RESET_SERVER_SECRET_00000000',identity={tenantId:'353067',actorId:'synthetic-export-reset-actor',conversationId:'synthetic-export-reset-conversation'},FIELDS=['exportFormat','exportToFormat','exportWordContent','exportCsvContent','exportTitle'];
function fixture(t){
 let handler,store;const logs=[],z={},shape=()=>new Proxy({},{get:()=>()=>shape()});for(const k of ['string','number','enum','boolean'])z[k]=()=>shape();
 class MemoryStore extends core.Store{constructor(unused,secret){super(':memory:',secret);store=this;}}
 const sdk={McpServer:class{registerTool(){}},createMcpHandler:factory=>{factory();return {fetch:async()=>new Response('{}')};}};
 const context=vm.createContext({Buffer,URL,URLSearchParams,Headers,Request,Response,AbortSignal,setTimeout,clearTimeout,console:{log:s=>logs.push(JSON.parse(s)),error(){}},fetch:async()=>{throw Error('No provider call is authorized by this test');},process:{env:{PORT:'33223',MCP_ACCESS_TOKEN:SECRET,BRIDGE_KEY:'',EMC_UNIT_ID:'353067',EMC_AGENTS_DATA:'unused-memory-only'},on(){}},require:name=>{
  if(name==='node:http')return {createServer:fn=>{handler=fn;return {listen(){},close(){}};}};
  if(name==='node:fs')return {...fs,mkdirSync(){}};
  if(name==='node:module')return {createRequire:()=>id=>id==='@modelcontextprotocol/server'?sdk:{z}};
  if(name==='./core.cjs')return {...core,Store:MemoryStore};return localRequire(name);
 }});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'server.cjs'),'utf8'),context,{filename:'server.cjs'});t.after(()=>store.db.close());const opened=store.open(identity),scope=opened.scope,row=store.load(scope);
 row.state.requirements={departCity:'呼和浩特',destination:'包头',travelDateExact:'2026-11-20',travelDate:'2026年11月20日',tripDays:1,travelTimeIncluded:true,groupSize:20,studyDirection:'实践研学',planningMode:'draft'};row.state.confirmedDestination=true;row.state.lastReply='合成当前行程草案，未发生真实预约。';row.state.artifacts={'05':{stale:false,result:{data:{days:[{day:1,date:'2026-11-20',events:[{name:'合成实践活动',start:null,end:null,kind:'activity'}]}]}}}};store.save(scope,row.state,row.revision);
 let counter=0;return {store,scope,tripId:opened.snapshot.tripId,token:opened.scopeToken,logs,get trace(){return logs.filter(x=>x.event==='workflow_packet');},async call(extra={},options={}){
  const body={...identity,scopeToken:opened.scopeToken,tripId:opened.snapshot.tripId,entryMode:'continue',requestId:'synthetic-reset-'+(++counter),...extra},wire=options.direct?body:{payload:JSON.stringify(body)},bytes=Buffer.from(JSON.stringify(wire)),req={url:'/api/agents/run',method:'POST',headers:{host:'127.0.0.1:33223','content-type':'application/json',...(options.authorized===false?{}:{authorization:'Bearer '+SECRET})},async *[Symbol.asyncIterator](){yield bytes;}};let status=0,text='';const res={setHeader(){},writeHead:s=>{status=s;},end:s=>{text+=s||'';},write:s=>{text+=s;}};await handler(req,res);const raw=JSON.parse(text);return {status,raw,packet:raw.packetJson?JSON.parse(raw.packetJson):null};
 }};
}
function assertCleared(packet){assert.equal(packet.exportKind,'none');for(const name of FIELDS){assert.ok(Object.hasOwn(packet,name),name+' must be explicitly sent');assert.equal(packet[name],'',name);}assert.equal(packet.tripStateJson,undefined);}
test('真实handler先Excel导出再read快照，后一包必须显式清空全部导出控制字段',async t=>{
 const f=fixture(t),before=f.store.snapshot(f.scope),out=await f.call({op:'begin',nativeExportEnabled:true,userMessage:'导出Excel'});assert.equal(out.status,200);assert.deepEqual(Object.keys(out.raw),['packetJson']);assert.equal(out.packet.exportKind,'excel');assert.equal(out.packet.exportFormat,'xlsx');assert.equal(out.packet.exportToFormat,'xlsx');assert.match(out.packet.exportCsvContent,/合成实践活动/);assert.equal(out.packet.exportWordContent,'');assert.deepEqual(f.store.snapshot(f.scope),before);
 const read=await f.call({op:'read'});assert.equal(read.status,200);assert.equal(read.packet.status,'snapshot');assert.match(read.packet.replyText,/当前行程草案/);assertCleared(read.packet);assert.equal(read.packet.tripId,out.packet.tripId);assert.deepEqual(f.store.snapshot(f.scope),before);assert.deepEqual(f.trace.map(x=>x.exportKind),['excel','none']);
});
test('真实handler先Word导出再角色任务和closed包，普通响应均none且不带旧内容',async t=>{
 const f=fixture(t),out=await f.call({op:'begin',nativeExportEnabled:true,userMessage:'导出Word'});assert.equal(out.packet.exportKind,'word');assert.match(out.packet.exportWordContent,/合成实践活动/);assert.equal(out.packet.exportCsvContent,'');
 const role=await f.call({op:'begin',nativeExportEnabled:true,userMessage:'预算改成人均不超过450元'});assert.equal(role.status,200);assert.match(role.packet.roleId,/^0[1-8]$/);assert.equal(role.packet.done,false);assertCleared(role.packet);assert.equal(f.store.snapshot(f.scope).state.requirements.budgetLimit,450);
 const closed=await f.call({op:'begin',nativeExportEnabled:true,userMessage:'结束'});assert.equal(closed.status,200);assert.equal(closed.packet.finished,true);assert.equal(closed.packet.done,true);assertCleared(closed.packet);assert.deepEqual(f.trace.map(x=>x.exportKind),['word','none','none']);
});
test('CSV真实导出仍走excel内容，未明确格式时只问格式且清空内容；直接JSON的packetJson同样清空',async t=>{
 const f=fixture(t),csv=await f.call({op:'begin',nativeExportEnabled:true,userMessage:'导出CSV'});assert.equal(csv.packet.exportKind,'excel');assert.equal(csv.packet.exportFormat,'csv');assert.equal(csv.packet.exportToFormat,'csv');assert.match(csv.packet.exportCsvContent,/记录类型/);
 const ask=await f.call({op:'begin',nativeExportEnabled:true,userMessage:'导出行程'});assert.equal(ask.packet.status,'needs_input');assertCleared(ask.packet);const direct=await f.call({op:'read'},{direct:true});assertCleared(direct.packet);assert.equal(f.trace.length,2);
});
test('wire日志仅有固定状态元数据，未记录消息、身份、授权、trip或导出正文，拒绝请求不产成功packet日志',async t=>{
 const f=fixture(t);await f.call({op:'begin',nativeExportEnabled:true,userMessage:'导出Excel'});await f.call({op:'read'});assert.equal(f.trace.length,2);
 for(const line of f.trace)assert.deepEqual(Object.keys(line).sort(),['event','status','done','endTurn','finished','roleId','exportKind'].sort());const logged=JSON.stringify(f.logs);for(const value of [SECRET,identity.actorId,identity.conversationId,identity.tenantId,f.tripId,f.token,'导出Excel','合成实践活动','scopeToken','taskContext','exportCsvContent','exportWordContent'])assert.ok(!logged.includes(value),value);
 assert.equal((await f.call({op:'read'},{authorized:false})).status,401);assert.equal((await f.call({op:'read',actorId:'other-user'})).status,403);assert.equal(f.trace.length,2);
});
test('endTurn由真实pending角色的done计算为false，不接受请求自报true且不改变finished',async t=>{
 for(const direct of [false,true]){const f=fixture(t),out=await f.call({op:'begin',nativeExportEnabled:true,userMessage:'预算改成人均不超过450元',endTurn:true},{direct});assert.equal(out.status,200);assert.equal(out.packet.done,false);assert.equal(out.packet.endTurn,false);assert.equal(out.packet.finished,false);assert.equal(out.raw.endTurn,undefined);assert.notEqual(f.store.snapshot(f.scope).state.closed,true);}
});
test('endTurn覆盖needs_input/snapshot/export_prepared/closed，结束本轮不改变原业务finished',async t=>{
 for(const direct of [false,true]){const f=fixture(t),requests=[{op:'begin',nativeExportEnabled:true,userMessage:'导出行程',status:'needs_input',finished:false},{op:'read',status:'snapshot',finished:false},{op:'begin',nativeExportEnabled:true,userMessage:'导出Excel',status:'export_prepared',finished:false},{op:'begin',nativeExportEnabled:true,userMessage:'结束',status:'closed',finished:true}];for(const step of requests){const {status,finished,...args}=step,out=await f.call({...args,endTurn:false},{direct});assert.equal(out.status,200);assert.equal(out.packet.status,status);assert.equal(out.packet.done,true);assert.equal(out.packet.endTurn,true);assert.equal(out.packet.finished,finished);assert.equal(out.raw.endTurn,undefined);if(!direct)assert.equal(f.trace.at(-1).endTurn,true);}}
});
test('真实complete角色08生成draft时endTurn=true、finished=false，模型和body不能改成本轮继续或业务关闭',async t=>{
 for(const direct of [false,true]){const f=fixture(t),row=f.store.load(f.scope);row.state.run={id:'synthetic-end-turn-run',requestId:'seed-run',message:'合成草案任务',cursor:7,started:1};f.store.save(f.scope,row.state,row.revision);const task=f.store.prepare(f.scope,'08','synthetic-final-draft');assert.equal(task.done,false);const out=await f.call({op:'complete',taskId:task.taskId,modelOutput:{role:'08',status:'draft',data:{},reply:'合成模型草案',endTurn:false,done:false,finished:true},endTurn:false},{direct});assert.equal(out.status,200);assert.equal(out.packet.status,'needs_input');assert.ok(out.packet.interactionOptions.some(x=>x.text==='保留待核实项，进入下一步'));assert.equal(out.packet.done,true);assert.equal(out.packet.endTurn,true);assert.equal(out.packet.finished,false);assertCleared(out.packet);assert.equal(out.raw.endTurn,undefined);assert.notEqual(f.store.snapshot(f.scope).state.closed,true);}
});
