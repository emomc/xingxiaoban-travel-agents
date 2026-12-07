'use strict';
// Real controller/SQLite entry points; every product below is synthetic.
// The refusal text itself was captured in the authorized two-query audit.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs'),guards=require('./guardrails.cjs');
const {normalizeLegCandidates,legTarget}=require('./journey-transport.cjs');
const {runFocusedSearch}=require('./focused-flow.cjs');
const refusal='这些业务目前还不在小团的服务范围内！不过我可以帮你制定目的地攻略。';
const leg={id:'business-leg',signature:'current-business-signature',source:'user_constraint',from:'呼和浩特',to:'包头',dateExact:'2026-11-20',mode:'铁路',hardConditions:{}};
const task={kind:'transport_leg',legId:leg.id,signature:leg.signature,tripId:'synthetic-business-trip',conditionRevision:1,leg,target:{fromCity:leg.from,toCity:leg.to,departureDateExact:leg.dateExact}};
const option={name:'合成铁路',train:'K1',from:'呼和浩特',to:'包头',depart:'09:00',arrive:'11:00',price:49,link:'https://example.invalid/business-train'};
const trainQuote='呼和浩特→包头 K1 2026-11-20 09:00出发 2026-11-20 11:00到达 单人49元';
function receipt(extra={}){return {receiptId:'synthetic-business-source',payload:{ok:true,status:'success',upstreamHttpStatus:200,queryKind:'rail',resourceTarget:legTarget(task),markdown:`[${trainQuote}](${option.link})`,links:[option.link],...extra}};}
test('有完整班次表象也不能从明确不支持本项业务的回执采纳交通，模型自报true不能翻转',()=>{
 const good=receipt();assert.ok(guards.transportEvidence(option,[good],{fromCity:leg.from,toCity:leg.to,departureDateExact:leg.dateExact}));assert.equal(normalizeLegCandidates({journeyTask:task,receipts:[good],modelOptions:[option]}).options.length,1);
 const declined=receipt({summary:refusal,businessStatus:'returned',usableEvidence:true});assert.equal(guards.transportEvidence(option,[declined],{fromCity:leg.from,toCity:leg.to,departureDateExact:leg.dateExact}),null);assert.equal(normalizeLegCandidates({journeyTask:task,receipts:[declined],modelOptions:[option]}).options.length,0);
});
test('完整班次原文若仅指向导航也不能充当票务或接驳价格证据',()=>{
 const link='https://uri.amap.com/navigation?from=1,2&to=3,4',r=receipt({markdown:`[${trainQuote}](${link})`,links:[link]});assert.equal(guards.transportEvidence({...option,link},[r],{fromCity:leg.from,toCity:leg.to,departureDateExact:leg.dateExact}),null);assert.equal(normalizeLegCandidates({journeyTask:task,receipts:[r],modelOptions:[{...option,link}]}).options.length,0);
});
test('费用报价消费回执业务语义，明确拒绝或HTTP失败不能凭oktrue进入参考价',()=>{
 const quote='合成馆 门票20元/人',row={name:'合成馆',category:'活动',amount:20,basis:'per_person',source:{receiptId:'synthetic-business-source',quote}},good=receipt({queryKind:'attractions',markdown:quote,summary:''});assert.equal(guards.quotedPrice(row,[good]),true);
 for(const extra of [{summary:refusal},{upstreamHttpStatus:503},{usableEvidence:false}])assert.equal(guards.quotedPrice(row,[receipt({queryKind:'attractions',markdown:quote,...extra})]),false);
});
const identity={tenantId:'353067',actorId:'business-semantics-only',conversationId:'synthetic-isolated-no-network'};
test('真实Store独立查询HTTP200业务拒绝降级失败，保留条件且不自动再查',async t=>{
 const store=new Store(':memory:','business-semantic-store-synthetic-00000000');t.after(()=>store.db.close());const opened=store.open(identity),scope=opened.scope;store.patch(scope,{destination:'旧主行程城市',groupSize:17},store.load(scope).revision);const before=structuredClone(store.snapshot(scope).state.requirements);let calls=0;
 const raw={ok:true,status:'success',upstreamHttpStatus:200,markdown:refusal,links:['https://example.invalid/guide']},frozen=JSON.stringify(raw),args={store,identity,message:'帮我找包头接待20名师生的餐馆',requestId:'declined-focused',search:async()=>{calls++;return raw;}};
 const result=await runFocusedSearch(args);assert.equal(result.status,'focused_lookup_failed');assert.equal(result.focusedSearch.results[0].businessStatus,'unsupported');assert.equal(result.focusedSearch.results[0].upstreamHttpStatus,200);assert.equal(result.focusedSearch.results[0].usableEvidence,false);assert.equal(result.focusedSearch.results[0].providerReportedSuccess,true);assert.deepEqual(result.links,[]);assert.match(result.replyText,/暂不支持/);assert.equal(result.focusedSearch.conditions.city,'包头');assert.equal(result.focusedSearch.conditions.groupSize,20);assert.deepEqual(store.snapshot(scope).state.requirements,before);assert.equal(JSON.stringify(raw),frozen);assert.equal(calls,1);assert.deepEqual(await runFocusedSearch(args),result);assert.equal(calls,1);assert.equal(store.db.prepare('SELECT count(*) n FROM tasks').get().n,0);
});
test('真实Store双项资源查询一项空壳保留另一项介绍，无价内容不会判业务失败或全程报价',async t=>{
 const store=new Store(':memory:','business-semantic-partial-synthetic-0000000');t.after(()=>store.db.close());let calls=0;const result=await runFocusedSearch({store,identity,message:'帮我找包头酒店和餐馆',requestId:'partial-business',search:async(q,c,o)=>{calls++;return o.queryKind==='dining'?{ok:true,upstreamHttpStatus:200,msg:'操作成功',data:null}:{ok:true,upstreamHttpStatus:200,markdown:'合成酒店地址：包头市合成路。房型、价格及团体接待待核实。',links:['https://example.invalid/hotel']};}});
 assert.equal(calls,2);assert.equal(result.status,'focused_partial');const dining=result.focusedSearch.results.find(x=>x.kind==='dining'),hotel=result.focusedSearch.results.find(x=>x.kind==='lodging');assert.equal(dining.businessStatus,'empty');assert.equal(dining.usableEvidence,false);assert.equal(hotel.businessStatus,'returned');assert.equal(hotel.ok,true);assert.equal(hotel.priceEvidenceStatus,'not_present');assert.match(result.replyText,/合成酒店/);assert.deepEqual(result.links,['https://example.invalid/hotel']);
});
function venueStore(t,{declined=false,empty=false}={}){
 const store=new Store(':memory:','business-semantic-venue-synthetic-00000000'),actor={...identity,conversationId:'venue-'+(declined?'declined':empty?'empty':'intro')},scope=store.scope(actor);t.after(()=>store.db.close());let p=store.begin(actor,'20名师生2026年11月20日从呼和浩特出发去包头，研学1天包含往返，人均不超过500元，方向注重实践，先出讨论草案。','venue-business-start',{entryMode:'start'});
 const input=()=>JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input),record=data=>(p=store.record(scope,p.taskId,{role:p.roleId,status:'draft',questions:[],data}));
 for(let n=0;n<12&&!p.done&&p.roleId!=='03';n++)record({});assert.equal(p.roleId,'03',p.replyText);
 const markdown='## 合成实践馆\n地址：包头市合成路1号\n简介：提供实践活动介绍，票价与团体接待仍待核实。',raw={ok:true,status:'success',upstreamHttpStatus:200,queryKind:'attractions',sourceType:'provider_response',summary:declined?refusal:'',markdown:empty?'':markdown,links:[],usableEvidence:true,businessStatus:'returned'},rid=store.resourceReceipt(store.resourceContext(p.taskId),'合成场馆资料，不代表真实供应方报价',raw);
 record({candidates:[{name:'合成实践馆',location:'包头市合成路1号',source:'provider_response',sourceReceiptId:rid,verification:'已核实真实场馆'}]});
 let n=0;return {store,scope,raw,rid,input,record,send:message=>(p=store.begin(actor,message,'venue-business-answer-'+(++n),{entryMode:'continue',tripId:p.tripId})),state:()=>store.snapshot(scope).state,get packet(){return p;}};
}
test('真实Store03明确业务拒绝或空壳不能冒充provider场馆来源，原回执照常保留',t=>{
 for(const kind of ['declined','empty']){const f=venueStore(t,{[kind]:true}),candidate=f.state().artifacts['03'].result.data.candidates[0];assert.equal(candidate.source,'unverified_candidate');assert.equal(candidate.sourceReceiptId,null);assert.equal(candidate.location,'位置待核实');const stored=f.store.db.prepare('SELECT payload FROM evidence WHERE receipt_id=?').get(f.rid);assert.deepEqual(JSON.parse(stored.payload),f.raw);}
});
test('真实Store03场馆仅有名称地址介绍也保留provider参考，不要求先编票价才能采来源',t=>{
 const f=venueStore(t),candidate=f.state().artifacts['03'].result.data.candidates[0];assert.equal(candidate.source,'provider_response');assert.equal(candidate.sourceReceiptId,f.rid);assert.equal(candidate.location,'包头市合成路1号');assert.ok(!/已核实真实场馆/.test(candidate.verification));assert.ok(!candidate.amount);
});
test('真实Store后续06投影重新派生业务状态，拒绝/空壳/无价介绍三种分层且不信模型usable',t=>{
 for(const [kind,expected,usable]of [['declined','unsupported',false],['empty','empty',false],['intro','returned',true]]){
  const f=venueStore(t,{declined:kind==='declined',empty:kind==='empty'});assert.equal(f.state().awaiting.kind,'spots');f.send('1');for(let n=0;n<16&&!f.packet.done&&f.packet.roleId!=='06';n++)f.record(f.packet.roleId==='05'?{days:f.input().routeRequest.expectedDays.map(d=>({day:d.day,date:d.date,events:[],note:'合成活动时段待安排，未补真实信息'}))}:{});assert.equal(f.packet.roleId,'06',f.packet.replyText);
  const projected=f.input().artifacts['03'].authoritativeResourceReceipts.find(r=>r.receiptId===f.rid);assert.equal(projected.businessStatus,expected);assert.equal(projected.usableEvidence,usable);assert.equal(projected.upstreamHttpStatus,200);assert.equal(projected.httpAvailable,true);assert.equal(projected.providerReportedSuccess,true);assert.equal(projected.priceEvidenceStatus,usable?'not_present':'not_eligible');assert.equal(projected.completeReceiptStored,true);assert.equal(projected.markdown,f.raw.markdown);
 }
});
