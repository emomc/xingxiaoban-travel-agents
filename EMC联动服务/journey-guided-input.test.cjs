'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
// Verbatim original input from 0.9.0_正式逐城逐日引导输入.txt, not a simplified rewrite.
const MESSAGE=`新行程：20名师生计划2026年11月20日从呼和浩特出发，全程3天包含全部往返交通，其中18名学生、2名教师，学生为高中生。研学方向侧重实践，人均不超过2000元。
第1站包头2天，2026年11月20日至2026年11月21日；第2站乌海1天，2026年11月22日。
2026年11月22日从包头去乌海，同一天从乌海返程，最后回鄂尔多斯，2026年11月22日20点前到达鄂尔多斯。
请按步骤让我确认每一站的团队作息、分时段景点数量，再逐日选择场馆。没有来源的交通、开放预约和团体报价保持待核实。
`;
function capture(t,message,suffix){
 const store=new Store(':memory:','journey-basis-synthetic-000000000000000000');t.after(()=>store.db.close());const identity={tenantId:'353067',actorId:'journey-basis-'+suffix,conversationId:'no-network'},packet=store.begin(identity,message,'basis-'+suffix),state=store.snapshot(store.scope(identity)).state;
 return {store,packet,state};
}
test('正式guided完整原文在真实Store保留两站三腿、18加2总20及同一天返程的明确前文日期',t=>{
 const store=new Store(':memory:','journey-guided-input-synthetic-000000000000');t.after(()=>store.db.close());
 const identity={tenantId:'353067',actorId:'guided-natural-input',conversationId:'synthetic-no-network'},packet=store.begin(identity,MESSAGE,'guided-original-input'),state=store.snapshot(store.scope(identity)).state;
 assert.equal(state.requirements.departCity,'呼和浩特');assert.equal(state.requirements.travelDateExact,'2026-11-20');assert.equal(state.requirements.tripDays,3);assert.equal(state.requirements.travelTimeIncluded,true);assert.equal(state.requirements.groupSize,20);assert.equal(state.requirements.studentCount,18);assert.equal(state.requirements.teacherCount,2);assert.equal(state.requirements.studentStage,'高中生');assert.equal(state.requirements.budgetLimit,2000);
 assert.equal(state.requirements.returnDestination,'鄂尔多斯');assert.equal(state.requirements.arrivalAt,undefined);assert.notEqual(state.requirements.destination,'乌海');assert.notEqual(state.requirements.destination,'鄂尔多斯');
 assert.deepEqual(state.journeyStops.map(s=>[s.city,s.stayDays,s.startDateExact,s.endDateExact]),[['包头',2,'2026-11-20','2026-11-21'],['乌海',1,'2026-11-22',null]]);
 assert.deepEqual(state.journeyLegPlan.legs.map(l=>[l.from,l.to,l.dateExact]),[['呼和浩特','包头','2026-11-20'],['包头','乌海','2026-11-22'],['乌海','鄂尔多斯','2026-11-22']]);
 assert.match(state.journeyLegPlan.legs[2].hardConditions.leg_arrivalAt,/2026年11月22日20点前到达鄂尔多斯/);assert.equal(packet.roleId,'01',packet.replyText);
});

test('Store无明确日期或仅周末仍保留已确认含交通口径，只问缺失日期不问重复预留',t=>{
 for(const [i,departure]of ['从呼和浩特出发','周末从呼和浩特出发'].entries()){
  const f=capture(t,`${departure}，全程3天包含全部往返交通，20名师生，研学方向实践，逐站引导我选择。第1站包头2天；第2站乌海1天。最后回北京。`,String(i)),s=f.state;
  assert.equal(s.requirements.travelTimeIncluded,true);assert.equal(s.requirements.tripDays,3);assert.equal(s.requirements.groupSize,20);assert.deepEqual(s.journeyStops.map(s=>s.stayDays),[2,1]);
  const note=s.pendingJourneyStops.find(p=>p.code==='transport_timing_unverified');assert.equal(note?.blocking,false);assert.ok(!note.question);assert.match(note.note,/实际班次/);
  assert.ok(s.awaiting?.questionSpecs.length);assert.ok(s.awaiting.questionSpecs.every(q=>!/是否包含|预留城际|如何预留/.test(q.question)));assert.ok(!s.requirements.travelDateExact);assert.ok(s.journeyLegPlan.legs.every(l=>l.dateExact===null));
 }
});

test('Store无站内活动日期但三腿真实用户日期明确时满分配可进01，任务仍带交通待核实',t=>{
 const f=capture(t,'2026年11月20日从呼和浩特出发，全程3天包含往返交通，20名师生，研学方向实践，逐站引导我选择。第1站包头2天；第2站乌海1天。最后回北京。第2段2026年11月22日出发，第3段2026年11月22日出发。','legs-dated');
 assert.equal(f.packet.roleId,'01',f.packet.replyText);assert.ok(f.state.journeyStops.every(s=>s.startDateExact===null&&s.travelTimeIncluded===null));
 const input=JSON.parse(f.store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(f.packet.taskId).input),note=input.journey.pending.find(p=>p.code==='transport_timing_unverified');assert.equal(note.blocking,false);assert.match(note.note,/可用活动窗口/);assert.equal(input.journey.summary.actualTransportTimesKnown,false);
});

test('Store明确净研学满分配、全程口径未知、半天时段未明和超额分配仍分别追问',t=>{
 const lead='2026年11月20日从呼和浩特出发，20名师生，研学方向实践，逐站引导我选择。',end='最后回北京。第2段2026年11月22日出发，第3段2026年11月22日出发。';
 for(const [i,middle,code]of [[0,'全程3天包含往返。第1站包头2天不含交通；第2站乌海1天。','duration_basis_mismatch'],[1,'全程3天。第1站包头2天；第2站乌海1天。','journey_basis_unknown'],[2,'全程1天包含往返。第1站包头半天；第2站乌海半天。','stay_portion_unknown'],[3,'全程2天包含往返。第1站包头2天；第2站乌海1天。','total_duration_conflict']]){
  const f=capture(t,lead+middle+end,'conflict-'+i);assert.equal(f.packet.status,'needs_input');assert.ok(f.state.pendingJourneyStops.some(p=>p.code===code),JSON.stringify(f.state.pendingJourneyStops));assert.equal(f.store.db.prepare('SELECT count(*) n FROM tasks').get().n,0);assert.equal(f.state.requirements.groupSize,20);
 }
});
