'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {Store}=require('./core.cjs');const {resourcePlan}=require('./resource-queries.cjs');

// These are synthetic role results exercising the real Store protocol. They
// never call a model, query a provider, claim a booking, or use real receipts.
const identity={tenantId:'353067',actorId:'journey-integration-test',conversationId:'synthetic-only'};
const message=returnClause=>`20名师生计划2026年11月20日从呼和浩特出发去包头，净研学2天，不含往返交通，2026年11月21日开始研学，${returnClause}注重实践，已经选择合成场馆。请直接生成讨论草案。`;
function scenario(initial){
  const store=new Store(':memory:','journey-integration-test-key-000000000000000000');
  let packet=store.begin(identity,initial,'initial'),serial=0;
  const scope=store.scope(identity),visited=[];
  const complete=(data,role=packet.roleId)=>{
    assert.equal(packet.done,false,'Only a pending role may be completed by the synthetic fixture.');
    packet=store.record(scope,packet.taskId,{role,status:'draft',reply:'合成协议测试，不代表实际模型或出行资料',questions:[],data:data||defaultData(role)});return packet;
  };
  function defaultData(role){
    if(role==='01')return {requirementsPatch:{},selection:{spots:['合成场馆']}};
    if(role==='02')return {candidates:[]};
    if(role==='03')return {candidates:[{name:'合成场馆',studyActivity:'仅用于状态测试，不代表真实场馆',verification:'合成测试资料'}],routine:{breakfast:'07:00-08:00',lunch:'12:00-13:00',dinner:'18:00-19:00',sleep:'22:00-07:00'}};
    if(role==='04')return {options:[],missing:['合成测试未调用任何实际票务数据']};
    throw new Error('This fixture does not automatically complete route/budget/review roles.');
  }
  const advance=target=>{
    for(let n=0;n<20;n++){
      if(packet.done||packet.roleId===target||!['01','02','03','04'].includes(packet.roleId))return packet;
      visited.push(packet.roleId);complete();
    }
    assert.fail('Unexpected role loop: '+visited.join('→'));
  };
  return {store,scope,complete,advance,get packet(){return packet;},state:()=>store.snapshot(scope).state,
    send(text){packet=store.begin(identity,text,'reply-'+(++serial),{entryMode:'continue',tripId:packet.tripId});return packet;},
    input:()=>JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(packet.taskId).input),
    tasks:role=>store.db.prepare('SELECT count(*) AS n FROM tasks WHERE role=?').get(role).n,
    close:()=>store.db.close()};
}

test('净研学2天：去程20日、首个研学日21日、实际返程23日分别保存，04查20/23，05只排21/22',()=>{
 const c=scenario(message('2026年11月23日实际返程，'));
 try{
  c.advance('04');assert.equal(c.packet.done,false);assert.equal(c.packet.roleId,'04');
  const r=c.state().requirements;assert.equal(r.travelTimeIncluded,false);assert.equal(r.tripDays,2);assert.equal(r.travelDateExact,'2026-11-20');assert.equal(r.activityStartDateExact,'2026-11-21');assert.equal(r.returnDateExact,'2026-11-23');
  assert.equal(c.tasks('02'),1,'A known city still has one normal destination-role task, not an artificial comparison loop.');
  const plan=resourcePlan('04',c.state());assert.equal(plan.queries.length,1);assert.match(plan.queries[0].query,/2026-11-20.*2026-11-23/);
  c.complete();c.advance('05');assert.equal(c.packet.roleId,'05');assert.equal(c.packet.done,false);
  const input=c.input();assert.deepEqual(input.routeRequest.expectedDays.map(x=>x.date),['2026-11-21','2026-11-22']);assert.equal(input.requirements.tripDays,2);assert.equal(input.requirements.returnDateExact,'2026-11-23');
 }finally{c.close();}
});

test('净研学缺实际返程：返校截止不能代替返程出发日，总控追问而不是按天数派05',()=>{
 const c=scenario(message('2026年11月23日18点前必须返校，'));
 try{
  // Even an overly optimistic synthetic 04 result must not bypass this gate.
  c.advance('05');assert.equal(c.packet.done,true);assert.equal(c.packet.awaitingUser,true);assert.match(c.packet.replyText,/返程/);assert.notEqual(c.packet.roleId,'05');assert.equal(c.tasks('05'),0);
  const s=c.state();assert.equal(s.requirements.travelDateExact,'2026-11-20');assert.equal(s.requirements.returnDateExact,undefined);assert.match(s.requirements.returnBy,/11月23日18点/);assert.equal(resourcePlan('04',s).queries.length,0);
  assert.ok(s.awaiting.questionSpecs.some(x=>['returnDate','returnDateExact'].includes(x.field)),'The question must bind the actual return-departure field.');
 }finally{c.close();}
});

test('实际返程早于净研学结束：保留用户给的矛盾条件并澄清，不查拼凑班次也不派路线',()=>{
 const c=scenario(message('2026年11月21日实际返程，'));
 try{
  c.advance('05');assert.equal(c.packet.done,true);assert.equal(c.packet.awaitingUser,true);assert.equal(c.tasks('05'),0);assert.match(c.packet.replyText,/研学|返程|日期|冲突/);
  const s=c.state();assert.equal(s.requirements.tripDays,2);assert.equal(s.requirements.activityStartDateExact,'2026-11-21');assert.equal(s.requirements.returnDateExact,'2026-11-21');
  const plan=resourcePlan('04',s);assert.equal(plan.queries.length,0);assert.match(plan.notes.join(''),/2026-11-22/);
 }finally{c.close();}
});

test('只回答实际返程日期：不改去程、净研学首日或天数，模型误抄返程为去程也被挡住',()=>{
 const c=scenario(message(''));
 try{
  c.advance('05');assert.equal(c.packet.done,true);assert.equal(c.packet.awaitingUser,true);const before=c.state().requirements;
  assert.equal(before.travelDateExact,'2026-11-20');assert.ok(c.state().awaiting.questionSpecs.some(x=>['returnDate','returnDateExact'].includes(x.field)));
  c.send('2026年11月23日');if(!c.packet.done&&c.packet.roleId==='01')c.complete({requirementsPatch:{travelDate:'2026年11月23日',travelDateExact:'2026-11-23'}});
  c.advance('04');const after=c.state().requirements;assert.equal(after.travelDateExact,'2026-11-20');assert.equal(after.activityStartDateExact,'2026-11-21');assert.equal(after.returnDateExact,'2026-11-23');assert.equal(after.tripDays,2);assert.equal(after.travelTimeIncluded,false);
  const plan=resourcePlan('04',c.state());assert.equal(plan.queries.length,1);assert.match(plan.queries[0].query,/2026-11-20.*2026-11-23/);
 }finally{c.close();}
});
