'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Store}=require('./fixture-activity-window.cjs');
const {parseDuration}=require('./duration-spec.cjs');
const identity={tenantId:'353067',actorId:'duration-store-test',conversationId:'synthetic-duration-only'};
const base='20名师生2026年11月30日从呼和浩特出发去包头，人均不超过500元，注重实践，包含往返，已选包头博物馆。';
function chat(){
  const store=new Store(':memory:','duration-store-test-key-0000000000000000000'),scope=store.scope(identity);let packet=null,n=0;
  return {store,scope,get packet(){return packet;},state:()=>store.snapshot(scope).state,
    send(message){packet=store.begin(identity,message,'duration-message-'+(++n),packet?{entryMode:'continue',tripId:packet.tripId}:{entryMode:'start'});return packet;},
    record(data={},status='draft',questions=[]){packet=store.record(scope,packet.taskId,{role:packet.roleId,status,questions,data});return packet;},
    input:()=>JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(packet.taskId).input),
    count:()=>store.db.prepare('SELECT count(*) AS n FROM tasks').get().n,
    close:()=>store.db.close()};
}
function finish(c){let limit=16;while(!c.packet.done&&limit--){if(c.packet.roleId==='05'){const request=c.input().routeRequest;c.record({days:request.expectedDays.map(x=>({day:x.day,date:x.date,events:[],note:'合成测试：已选活动时段待核实'}))});}else c.record({});}assert.ok(c.packet.done,'synthetic protocol should finish without network');}
test('Store keeps half-day 0.5, asks its period before dispatch, and resolves contextual PM without losing people',()=>{
  const c=chat();let p=c.send(base+'研学半天。请直接生成讨论草案。');assert.equal(p.done,true);assert.equal(c.count(),0);assert.match(p.replyText,/上午还是下午/);assert.equal(c.state().requirements.tripDays,0.5);assert.equal(c.state().requirements.groupSize,20);assert.equal(c.state().durationSpec.partialPortion,'unknown');
  p=c.send('下午');assert.equal(p.roleId,'01');assert.equal(c.state().durationSpec.partialPortion,'PM');assert.equal(c.state().requirements.tripDays,0.5);assert.equal(c.state().requirements.groupSize,20);assert.equal(c.state().pendingClarifications.partialPortion,undefined);
  assert.equal(c.input().durationSpec.value,0.5);assert.equal(c.input().durationText,'半天（下午）');assert.equal(c.input().dateCalendarTotalDays,1);assert.equal(c.input().actualDurationDays,0.5);
  c.record({requirementsPatch:{tripDays:1,groupSize:1}});assert.equal(c.state().requirements.tripDays,0.5);assert.equal(c.state().requirements.groupSize,20);c.close();
});
test('real eight-role packets propagate 1.5 actual days separately from two cross-month calendar dates',()=>{
  const c=chat();c.send(base+'研学一天半，第2天下午安排半天。请直接生成讨论草案。');const roles=[];
  while(!c.packet.done){
    roles.push(c.packet.roleId);const input=c.input();assert.equal(input.requirements.tripDays,1.5);assert.equal(input.durationSpec.value,1.5);assert.equal(input.dateCalendarTotalDays,2);assert.equal(input.actualDurationDays,1.5);
    if(c.packet.roleId==='05'){assert.deepEqual(input.routeRequest.expectedDays.map(x=>x.date),['2026-11-30','2026-12-01']);assert.deepEqual(input.routeRequest.expectedDays.map(x=>x.periods),[['AM','PM','EVENING'],['PM']]);c.record({days:input.routeRequest.expectedDays.map(x=>({day:x.day,events:[],note:'合成日期留白待安排'}))});}
    else c.record({});
  }
  assert.deepEqual(roles,['01','02','03','04','05','06','07','08']);assert.equal(c.state().requirements.tripDays,1.5);assert.equal(c.state().artifacts['05'].result.data.coverage.actualDurationDays,1.5);assert.match(c.packet.replyText,/1\.5天/);assert.doesNotMatch(c.packet.replyText,/计划2天|全程每日餐休建议/);
  const before=c.count(),tripId=c.packet.tripId;const view=c.send('查看第2天行程');assert.equal(view.status,'snapshot');assert.equal(c.count(),before);assert.equal(c.packet.tripId,tripId);assert.match(view.replyText,/第2天/);assert.doesNotMatch(view.replyText,/请指定本行程内/);c.close();
});
test('one-and-half-day pending allocation accepts day plus period but a normal day-two spot edit does not change duration',()=>{
  const c=chat();let p=c.send(base+'研学一天半。请直接生成讨论草案。');assert.equal(p.done,true);assert.equal(c.count(),0);assert.equal(c.state().pendingClarifications.durationDays.field,'durationDays');
  c.send('第2天下午');assert.equal(c.state().durationSpec.partialDayIndex,2);assert.equal(c.state().durationSpec.partialPortion,'PM');assert.equal(c.state().requirements.tripDays,1.5);assert.equal(c.packet.roleId,'01');
  c.record();const spec=JSON.stringify(c.state().durationSpec);c.send('第2天下午去博物馆');assert.equal(c.state().requirements.tripDays,1.5);assert.equal(JSON.stringify(c.state().durationSpec),spec);c.close();
});
test('split period then day short answers retain the first explicit answer and resolve only the pending partial-day allocation',()=>{
 const c=chat();c.send(base+'研学一天半。请直接生成讨论草案。');c.send('上午');assert.equal(c.state().durationSpec.value,1.5);assert.equal(c.state().durationSpec.partialPortion,'AM');assert.equal(c.state().durationSpec.partialDayIndex,null);assert.ok(c.packet.done);
 c.send('第2天');assert.equal(c.state().durationSpec.partialDayIndex,2);assert.equal(c.state().durationSpec.partialPortion,'AM');assert.equal(c.state().pendingClarifications.durationDays,undefined);assert.equal(c.packet.roleId,'01');assert.equal(c.state().requirements.groupSize,20);c.close();
});
test('bare morning or afternoon outside a duration question never creates or changes total duration',()=>{
  const fresh=chat();fresh.send('下午');assert.equal(fresh.state().requirements.tripDays,undefined);assert.equal(fresh.state().durationSpec,null);fresh.record({requirementsPatch:{tripDays:0.5}});assert.equal(fresh.state().requirements.tripDays,undefined);fresh.close();
  const c=chat();c.send(base+'研学半天，安排在下午。请直接生成讨论草案。');c.record();c.record();c.record();assert.equal(c.packet.roleId,'04');
  c.record({inputRequests:[{field:'groupSize',question:'请明确实际人数。',kind:'open'}]},'needs_input');assert.equal(c.state().awaiting.role,'04');const spec=JSON.stringify(c.state().durationSpec);
  c.send('上午');assert.equal(JSON.stringify(c.state().durationSpec),spec);assert.equal(c.state().requirements.tripDays,0.5);c.record({requirementsPatch:{tripDays:1}});assert.equal(c.state().requirements.tripDays,0.5);assert.equal(c.state().durationSpec.partialPortion,'PM');c.close();
});
test('same numeric half-day AM to PM update invalidates schedule and transport, keeps city/venue work, and rejects old task',()=>{
  const c=chat();c.send(base+'研学半天，安排在上午。请直接生成讨论草案。');finish(c);const before=c.state(),revision=before.conditionRevision,venueTask=before.artifacts['03'].taskId,oldRoute=before.artifacts['05'].taskId;
  c.send('这个半天改到下午');const s=c.state();assert.equal(s.requirements.tripDays,0.5);assert.equal(s.durationSpec.partialPortion,'PM');assert.ok(s.conditionRevision>revision);assert.equal(s.artifacts['03'].taskId,venueTask);assert.equal(s.artifacts['03'].stale,false);assert.equal(s.artifacts['02'].stale,false);for(const role of ['04','05','06','07','08'])assert.equal(s.artifacts[role].stale,true,role);assert.equal(s.routeProgress,null);assert.equal(c.input().durationSpec.partialPortion,'PM');
  assert.throws(()=>c.store.record(c.scope,oldRoute,{role:'05',status:'draft',data:{days:[{day:1,events:[],note:'旧轮测试'}]}}),e=>e.code==='STALE_TASK');c.close();
});
test('guided Store half-day asks only allowed count and a same-value period change retains old choices as conflicts',()=>{
  const c=chat();c.send(base+'研学半天，安排在下午。');c.record();c.record();assert.equal(c.state().awaiting.kind,'daily_routine');
  c.send('使用这份作息');assert.match(c.packet.replyText,/下午想去几个/);assert.doesNotMatch(c.packet.replyText,/上午|晚间/);c.send('下午1');c.record({candidates:[{name:'包头博物馆',suggestedMinutes:60}]});c.send('1');c.send('确认每日景点');assert.equal(c.packet.roleId,'04');assert.equal(c.state().dailyPlan.confirmed,true);
  c.send('半天改成上午');const s=c.state();assert.equal(s.requirements.tripDays,0.5);assert.equal(s.durationSpec.partialPortion,'AM');assert.equal(s.dailyPlan.confirmed,false);assert.equal(s.dailyPlan.days[1].PM.status,'duration_conflict');assert.deepEqual(s.dailyPlan.days[1].PM.names,['包头博物馆']);assert.deepEqual(s.selectedSpots,['包头博物馆']);assert.equal(s.artifacts['03'].stale,false);assert.ok(c.packet.done);assert.equal(s.awaiting.kind,'daily_targets');c.close();
});
test('dates, car duration, course duration and lodging nights never become the total study duration',()=>{
  const c=chat();c.send(base+'研学半天，安排在下午。请直接生成讨论草案。');c.record();const original=JSON.stringify(c.state().durationSpec);
  for(const message of ['车程2天，课程半天','第2天下午去博物馆','2026年12月2日返程，住宿一晚','往返车程半天']){
    c.send(message);assert.equal(c.state().requirements.tripDays,0.5,message);assert.equal(JSON.stringify(c.state().durationSpec),original,message);if(!c.packet.done&&c.packet.roleId==='01')c.record({requirementsPatch:{tripDays:2},clarifications:[{field:'tripDays',raw:message,question:'请确认是不是两天',kind:'conflict'}]});assert.equal(c.state().requirements.tripDays,0.5,message);
  }c.close();
});
test('range, invalid negative and unsupported fractions ask without choosing an endpoint or erasing the previous duration',()=>{
  const c=chat();c.send(base+'研学2天。请直接生成讨论草案。');c.record();
  for(const message of ['研学1到2天','研学-1天','改成0.25天']){
    const p=c.send(message);assert.ok(p.done,message);assert.equal(c.state().requirements.tripDays,2,message);assert.ok(c.state().pendingClarifications.durationSpec,message);assert.equal(p.roleId,'');
  }
  c.send('改成半天');assert.equal(c.state().requirements.tripDays,0.5);assert.ok(c.state().pendingClarifications.partialPortion);assert.equal(c.state().pendingClarifications.durationSpec,undefined);assert.equal(c.state().pendingClarifications.tripDays,undefined);c.send('上午');assert.equal(c.state().durationSpec.partialPortion,'AM');c.close();
});
test('a single duration question accepts fractional numeric short answer while participant short answers stay integral',()=>{
  const c=chat();c.send('从呼和浩特出发，2026年11月30日，目的地包头，注重实践，包含往返，20名师生，研学天数未定。');c.record();assert.ok(c.state().awaiting.questionSpecs.some(q=>q.field==='tripDays'));
  c.send('0.5');assert.equal(c.state().requirements.tripDays,0.5);assert.equal(c.state().requirements.groupSize,20);assert.ok(c.state().pendingClarifications.partialPortion);c.send('下午');assert.equal(c.state().durationSpec.partialPortion,'PM');c.close();
});
test('net half-day does not infer actual return date and no-year departure does not get a calendar date',()=>{
  const c=chat();c.send('20名师生11月30日从呼和浩特出发去包头，净研学半天，下午，不含往返，注重实践，已选包头博物馆，请直接生成讨论草案。');c.record();assert.equal(c.state().requirements.travelDateExact,undefined);assert.equal(c.state().requirements.returnDateExact,undefined);assert.equal(c.input().dateCalendar.length,0);assert.equal(c.input().journeyWindow.returnDepartureDate,null);assert.equal(c.state().requirements.tripDays,0.5);c.close();
});
test('new trip clears previous duration specification instead of leaking an old half-day period',()=>{
  const c=chat();c.send(base+'研学半天，下午。请直接生成讨论草案。');c.record();c.send('重新开始一次师生研学');assert.deepEqual(c.state().requirements,{});assert.equal(c.state().durationSpec,null);assert.equal(c.state().pendingClarifications.partialPortion,undefined);c.close();
});
test('v006 composite request keeps explicitly conducted one-day cultural study without asking its known duration again',()=>{
 const c=chat();const message='新行程：20名师生计划2026年11月21日从呼和浩特出发，在呼和浩特开展1天文化研学，包含往返交通，人均不超过500元，当天17点前返校。研学方向为历史与民族文化，已选内蒙古博物院。请直接生成讨论草案，资料不足留白待安排。';c.send(message);assert.equal(c.state().requirements.tripDays,1);assert.equal(c.state().durationSpec.value,1);assert.equal(c.state().requirements.groupSize,20);c.record();assert.doesNotMatch(c.packet.replyText,/计划安排几天|天数的具体整数/);assert.equal(c.state().requirements.tripDays,1);c.close();
});
