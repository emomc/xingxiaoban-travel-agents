'use strict';
// Controller adversarial review. All identities, sources and model responses
// are synthetic; no server, browser, model or supplier is contacted.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs'),{seedJourney,legOption}=require('./journey-resource-fixture.cjs'),{resourcePlan}=require('./resource-queries.cjs'),routes=require('./journey-itinerary.cjs');
function fixture(t,{venuesComplete=true,atBudget=false}={}){
 const store=new Store(':memory:','synthetic-adversarial-review-key-0000000000'),identity={tenantId:'353067',actorId:'journey-adversarial',conversationId:'synthetic-only'},o=seedJourney(store,identity,{draft:true,venuesComplete});t.after(()=>store.db.close());
 if(atBudget){const row=store.load(o.scope),s=row.state;for(const l of s.journeyLegPlan.legs){const e=s.journeyExecution.legs[l.id];e.artifact={taskId:'synthetic-complete-'+l.id,signature:l.signature,complete:true,stale:false,result:{role:'04',status:'draft',data:{options:[]}},resourceReceipts:[]};e.deferred=true;}for(const stop of routes.buildJourneyCalendar(s).stops)routes.acceptJourneyBatch(s,stop.stopId,'synthetic-route-'+stop.stopId,stop.expectedDays.map(d=>({day:d.day,date:d.date,stopId:stop.stopId,city:stop.city,events:[],note:'合成已确认留白'})));store.save(o.scope,s,row.revision);}
 const state=()=>store.snapshot(o.scope).state,prepare=key=>store.envelope(o.scope,store.prepareJourney(o.scope,key));return {store,identity,...o,state,prepare,input:p=>JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input),source(p,payload){const input=this.input(p),q=resourcePlan(p.roleId,state(),input).queries[0];return store.resourceReceipt(store.resourceContext(p.taskId),q.query,{query:q.query,queryKind:q.kind,resourceTarget:q.resourceTarget,ok:true,sourceType:'provider_response',...payload});},complete(p,data){return store.record(o.scope,p.taskId,{role:p.roleId,status:'draft',questions:[],reply:'synthetic adversarial fixture',data});}};
}
test('03真实原文明确异城，模型省略city/address不能使异城馆升级为本城供应方证据',t=>{
 const f=fixture(t,{venuesComplete:false}),p=f.prepare('foreign-venue'),input=f.input(p);assert.equal(p.roleId,'03');assert.equal(input.journeyTask.target.city,'包头');
 f.source(p,{markdown:'## 合成独立馆\n城市：北京市\n地址：北京市合成路1号\n开放时间：09:00—17:00\n[查看场馆](https://example.invalid/foreign-venue)',links:['https://example.invalid/foreign-venue']});
 f.complete(p,{candidates:[{name:'合成独立馆',studyActivity:'合成观察任务'}]});const rows=f.state().journeyExecution.stops[input.journeyTask.stopId].venue.result.data.candidates;
 assert.ok(rows.every(x=>x.source!=='provider_response'),'supplier original explicitly belongs to Beijing, not the task city Baotou');
});
test('06真实原文明确异城，模型截掉城市前缀的报价片段不能盖为本城金额',t=>{
 const f=fixture(t,{atBudget:true}),p=f.prepare('foreign-budget'),input=f.input(p);assert.equal(p.roleId,'06');assert.equal(input.journeyTask.target.city,'包头');
 const quote='合成酒店每间每晚200元',rid=f.source(p,{summary:'城市：北京市；'+quote,markdown:'## 合成酒店\n城市：北京市\n地址：北京市合成路1号\n'+quote,links:['https://example.invalid/foreign-hotel']});
 f.complete(p,{items:[{name:'合成酒店',category:'住宿',amount:200,basis:'group_total',source:{receiptId:rid,quote}}]});const rows=f.state().journeyExecution.stops[input.journeyTask.stopId].budget.result.data.items;
 assert.ok(rows.every(x=>x.name!=='合成酒店'||x.amount===null),'foreign original city cannot be hidden by a quoted substring');
});
test('04班次原文前置明确其他日期，不能降格日期未知后成为本段候选',t=>{
 const f=fixture(t),p=f.prepare('wrong-date'),j=f.input(p).journeyTask,o=legOption(j);assert.equal(j.leg.dateExact,'2026-11-20');
 f.source(p,{markdown:`[2026-11-21 ${o.train} ${o.from}→${o.to} ${o.depart}—${o.arrive} 单人${o.price}元](${o.link})`,links:[o.link]});f.complete(p,{options:[o]});assert.equal(f.state().journeyExecution.legs[j.legId].options.length,0,'a provider heading explicitly dated November 21 is not a November 20 option');
});
test('模型journeyTask不能覆盖Store派发范围；旧stop签名无须依赖revision也拒收',t=>{
 const f=fixture(t,{venuesComplete:false}),p=f.prepare('task-binding'),j=f.input(p).journeyTask;f.complete(p,{journeyTask:{...j,target:{city:'大连'},stopId:'fake-stop'},candidates:[{name:'合成馆',city:'大连'}]});assert.deepEqual(f.state().journeyExecution.stops[j.stopId].venue.result.data.candidates,[]);assert.equal(f.state().journeyStops[0].city,'包头');
 const g=fixture(t,{venuesComplete:false}),old=g.prepare('stale-stop'),row=g.store.load(g.scope);row.state.requirements.studyDirection='更换研学主题';g.store.save(g.scope,row.state,row.revision);assert.throws(()=>g.complete(old,{candidates:[]}),e=>e.code==='STALE_TASK');assert.throws(()=>g.store.resourceTask(g.store.resourceContext(old.taskId)),e=>e.code==='STALE_TASK');
});
test('05错误日历日或其他站顶层scope拒收，绝不混入当前站日程',t=>{
 const f=fixture(t),s=f.state(),id=s.journeyStops[0].id,window=routes.nextJourneyRouteWindow(s,id),day=window.expectedDays[0];
 for(const changed of [{day:day.day+100,date:day.date},{day:day.day,date:'2099-01-01'},{day:day.day,date:day.date,stopId:s.journeyStops[1].id},{day:day.day,date:day.date,city:'大同'}])assert.throws(()=>routes.validateJourneyBatch(s,id,{days:[{...changed,events:[]}]},window),e=>e.code==='MODEL_SCHEMA_INVALID');
});
