'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs'),daily=require('./daily-planning.cjs'),travel=require('./transport-activity.cjs'),{resourcePlan}=require('./resource-queries.cjs');
const raw='2026年12月10日从呼和浩特去长沙，20名师生，研学10天包含往返，方向学生动手实践，人均预算3000元。';
function fixture(t){const store=new Store(':memory:','actual-travel-test-synthetic-secret-000000000'),id={tenantId:'test',actorId:'actual-transport',conversationId:'test'},scope=store.scope(id);let p,n=0;t.after(()=>store.db.close());return {store,scope,state:()=>store.snapshot(scope).state,get p(){return p;},send(message){return p=store.begin(id,message,'travel-'+(++n),p?{entryMode:'continue',tripId:p.tripId}:{});},record(data){return p=store.record(scope,p.taskId,{role:p.roleId,status:'draft',data});},input:()=>JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input)};}
function sourced(f,{late=false,dateless=false}={}){
 const links=['https://example.invalid/actual-out','https://example.invalid/actual-back'],out={train:'K101',from:'呼和浩特',to:'长沙',depart:'08:00',arrive:'11:00',price:100,link:links[0]},back={train:'K102',from:'长沙',to:'呼和浩特',depart:'14:00',arrive:'18:00',price:100,link:links[1]};
 const text=dateless?`K101 呼和浩特→长沙 08:00—11:00 单人100元`: `K101 呼和浩特→长沙 2026-12-10 08:00出发 2026-12-12 11:00到达 单人100元`;
 f.store.resourceReceipt(f.store.resourceContext(f.p.taskId),'合成跨夜班次来源，不是真实票务',{ok:true,queryKind:'rail',links,markdown:`[${text}](${links[0]})\n[K102 长沙→呼和浩特 2026-12-18 14:00出发 ${late?'2026-12-20':'2026-12-19'} 18:00到达 单人100元](${links[1]})`});
 return {options:[{name:'合成跨夜往返',outbound:out,return:back}]};
}
test('先04确认跨夜交通，扣除首两日在途和末日在途，10天不会按20处推荐',t=>{
 const f=fixture(t);f.send(raw);f.record({});f.record({});assert.equal(f.p.roleId,'04');assert.equal(f.input().transportStage,'before_scenic_counts');assert.equal(f.input().transportRequest.latestHomeArrivalDate,'2026-12-19');
 const queries=resourcePlan('04',f.state(),f.input()).queries;assert.ok(queries.length);assert.ok(queries.every(q=>q.query.length<=200));assert.match(queries.map(q=>q.query).join(''),/2026-12-19.*回到呼和浩特/);
 f.record(sourced(f));assert.equal(f.state().awaiting.kind,'transport');f.send('方案1');assert.equal(f.state().awaiting.kind,'daily_routine');
 f.send('使用这份作息');f.send('推荐轻松节奏');assert.match(f.p.replyText,/10个不同景点/);assert.doesNotMatch(f.p.replyText,/20个不同景点/);f.send('确认数量');assert.equal(f.p.roleId,'03');
 assert.equal(f.input().scenicDemand.total,10);assert.equal(f.state().confirmedTransport.ref,f.state().transportOptions[0].ref);
 for(const day of [1,2,3,9,10])assert.deepEqual(daily.targetsFor(f.state(),day),{AM:0,PM:0,EVENING:0});assert.equal(daily.targetsFor(f.state(),3).AM,0);assert.equal(daily.targetsFor(f.state(),9).PM,0);
 f.record({candidates:Array.from({length:16},(_,i)=>({name:'合成长沙实践点'+i,suggestedMinutes:120}))});f.send('后面都帮我选');const s=f.state(),visits=Object.entries(s.dailyPlan.days).flatMap(([day,slots])=>Object.entries(slots).flatMap(([period,slot])=>slot.names.map(name=>({day:Number(day),period,name}))));assert.equal(visits.length,10);assert.ok(visits.every(x=>![1,2,3,9,10].includes(x.day)));assert.equal(new Set(visits.map(x=>x.name)).size,10);
 f.send('确认每日景点');assert.equal(f.p.roleId,'05','保留早先已确认的交通，不要求再选一次');assert.ok(f.state().confirmedTransport);
});
test('缺实际到达日期不借查询日补值，模型伪造sourceDates也不能确认数量',t=>{
 const f=fixture(t);f.send(raw);f.record({});f.record({});f.record(sourced(f,{dateless:true}));f.send('方案1');assert.equal(f.state().awaiting.kind,'transport');assert.ok(!f.state().confirmedTransport);assert.equal(travel.availability(f.state()).status,'needs_transport');
 const row=f.store.load(f.scope);row.state.transportOptions[0].outbound.sourceDates.arrivalDateExact='2026-12-10';f.store.save(f.scope,row.state,row.revision);assert.equal(travel.availability(f.state()).status,'needs_transport');assert.equal(f.store.db.prepare("SELECT count(*) n FROM tasks WHERE role='03'").get().n,0);
 f.send('2026年12月12日11:00抵达长沙，2026年12月18日14:00离开长沙');assert.equal(f.p.roleId,'01');f.record({});assert.equal(f.state().awaiting.kind,'daily_routine');assert.equal(travel.availability(f.state()).status,'resolved');assert.equal(require('./ticket-plan.cjs').review(f.state()).ready,false,'可计算活动窗口仍不代表票务方案完成');
});
test('实际回到出发地跨出第10天，拒绝这套方案；用户完整抵离时间可独立计算',t=>{
 const f=fixture(t);f.send(raw);f.record({});f.record({});f.record(sourced(f,{late:true}));assert.equal(f.state().transportOptions.length,0);assert.equal(f.state().awaiting.kind,'transport');
 const s={requirements:{departCity:'呼和浩特',destination:'长沙',tripDays:10,travelTimeIncluded:true,travelDateExact:'2026-12-10',arrivalAt:'2026年12月12日11:00抵达长沙',departureAt:'2026年12月18日14:00离开长沙'},selectedSpots:[],artifacts:{}};assert.equal(travel.availability(s).status,'resolved');daily.preflight(s);daily.handle(s,'使用这份作息');daily.handle(s,'推荐轻松节奏');assert.match(daily.handle(s,'确认数量').reply,/10个不同景点/);
 s.requirements.arrivalAt='2026年12月12日11:00前抵达长沙';assert.notEqual(travel.availability(s).status,'resolved','截止要求不是实际到达时刻');
});
test('两天含往返默认两天整日预留；明确选择实际时段后才能安排首末日',()=>{
 const s={requirements:{departCity:'呼和浩特',destination:'包头',tripDays:2,travelTimeIncluded:true,travelDateExact:'2026-12-10',arrivalAt:'2026年12月10日08:00抵达包头',departureAt:'2026年12月11日20:00离开包头'},selectedSpots:[],artifacts:{}};assert.equal(daily.preflight(s).awaiting.kind,'daily_travel_days');assert.deepEqual(daily.targetsFor(s,1),{AM:0,PM:0,EVENING:0});daily.handle(s,'按实际交通时段安排');daily.handle(s,'使用这份作息');daily.handle(s,'推荐轻松节奏');assert.match(daily.handle(s,'确认数量').reply,/4个不同景点/);assert.equal(daily.targetsFor(s,1).AM,1);assert.equal(daily.targetsFor(s,2).PM,1);
});
test('自然语言给定跨夜返程的离开日期早于末日，不误报总天数冲突',t=>{
 const f=fixture(t);f.send(raw+'已确定2026年12月12日11:00抵达长沙，2026年12月18日14:00离开长沙返程。');f.record({});f.record({});assert.equal(f.state().awaiting.kind,'daily_routine');assert.equal(f.state().requirements.tripDays,10);f.send('使用这份作息');f.send('推荐轻松节奏');assert.match(f.p.replyText,/10个不同景点/);
});
