'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs'),tickets=require('./ticket-plan.cjs'),selection=require('./transport-selection.cjs');
const {workflowInteractionOptions}=require('./workflow-interaction.cjs');
function fixture(t,{included=true,draft=false}={}){
 const store=new Store(':memory:','ticket-plan-regression-synthetic-secret-0000000'),id={tenantId:'test',actorId:'tickets',conversationId:'synthetic'},opened=store.open(id),s=opened.snapshot.state;
 t.after(()=>store.db.close());
 s.requirements={departCity:'呼和浩特',destination:'西安',travelDate:'2026年12月20日',travelDateExact:'2026-12-20',tripDays:8,travelTimeIncluded:included,studyDirection:'实践',planningMode:draft?'draft':'guided',...(included?{}:{activityStartDateExact:'2026-12-20',returnDateExact:'2026-12-27'})};
 s.confirmedDestination=true;s.selectedSpots=['合成馆'];s.run={id:'synthetic-run',message:'合成需求',requestId:'synthetic-start'};store.save(opened.scope,s,0);
 let p=store.prepare(opened.scope,'04','synthetic-transport');
 return {store,id,scope:opened.scope,get p(){return p;},state:()=>store.snapshot(opened.scope).state,
  record(data){return p=store.record(opened.scope,p.taskId,{role:'04',status:'draft',data});},
  send(text,key){return p=store.begin(id,text,key,{entryMode:'continue',tripId:store.snapshot(opened.scope).tripId});},
  source({dates=true,badReturn=false}={}){const links=['https://example.invalid/out','https://example.invalid/back'];
   const out={train:'D1',from:'呼和浩特',to:'西安',depart:'07:00',arrive:'14:00',price:200,link:links[0]},back={train:'D2',from:'西安',to:'呼和浩特',depart:'15:00',arrive:'22:00',price:210,link:links[1]};
   const q1=dates?'2026-12-20 07:00出发 2026-12-20 14:00到达':'07:00—14:00',q2=dates?`2026-12-27 15:00出发 ${badReturn?'2026-12-29':'2026-12-27'} 22:00到达`:'15:00—22:00';
   store.resourceReceipt(store.resourceContext(p.taskId),'合成测试资料，不是真实票务',{ok:true,queryKind:'rail',links,markdown:`[D1 呼和浩特→西安 ${q1} 单人200元](${links[0]})\n[D2 西安→呼和浩特 ${q2} 单人210元](${links[1]})`});
   return {options:[{name:'合成完整往返',outbound:out,return:back}]};}
 };
}
test('有钟点、价格和链接但无服务日期时，不再展示可确认的往返选项或偷跳05',t=>{
 const f=fixture(t);f.record(f.source({dates:false}));const s=f.state();assert.equal(s.awaiting.kind,'transport');assert.equal(f.p.status,'needs_input');assert.equal(selection.choices(s).length,0);assert.match(f.p.replyText,/往返交通还没有规划完整/);
 assert.equal(f.store.db.prepare("SELECT count(*) n FROM tasks WHERE role='05'").get().n,0);
 assert.deepEqual(workflowInteractionOptions(f.p).map(x=>x.text),['重新查询往返交通','自己修改','保留待核实项，进入下一步','先提问或聊聊']);
 f.send('方案1','bad-choice');assert.ok(!f.state().confirmedTransport);assert.equal(f.state().awaiting.kind,'transport');
});
test('手填抵离时间只解决活动窗口，05/08和读取完整行程仍须有往返票务方案',t=>{
 const f=fixture(t);f.record({options:[]});let row=f.store.load(f.scope);Object.assign(row.state.requirements,{arrivalAt:'2026年12月20日10:00抵达西安',departureAt:'2026年12月27日15:00离开西安'});f.store.save(f.scope,row.state,row.revision);
 for(const role of ['05','08']){const p=f.store.prepare(f.scope,role,'blocked-'+role);assert.equal(p.status,'needs_input');assert.match(p.replyText,/不能代替往返班次/);}
 const text=f.store.renderFinal(f.state());assert.match(text,/补齐票务方案/);assert.doesNotMatch(text,/逐日安排|已选交通方案/);
});
test('两程完整来源日期经验证并显式选择后才进入05，展示每程原链接',t=>{
 const f=fixture(t);f.record(f.source());const s=f.state();assert.equal(tickets.review(s).ready,false);assert.equal(selection.choices(s).length,1);assert.match(f.p.replyText,/2026-12-20 07:00/);assert.match(f.p.replyText,/2026-12-27 22:00/);assert.match(f.p.replyText,/https:\/\/example.invalid\/out/);assert.match(f.p.replyText,/https:\/\/example.invalid\/back/);
 f.send('方案1','confirm');assert.equal(tickets.review(f.state()).ready,true);assert.equal(f.p.roleId,'05');assert.equal(f.state().confirmedTransport.ref,f.state().recommendedTransport.ref);
});
test('重新查询创建独立04且不复用旧任务票据，不取消原有景点和需求',t=>{
 const f=fixture(t);f.record({options:[],missing:['供应方没有返回可对齐的完整班次']});const old=f.state().artifacts['04'].taskId,before=f.state();f.send('重新查询往返交通','retry');assert.equal(f.p.roleId,'04');assert.notEqual(f.p.taskId,old);assert.deepEqual(f.state().requirements,before.requirements);assert.deepEqual(f.state().selectedSpots,before.selectedSpots);assert.equal(f.store.taskEvidence(f.store.resourceContext(f.p.taskId)).length,0);
 const duplicate=f.send('重新查询往返交通','retry');assert.equal(duplicate.taskId,f.p.taskId);
});
test('伪造序列化日期、过期回执或超出全程的返程不能绕过票务门槛',t=>{
 const f=fixture(t);f.record(f.source({dates:false}));const row=f.store.load(f.scope);for(const leg of [row.state.transportOptions[0].outbound,row.state.transportOptions[0].return])Object.assign(leg.sourceDates,{providerDepartureDateExact:'2026-12-20',arrivalDateExact:'2026-12-20'});assert.equal(tickets.review(row.state).ready,false);
 row.state.artifacts['04'].stale=true;assert.equal(selection.choices(row.state).length,0);
});
test('净研学不含交通也须规划往返；同城和用户明确的讨论草案不伪造城际票务',t=>{
 const f=fixture(t,{included:false});f.record({options:[]});assert.equal(f.state().awaiting.kind,'transport');assert.equal(tickets.review(f.state()).ready,false);
 const s=f.state();s.requirements.destination='呼和浩特';assert.equal(tickets.required(s),false);s.requirements.destination='西安';s.requirements.planningMode='draft';assert.equal(tickets.required(s),false);
});

test('全程末日是回到出发地的边界，不冒充跨夜返程的实际发车日',t=>{
 const f=fixture(t),s=f.state();delete s.requirements.returnDateExact;const text=tickets.gapPrompt(s);assert.match(text,/最迟应于2026-12-27结束/);assert.match(text,/实际出发日：须按完整班次核对/);assert.doesNotMatch(text,/实际出发日：2026-12-27/);
 s.requirements.departureAt='2026年12月26日15:00离开西安';assert.match(tickets.gapPrompt(s),/实际出发日：2026-12-26/);
});
