'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
function fixture(t){const store=new Store(':memory:','session-integration-synthetic-0000000000000000');t.after(()=>store.db.close());const identity={tenantId:'353067',actorId:'session-protocol-only',conversationId:'synthetic-no-network'},scope=store.scope(identity);return {store,identity,scope,state:()=>store.snapshot(scope).state};}
test('Store isolates activity date and booking claim from departure and total, including malicious model patch',t=>{
 const f=fixture(t),p=f.store.begin(f.identity,'2026年11月20日从呼和浩特去包头，研学3天包含往返，20名师生，方向实践，人均不超过500元，先出草案。2026年11月21日14:00-15:30在合成馆参加讲座，必须参加，已预约17人，人数改21。','s1');
 let s=f.state();assert.equal(s.requirements.travelDateExact,'2026-11-20');assert.equal(s.requirements.groupSize,21);assert.equal(s.fixedSessions[0].date,'2026-11-21');assert.equal(s.fixedSessions[0].providerConfirmation,'unknown');assert.ok(s.selectedSpots.includes('合成馆'));
 assert.equal(p.roleId,'01');f.store.record(f.scope,p.taskId,{role:'01',status:'draft',data:{requirementsPatch:{travelDate:'2026年11月21日',travelDateExact:'2026-11-21',groupSize:17},fixedSessions:[{source:'user_constraint',venue:'模型假馆'}]}});
 s=f.state();assert.equal(s.requirements.travelDateExact,'2026-11-20');assert.equal(s.requirements.groupSize,21);assert.equal(s.fixedSessions.length,1);assert.equal(s.fixedSessions[0].venue,'合成馆');
});
test('Store persists incomplete session then fills activity date and clocks without rewriting known departure',t=>{
 const f=fixture(t);let p=f.store.begin(f.identity,'2026年11月20日从呼和浩特去包头，研学3天包含往返，20名师生，方向实践，先出草案。我们要在合成馆参加木工课程。','s1');
 assert.equal(p.done,true);assert.equal(f.state().pendingFixedSessions.length,1);const tripId=p.tripId;
 p=f.store.begin(f.identity,'2026年11月21日14:00-15:30，必须参加，人数改21','s2',{entryMode:'continue',tripId});
 const s=f.state();assert.equal(s.pendingFixedSessions.length,0);assert.equal(s.fixedSessions[0].date,'2026-11-21');assert.equal(s.requirements.travelDateExact,'2026-11-20');assert.equal(s.requirements.groupSize,21);assert.equal(p.roleId,'01');
});
test('controller restores omitted mandatory session through actual role chain and never claims provider booking',t=>{
 const f=fixture(t);let p=f.store.begin(f.identity,'2026年11月20日从呼和浩特出发去包头，研学2天包含往返，20名师生，人均不超过500元，研学方向注重实践，先出草案。第2天14:00-15:30在合成馆参加讲座，必须参加。','s1');
 const roles=[];for(let n=0;n<15&&!p.done;n++){
  roles.push(p.roleId);let data=p.roleId==='01'?{requirementsPatch:{studyDirection:'注重实践'}}:{};if(p.roleId==='03')data={candidates:[]};if(p.roleId==='04')data={options:[]};
  if(p.roleId==='05'){const input=JSON.parse(f.store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input);assert.equal(input.fixedSessions[0].venue,'合成馆');data={days:input.routeRequest.expectedDays.map(d=>({day:d.day,events:[],note:'资料不足待安排'}))};}
  p=f.store.record(f.scope,p.taskId,{role:p.roleId,status:'draft',data});
 }
 assert.ok(roles.includes('08'));const s=f.state(),events=s.artifacts['05'].result.data.days[1].events,session=events.find(e=>e.sessionId===s.fixedSessions[0].id);
 assert.ok(session);assert.equal(session.start,'14:00');assert.equal(session.end,'15:30');assert.equal(session.providerConfirmation,'unknown');assert.match(p.replyText,/固定场次/);assert.match(p.replyText,/供应方.*确认未知/);
});
test('fixed session outside half-day blocks route before requesting the model and does not widen duration',t=>{
 const f=fixture(t);let p=f.store.begin(f.identity,'2026年11月20日从呼和浩特出发去包头，研学半天，上午，包含往返，20名师生，研学方向注重实践，先出草案。第1天14:00-15:30在合成馆参加讲座，必须参加。','s1');
 for(let n=0;n<8&&!p.done;n++)p=f.store.record(f.scope,p.taskId,{role:p.roleId,status:'draft',data:p.roleId==='01'?{requirementsPatch:{studyDirection:'注重实践'}}:p.roleId==='03'?{candidates:[]}:p.roleId==='04'?{options:[]}: {}});
 assert.equal(p.status,'blocked');assert.match(p.replyText,/研学时段/);assert.equal(f.state().requirements.tripDays,0.5);assert.equal(f.store.db.prepare("SELECT COUNT(*) n FROM tasks WHERE role='05'").get().n,0);
});
test('viewing a trip after changed constraints never displays a stale cancelled activity or stale quote as current',t=>{
 const f=fixture(t);f.store.open(f.identity);const row=f.store.load(f.scope);row.state.requirements={tripDays:1};row.state.artifacts={'05':{stale:true,result:{data:{days:[{day:1,events:[{name:'已取消的旧讲座',start:'14:00',end:'15:00'}]}]}}},'06':{stale:true,result:{data:{items:[{category:'旧报价',amount:123}],summary:{knownReferenceTotal:123}}}}};f.store.save(f.scope,row.state,row.revision);
 const reply=f.store.renderFinal(f.state());assert.doesNotMatch(reply,/已取消的旧讲座|旧报价|123元/);assert.match(reply,/尚未生成逐日行程/);
});
