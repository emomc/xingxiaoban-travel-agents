'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./fixture-activity-window.cjs'),daily=require('./daily-planning.cjs');
const {resourcePlan}=require('./resource-queries.cjs');
const {workflowInteractionOptions}=require('./workflow-interaction.cjs');
function fixture(t,days=8){
  const store=new Store(':memory:','count-first-regression-synthetic-secret-0000000'),id={tenantId:'test',actorId:'count-first',conversationId:'isolated'},scope=store.scope(id);let p,n=0;t.after(()=>store.db.close());
  const send=message=>p=store.begin(id,message,'count-first-'+(++n),p?{entryMode:'continue',tripId:p.tripId}:{});
  const record=data=>p=store.record(scope,p.taskId,{role:p.roleId,status:'draft',data});
  send(`2026年12月1日从呼和浩特出发去西安，20名师生，研学${days}天包含往返，方向历史文化，人均预算5000元。`);record({});record({});
  return {store,scope,send,record,state:()=>store.snapshot(scope).state,get p(){return p;},input:()=>JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input)};
}
const venues=(from,n)=>Array.from({length:n},(_,i)=>({name:'合成研学场馆'+(from+i),suggestedMinutes:60}));
test('8天先确认16处总数量才创建03及资源查询；两批补齐，不重复也不提前分配',t=>{
  const f=fixture(t);assert.equal(f.state().awaiting.kind,'daily_routine');
  assert.equal(f.store.db.prepare("SELECT COUNT(*) n FROM tasks WHERE role='03'").get().n,0);
  assert.equal(resourcePlan('03',f.state()).queries.length,0);
  f.send('使用这份作息');f.send('推荐轻松节奏');assert.match(f.p.replyText,/16个不同景点/);assert.equal(f.state().awaiting.kind,'daily_targets_confirm');
  assert.deepEqual(f.state().dailyPlan.catalog,[]);assert.deepEqual(f.state().dailyPlan.days,{});
  f.send('确认数量');assert.equal(f.p.roleId,'03');assert.equal(f.input().scenicDemand.total,16);assert.equal(f.input().scenicDemand.batchTarget,12);
  assert.ok(resourcePlan('03',f.state()).queries.every(x=>x.query.includes('16')));
  f.record({candidates:venues(1,12)});assert.equal(f.p.roleId,'03','不足总需求时先补查，不给12项整套草案');assert.equal(f.input().scenicDemand.missing,4);assert.equal(f.input().scenicDemand.existingNames.length,12);
  f.record({candidates:[...venues(10,3),...venues(13,8)]});assert.equal(f.p.done,true);assert.equal(f.state().dailyPlan.catalog.length,20);
  f.send('后面都帮我选');const s=f.state(),names=Object.values(s.dailyPlan.days).flatMap(x=>Object.values(x).flatMap(v=>v.names));assert.equal(names.length,16);assert.equal(new Set(names).size,16);assert.doesNotMatch(f.p.replyText,/待补充|候选不足/);assert.equal(s.dailyPlan.confirmed,false);
  f.send('确认每日景点');assert.equal(f.p.roleId,'04');assert.equal(f.state().selectedSpots.length,16);
});
test('明确数量直接启动推荐；连续两批没有可安排新增时停查，复核提供可执行的不足选项',t=>{
  const f=fixture(t);f.send('使用这份作息');f.send('每天上午1、下午1、晚上0');assert.equal(f.p.roleId,'03');f.record({candidates:venues(1,12)});assert.equal(f.p.roleId,'03');f.record({candidates:venues(1,12)});assert.equal(f.p.roleId,'03');f.record({candidates:venues(1,12)});assert.equal(f.p.done,true);assert.match(f.p.replyText,/仍差4处/);
  f.send('后面都帮我选');const choices=workflowInteractionOptions({done:true,status:'needs_input',tripStateJson:JSON.stringify(f.state())}).map(x=>x.text);assert.ok(!choices.includes('确认每日景点'));assert.ok(choices.includes('调整景点数量'));assert.ok(choices.includes('补充景点候选'));assert.ok(choices.includes('允许留白，确认每日景点'));
  f.send('调整景点数量');assert.equal(f.state().awaiting.kind,'daily_targets');f.send('第7天上午0、下午0；第8天上午0、下午0');assert.equal(daily.scenicDemand(f.state()).total,12);f.send('后面都帮我选');assert.doesNotMatch(f.p.replyText,/候选不足/);
});
test('20处目标在第二批仅16处时继续第三批；第9和10天全部有不同景点',t=>{
  const f=fixture(t,10);f.send('使用这份作息');f.send('每天上午1、下午1、晚上0');f.record({candidates:venues(1,12)});f.record({candidates:venues(13,4)});assert.equal(f.p.roleId,'03');assert.equal(f.input().scenicDemand.missing,4);assert.equal(f.input().scenicDemand.existingNames.length,16);
  f.record({candidates:venues(17,8)});assert.equal(f.p.done,true);f.send('后面都帮我选');const s=f.state(),visits=Object.values(s.dailyPlan.days).flatMap(slots=>Object.values(slots).flatMap(slot=>slot.names));assert.equal(visits.length,20);assert.equal(new Set(visits).size,20);for(const day of [9,10])for(const period of ['AM','PM'])assert.equal(s.dailyPlan.days[day][period].names.length,1);assert.doesNotMatch(f.p.replyText,/待补充|候选不足|尚缺/);assert.equal(s.dailyPlan.confirmed,false);
});
test('16处确实补不齐时显示缺4处；用户继续补查后自动返回20处完整待确认组合',t=>{
  const f=fixture(t,10);f.send('使用这份作息');f.send('每天上午1、下午1、晚上0');f.record({candidates:venues(1,12)});f.record({candidates:venues(13,4)});f.record({candidates:[]});assert.equal(f.p.roleId,'03');f.record({candidates:[]});assert.equal(f.p.done,true);
  f.send('后面都帮我选');assert.match(f.p.replyText,/尚非完整组合/);assert.match(f.p.replyText,/目标20处，已可安排16处，尚缺4处/);assert.doesNotMatch(f.p.replyText,/以下是建议组合/);assert.equal(f.state().dailyPlan.confirmed,false);
  f.send('补充景点候选');assert.equal(f.p.roleId,'03');const plan=resourcePlan('03',f.state());assert.ok(plan.queries.length,'补充不能因完整旧名单超过200字而根本不查');assert.ok(plan.queries.every(q=>q.query.length<=200));f.record({candidates:venues(17,4)});assert.equal(f.state().awaiting.kind,'daily_review');assert.equal(f.state().awaiting.shortfallCount,0);const names=Object.values(f.state().dailyPlan.days).flatMap(slots=>Object.values(slots).flatMap(s=>s.names));assert.equal(names.length,20);assert.equal(new Set(names).size,20);assert.match(f.p.replyText,/已补齐/);assert.equal(f.state().dailyPlan.confirmed,false);
});
test('目录已有20项但10项放不进上午，仍按时段缺口继续补查',t=>{
  const f=fixture(t,10);f.send('使用这份作息');f.send('每天上午1、下午1、晚上0');f.record({candidates:venues(1,20).map(x=>({...x,suggestedMinutes:300}))});assert.equal(f.p.roleId,'03');assert.equal(f.input().scenicDemand.catalogCount,20);assert.equal(f.input().scenicDemand.catalogMissing,0);assert.equal(f.input().scenicDemand.missing,10);
  f.record({candidates:venues(21,10).map(x=>({...x,suggestedMinutes:120}))});f.send('后面都帮我选');assert.equal(f.state().awaiting.shortfallCount,0);assert.equal(daily.candidateCoverage(f.state()).assigned,20);
});
test('优先给紧张时段分配能放下的景点，不因贪心顺序造出假缺项',()=>{
  const s={requirements:{destination:'测试城',tripDays:1},selectedSpots:[],artifacts:{}};daily.gate(s,{candidates:[{name:'短场馆',suggestedMinutes:60},{name:'长场馆',suggestedMinutes:200}]});daily.handle(s,'午休14:00-17:00');daily.handle(s,'使用这份作息');daily.handle(s,'上午1、下午1、晚上0');s.dailyPlan.quantityFirst=true;const out=daily.handle(s,'后面都帮我选');assert.deepEqual(s.dailyPlan.days[1].AM.names,['长场馆']);assert.deepEqual(s.dailyPlan.days[1].PM.names,['短场馆']);assert.equal(s.awaiting.shortfallCount,0);assert.doesNotMatch(out.reply,/尚缺|待补充/);
});
test('每批仍有新增时延长补查额度；12加4加1加1加1加1能补齐20处',t=>{
  const f=fixture(t,10);f.send('使用这份作息');f.send('每天上午1、下午1、晚上0');f.record({candidates:venues(1,12)});f.record({candidates:venues(13,4)});
  for(let n=17;n<=20;n++){assert.equal(f.p.roleId,'03');f.record({candidates:venues(n,1)});}
  assert.equal(f.p.done,true);assert.equal(f.state().dailyPlan.searchProgress.taskIds.length,6);f.send('后面都帮我选');assert.equal(f.state().awaiting.shortfallCount,0);assert.equal(daily.candidateCoverage(f.state()).assigned,20);
});
test('补查中间只有一批无新增不能提前停止；下一批仍能补齐20处',t=>{
  const f=fixture(t,10);f.send('使用这份作息');f.send('每天上午1、下午1、晚上0');for(const [start,count]of [[1,12],[13,4],[17,1],[18,1],[1,0],[19,2]]){assert.equal(f.p.roleId,'03');f.record({candidates:venues(start,count)});}assert.equal(f.p.done,true);f.send('后面都帮我选');assert.equal(f.state().awaiting.shortfallCount,0);assert.equal(daily.candidateCoverage(f.state()).assigned,20);
});
test('持续少量新增也保留8批防循环上限，不无期限调用',t=>{
  const f=fixture(t,10);f.send('使用这份作息');f.send('每天上午1、下午1、晚上0');for(let i=1;i<=8;i++){assert.equal(f.p.roleId,'03');f.record({candidates:venues(i,1)});}assert.equal(f.p.done,true);assert.equal(f.state().dailyPlan.searchProgress.taskIds.length,8);assert.match(f.p.replyText,/补查已达上限/);f.send('后面都帮我选');assert.equal(f.state().awaiting.missingVisits,12);assert.match(f.p.replyText,/尚非完整组合/);
});
test('全程0目标不检索景点；半天只统计用户允许的时段',()=>{
  const s={requirements:{destination:'测试城',tripDays:0.5},durationSpec:{value:0.5,partialPortion:'PM',days:[{day:1,portion:'PM'}]},selectedSpots:[]};daily.preflight(s);daily.handle(s,'使用这份作息');daily.handle(s,'下午2');assert.equal(daily.scenicDemand(s).total,2);
  const z={requirements:{destination:'测试城',tripDays:8},confirmedDestination:true,selectedSpots:[]};daily.preflight(z);daily.handle(z,'使用这份作息');daily.handle(z,'每天上午0、下午0、晚上0');assert.equal(daily.scenicDemand(z).total,0);assert.equal(z.awaiting.kind,'daily_review');assert.equal(resourcePlan('03',z).queries.length,0);
});
