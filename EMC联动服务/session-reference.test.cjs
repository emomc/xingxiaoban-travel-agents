'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {interpretSessionTurn}=require('./session-turns.cjs');
const {Store}=require('./core.cjs');
const session=(extra={})=>({id:'existing-course',source:'user_constraint',venue:'包头博物馆',day:1,start:'14:00',end:'15:30',description:'手工课',required:true,providerConfirmation:'unknown',...extra});
const state=(extra={})=>({selectedSpots:['包头博物馆'],fixedSessions:[session()],...extra});
test('actual visitor keeps the existing course while changing transport without creating another pending course',()=>{
 const s=state(),p=interpretSessionTurn(s,'保持下午半天、21名师生和14:00-15:30的必选手工课程，交通方式改为比较铁路或包车，仍须17点前返校，其他条件不变。');
 assert.equal(p.sessions.length,1);assert.equal(p.pending.length,0);assert.deepEqual(p.questions,[]);assert.equal(p.sessionsChanged,false);assert.equal(p.sessions[0].providerConfirmation,'unknown');assert.ok(p.evidence.some(e=>e.action==='keep'&&e.sessionId==='existing-course'));
 assert.ok(p.consumedSpans.every(span=>!span.raw.includes('铁路')&&!span.raw.includes('21名师生')));
});
test('an explicit new course or a changed clock cannot be silently merged into the old course',()=>{
 for(const message of ['保持预算不变，新增一场14:00-15:30必选手工课程。','保留14:00-16:00的必选手工课程。']){
  const p=interpretSessionTurn(state(),message);assert.equal(p.pending.length,1,message);assert.equal(p.sessions[0].end,'15:30');
 }
});
test('matching clocks at two different venues remain ambiguous rather than choosing the first course',()=>{
 const p=interpretSessionTurn(state({fixedSessions:[session(),session({id:'second',venue:'另一馆',day:2})]}),'保持14:00-15:30的必选手工课程。');
 assert.equal(p.sessions.length,2);assert.equal(p.pending.length,1);assert.ok(p.questions.length);
});
test('explicitly saying no new course repairs only the incomplete duplicate of the referenced course',()=>{
 const duplicate={id:'old-duplicate',operation:'add',source:'user_constraint',fields:{description:'手工课',start:'14:00',end:'15:30'},raw:'14:00-15:30的必选手工课程',missing:['venue','date']};
 const other={...duplicate,id:'real-new-course',fields:{description:'手工课',start:'09:00',end:'10:00'},raw:'新增09:00-10:00手工课程'};
 const s=state({pendingFixedSessions:[duplicate,other]});
 assert.equal(interpretSessionTurn(s,'继续规划').pending.length,2);
 const p=interpretSessionTurn(s,'14:00-15:30手工课只是沿用已记录的那一场，不新增课程。');
 assert.equal(p.pending.length,1);assert.equal(p.pending[0].id,'real-new-course');assert.equal(p.sessions[0].id,'existing-course');
});
test('an explicit required flag on a uniquely referenced course updates only that flag',()=>{
 const p=interpretSessionTurn(state({fixedSessions:[session({required:false})]}),'保留14:00-15:30手工课程，必须参加。');
 assert.equal(p.pending.length,0);assert.equal(p.sessions[0].required,true);assert.equal(p.sessions[0].day,1);assert.equal(p.sessions[0].venue,'包头博物馆');
});
test('actual Store consumes only the course reference while keeping a same-clause headcount and transport change',t=>{
 const store=new Store(':memory:','session-reference-synthetic-secret-000000000000'),identity={tenantId:'353067',actorId:'session-reference',conversationId:'synthetic-only'},opened=store.open(identity);t.after(()=>store.db.close());
 const row=store.load(opened.scope);row.state.requirements={departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月21日',travelDateExact:'2026-11-21',tripDays:0.5,travelTimeIncluded:true,groupSize:21,budget:'人均不超过500元',studyDirection:'实践',planningMode:'draft'};row.state.selectedSpots=['包头博物馆'];row.state.confirmedDestination=true;row.state.fixedSessions=[session()];store.save(opened.scope,row.state,row.revision);
 const packet=store.begin(identity,'保持下午半天、人数改为22名师生和14:00-15:30的必选手工课程，交通方式改为比较铁路或包车，其他条件不变。','reference-turn',{entryMode:'continue',tripId:opened.snapshot.tripId});
 const s=store.snapshot(opened.scope).state;assert.equal(s.requirements.groupSize,22,JSON.stringify({controlMessage:s.run?.controlMessage,turn:s.turnInterpretation}));assert.match(s.requirements.transportMode,/铁路.*包车/);assert.equal(s.fixedSessions.length,1);assert.equal(s.pendingFixedSessions.length,0);assert.equal(packet.roleId,'01');
});
