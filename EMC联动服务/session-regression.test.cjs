'use strict';
// Real Store + SQLite, synthetic users and model packets only. No network.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
const daily=require('./daily-planning.cjs');
const BASE='2026年11月20日从呼和浩特出发去包头，研学3天包含往返，20名师生，人均不超过500元，研学方向注重实践，先出草案。';
function fixture(t){
 const store=new Store(':memory:','session-regression-synthetic-000000000000000000');t.after(()=>store.db.close());
 const identity={tenantId:'353067',actorId:'session-regression-synthetic',conversationId:'synthetic-no-network'},scope=store.scope(identity);let seq=0;
 return {store,identity,scope,state:()=>store.snapshot(scope).state,begin(message,tripId){return store.begin(identity,message,'session-r-'+(++seq),tripId?{entryMode:'continue',tripId}:{});},input(packet){return JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(packet.taskId).input);},mutate(fn){const row=store.load(scope);fn(row.state);store.save(scope,row.state,row.revision);}};
}
function reply(f,packet,data){
 const input=f.input(packet),defaults=packet.roleId==='01'?{requirementsPatch:{studyDirection:'注重实践'}}:packet.roleId==='03'?{candidates:[]}:packet.roleId==='04'?{options:[]}:packet.roleId==='05'?{days:input.routeRequest.expectedDays.map(d=>({day:d.day,events:[],note:'合成资料不足，按要求留白待安排'}))}:{};
 return f.store.record(f.scope,packet.taskId,{role:packet.roleId,status:'draft',data:data??defaults});
}
function drive(f,packet,{until=null}={}){
 const roles=[];for(let n=0;n<30&&!packet.done&&packet.roleId!==until;n++){roles.push(packet.roleId);packet=reply(f,packet);}assert.ok(packet.done||packet.roleId===until,'synthetic chain should reach requested stop');return {packet,roles};
}
function sessionEvents(f){return (f.state().artifacts['05']?.result?.data?.days||[]).flatMap(d=>(d.events||[]).filter(e=>e.sessionId).map(e=>({day:d.day,...e})));}
test('Store更正既有场次直接保留ID和其他场次，旧05至08失效后按新时间恢复',t=>{
 const f=fixture(t);let p=drive(f,f.begin(BASE+'第2天14:00-15:30在合成馆参加讲座，必须参加；第1天09:00-10:00在另一馆参加实践课程，必须参加。')).packet;assert.equal(p.status,'draft');const before=f.state(),changed=before.fixedSessions.find(s=>s.venue==='合成馆'),other=JSON.stringify(before.fixedSessions.find(s=>s.venue==='另一馆'));
 p=f.begin('把合成馆讲座改到第3天16:00-17:00，其他条件不变',p.tripId);let s=f.state(),updated=s.fixedSessions.find(x=>x.id===changed.id);assert.equal(updated.day,3);assert.equal(updated.start,'16:00');assert.equal(updated.end,'17:00');assert.equal(JSON.stringify(s.fixedSessions.find(x=>x.venue==='另一馆')),other);for(const role of ['05','06','07','08'])assert.equal(s.artifacts[role].stale,true,role);assert.equal(s.requirements.travelDateExact,'2026-11-20');assert.equal(s.requirements.groupSize,20);
 const result=drive(f,p);assert.ok(result.roles.includes('05'));assert.ok(result.roles.includes('08'));const events=sessionEvents(f).filter(e=>e.sessionId===changed.id);assert.equal(events.length,1);assert.equal(events[0].day,3);assert.equal(events[0].start,'16:00');assert.equal(events[0].providerConfirmation,'unknown');
});
test('Store取消只删除明确课程，不删其他场次或整座已选场馆，重新生成不复活被取消课程',t=>{
 const f=fixture(t);let p=drive(f,f.begin(BASE+'第2天14:00-15:30在合成馆参加讲座，必须参加；第1天09:00-10:00在另一馆参加实践课程，必须参加。')).packet;const before=f.state(),cancelId=before.fixedSessions.find(s=>s.venue==='合成馆').id,other=JSON.stringify(before.fixedSessions.find(s=>s.venue==='另一馆'));
 p=f.begin('取消合成馆讲座，其他条件不变',p.tripId);const s=f.state();assert.equal(s.fixedSessions.length,1);assert.equal(JSON.stringify(s.fixedSessions[0]),other);assert.ok(s.selectedSpots.includes('合成馆'),'cancel course does not cancel venue intention');assert.ok(s.selectedSpots.includes('另一馆'));assert.equal(s.pendingFixedSessions.length,0);p=drive(f,p).packet;assert.equal(p.status,'draft');assert.ok(sessionEvents(f).every(e=>e.sessionId!==cancelId));assert.equal(sessionEvents(f).length,1);
});
test('Store同馆同日两个用户固定场次各排一次，不提前在其他日期凑重复参观',t=>{
 const f=fixture(t),p=drive(f,f.begin(BASE+'第2天09:00-10:00在合成馆参加实验课程，必须参加；第2天14:00-15:30在合成馆参加木工课程，必须参加。')).packet;assert.equal(p.status,'draft');const s=f.state(),events=sessionEvents(f);assert.equal(s.fixedSessions.length,2);assert.equal(events.length,2);assert.deepEqual(events.map(e=>e.start).sort(),['09:00','14:00']);assert.ok(events.every(e=>e.day===2&&e.venue==='合成馆'));assert.equal(new Set(events.map(e=>e.sessionId)).size,2);const all=s.artifacts['05'].result.data.days;assert.ok(all.filter(d=>d.day!==2).every(d=>d.events.every(e=>!e.name.includes('合成馆'))));
});
test('Store更正课程年月日不会改出发年月日，即使01回包把课程日期当成新出发日期',t=>{
 const f=fixture(t);let p=drive(f,f.begin(BASE+'2026年11月21日14:00-15:30在合成馆参加讲座，必须参加。')).packet;p=f.begin('把合成馆讲座改到2026年11月22日09:00-10:00，其他条件不变',p.tripId);assert.equal(f.state().fixedSessions[0].date,'2026-11-22');assert.equal(f.state().requirements.travelDateExact,'2026-11-20');assert.equal(p.roleId,'01');assert.ok(!f.input(p).controlMessage.includes('2026年11月22日'));p=reply(f,p,{requirementsPatch:{travelDate:'2026年11月22日',travelDateExact:'2026-11-22'}});assert.equal(f.state().requirements.travelDateExact,'2026-11-20');p=drive(f,p).packet;assert.equal(p.status,'draft');const events=sessionEvents(f);assert.equal(events.length,1);assert.equal(events[0].day,3);assert.equal(events[0].start,'09:00');
});
test('Store确认餐休冲突在05前暂停，用户更正课程后能恢复且不擅自改午餐',t=>{
 const f=fixture(t);let p=f.begin(BASE+'第2天12:15-12:45在合成馆参加讲座，必须参加。');f.mutate(s=>{daily.ensure(s).routine={value:{...daily.DEFAULT_ROUTINE},confirmed:true,dayOverrides:{},source:'user_input'};});p=drive(f,p).packet;assert.equal(p.status,'blocked');assert.equal(f.state().awaiting.kind,'fixed_session_conflict');assert.match(p.replyText,/已确认.*用餐|已确认.*睡眠/);assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE role='05'").get().n,0);assert.equal(f.state().fixedSessions[0].start,'12:15');assert.equal(f.state().dailyPlan.routine.value.lunch,'12:00-13:00');
 p=f.begin('把合成馆讲座改到14:00-15:30，其他条件不变',p.tripId);assert.equal(f.state().fixedSessions[0].start,'14:00');const completed=drive(f,p);assert.ok(completed.roles.includes('05'));assert.ok(completed.roles.includes('08'));assert.equal(completed.packet.status,'draft');assert.equal(f.state().dailyPlan.routine.value.lunch,'12:00-13:00');assert.equal(sessionEvents(f)[0].start,'14:00');assert.equal(f.state().pendingFixedSessions.length,0);
});
test('Store场次变更拒绝旧待执行05回包及旧消息重放，不能把锁定场次改回旧钟点',t=>{
 const f=fixture(t);let p=drive(f,f.begin(BASE+'第2天14:00-15:30在合成馆参加讲座，必须参加。'),{until:'05'}).packet;assert.equal(p.roleId,'05');const old=p,oldInput=f.input(old),newPacket=f.begin('把合成馆讲座改到16:00-17:00，其他条件不变',p.tripId),before=JSON.stringify(f.state());
 assert.throws(()=>f.store.record(f.scope,old.taskId,{role:'05',status:'draft',data:{days:oldInput.routeRequest.expectedDays.map(d=>({day:d.day,events:[],note:'旧任务合成回包'}))}}),e=>e.code==='STALE_TASK');assert.equal(JSON.stringify(f.state()),before);assert.throws(()=>f.store.retryTask(f.scope,old.taskId),e=>e.code==='STALE_TASK');assert.throws(()=>f.store.begin(f.identity,oldInput.userMessage,'session-r-1',{entryMode:'continue',tripId:old.tripId}),e=>e.code==='STALE_TASK');const done=drive(f,newPacket).packet;assert.equal(done.status,'draft');assert.equal(f.state().fixedSessions[0].start,'16:00');assert.equal(sessionEvents(f)[0].start,'16:00');assert.throws(()=>f.store.record(f.scope,old.taskId,{role:'05',status:'draft',data:{days:[]}}),e=>e.code==='STALE_TASK');
});
