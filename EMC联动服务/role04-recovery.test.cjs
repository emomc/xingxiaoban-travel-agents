'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs');const {diagnostic}=require('./model-result.cjs');
// Real Store/SQLite/controller paths with synthetic model strings/receipts.
// No model, platform, supplier or production state is contacted by these tests.
const identity={tenantId:'353067',actorId:'role04-recovery-test',conversationId:'synthetic-only'};
const model=(role,data={})=>({role,status:'draft',reply:'合成协议测试回包，不是真实模型调用',questions:[],data});
const copy=x=>JSON.parse(JSON.stringify(x));
function fixture(t){
  const store=new Store(':memory:','role04-recovery-synthetic-only-000000000000000');t.after(()=>store.db.close());
  let packet=store.begin(identity,'2026年11月20日从呼和浩特出发去包头，20名师生研学3天包含往返，人均不超过500元，2026年11月22日18点前返校，研学方向注重实践。已选择合成实践馆甲、合成实践馆乙，请直接生成讨论草案。','initial');
  const scope=store.scope(identity);
  assert.equal(packet.roleId,'01');packet=store.record(scope,packet.taskId,model('01',{selection:{spots:['合成实践馆甲','合成实践馆乙']}}));
  assert.equal(packet.roleId,'02');packet=store.record(scope,packet.taskId,model('02'));
  assert.equal(packet.roleId,'03');packet=store.record(scope,packet.taskId,model('03',{candidates:[{name:'合成实践馆甲',verification:'合成资料待核实'},{name:'合成实践馆乙',verification:'合成资料待核实'}]}));
  assert.equal(packet.roleId,'04');assert.equal(packet.taskStatus,'pending');
  const taskId=packet.taskId,context=store.resourceContext(taskId);
  store.resourceReceipt(context,'合成交通材料，仅测试任务隔离',{ok:true,queryKind:'rail',summary:'合成回执不是实际班次报价',links:['https://example.invalid/old-synthetic-receipt']});
  let sequence=0;
  return {store,scope,identity,tripId:packet.tripId,taskId,state:()=>store.snapshot(scope).state,
    // Mirrors the REST complete catch branch without its provider hydration.
    completeLikeRest(id,raw,targetScope=scope){try{return store.record(targetScope,id,raw);}catch(error){if(/^MODEL_(JSON|SCHEMA|STATUS)_INVALID$/.test(error.code||''))return store.retryTask(targetScope,id,error.message+' '+diagnostic(raw));throw error;}},
    send(message,id='resume-'+(++sequence)){return store.begin(identity,message,id,{entryMode:'continue',tripId:packet.tripId});},
    task(id){return store.db.prepare('SELECT * FROM tasks WHERE task_id=?').get(id);},
    fail(){let failed;for(let n=1;n<=3;n++){failed=this.completeLikeRest(taskId,'INVALID_SYNTHETIC_MODEL_REPLY_'+n);if(n<3){assert.equal(failed.status,'retry_task');assert.equal(failed.retryAttempt,n);assert.equal(failed.taskId,taskId);}}assert.equal(failed.status,'model_output_error');return failed;},
    resume(message='继续规划',id){let resumed=this.send(message,id);const roles=[resumed.roleId];if(resumed.roleId==='01'){resumed=store.record(scope,resumed.taskId,model('01'));roles.push(resumed.roleId);}return {packet:resumed,roles};}
  };
}

test('04连续三次非法JSON终止为failed且done=true，条件/场馆/上游决定完整保留',t=>{
  const f=fixture(t),before=f.state(),failed=f.fail(),after=f.state();
  assert.equal(f.task(f.taskId).status,'failed');assert.equal(failed.done,true);assert.equal(failed.roleId,'');assert.match(failed.replyText,/继续规划/);assert.equal(after.lastReply,failed.replyText);
  assert.deepEqual(after.requirements,before.requirements);assert.deepEqual(after.selectedSpots,before.selectedSpots);assert.equal(after.confirmedDestination,true);assert.equal(after.conditionRevision,before.conditionRevision);assert.equal(failed.tripId,f.tripId);
  for(const role of ['01','02','03'])assert.deepEqual(after.artifacts[role],before.artifacts[role]);
  assert.equal(after.artifacts['04'],undefined);assert.deepEqual(after.resumeRole,{role:'04',conditionRevision:after.conditionRevision});assert.equal(f.store.db.prepare('SELECT count FROM task_attempts WHERE task_id=?').get(f.taskId).count,3);assert.equal(f.store.db.prepare('SELECT count(*) n FROM task_diagnostics WHERE task_id=?').get(f.taskId).n,3);
});

test('继续规划只做必要需求重验与新04，不重跑02/03或偷跳05，失败回执不跨任务复用',t=>{
  const f=fixture(t);f.fail();const before=f.state(),ordinal=f.store.db.prepare('SELECT max(ordinal) n FROM tasks').get().n,{packet,roles}=f.resume();
  assert.equal(packet.roleId,'04');assert.notEqual(packet.taskId,f.taskId);assert.equal(packet.tripId,f.tripId);assert.ok(roles.every(role=>['01','04'].includes(role)));
  const created=f.store.db.prepare('SELECT role FROM tasks WHERE ordinal>? ORDER BY ordinal').all(ordinal).map(x=>x.role);assert.ok(created.every(role=>['01','04'].includes(role)));assert.equal(created.filter(role=>role==='04').length,1);
  const after=f.state();assert.deepEqual(after.requirements,before.requirements);assert.deepEqual(after.selectedSpots,before.selectedSpots);for(const role of ['02','03'])assert.equal(after.artifacts[role].taskId,before.artifacts[role].taskId);assert.equal(after.conditionRevision,before.conditionRevision);
  assert.equal(f.store.db.prepare('SELECT count FROM task_attempts WHERE task_id=?').get(packet.taskId),undefined);assert.equal(f.store.taskEvidence(f.store.resourceContext(packet.taskId)).length,0);assert.throws(()=>f.store.taskEvidence(f.store.resourceContext(f.taskId)),e=>e.code==='STALE_TASK');
});

test('失败后的旧合法或非法回包均不能复活04，也不增加第四次重试/重复提示',t=>{
  const f=fixture(t);f.fail();const before=f.store.snapshot(f.scope),messages=f.store.history(f.scope).messages.length;
  const late=f.completeLikeRest(f.taskId,model('04',{options:[{name:'旧回包不可采用'}]}));assert.equal(late.status,'model_output_error');
  const broken=f.completeLikeRest(f.taskId,'STILL_INVALID_SYNTHETIC_REPLY');assert.equal(broken.status,'model_output_error');assert.deepEqual(f.store.snapshot(f.scope),before);assert.equal(f.store.history(f.scope).messages.length,messages);assert.equal(f.store.db.prepare('SELECT count FROM task_attempts WHERE task_id=?').get(f.taskId).count,3);
});

test('继续后旧04任务的回包和retry均409拒绝，不能覆盖新run或当前04',t=>{
  const f=fixture(t);f.fail();const resumed=f.resume().packet,before=f.store.snapshot(f.scope);
  assert.throws(()=>f.completeLikeRest(f.taskId,model('04',{options:[{name:'过期方案'}]})),e=>e.code==='STALE_TASK');assert.throws(()=>f.completeLikeRest(f.taskId,'OLD_INVALID_REPLY'),e=>e.code==='STALE_TASK');assert.throws(()=>f.store.retryTask(f.scope,f.taskId,'旧重试通知'),e=>e.code==='STALE_TASK');assert.deepEqual(f.store.snapshot(f.scope),before);assert.equal(f.task(resumed.taskId).status,'pending');
});

test('相同继续消息幂等，只创建同一需求任务和04，不重复用户消息或上游阶段',t=>{
  const f=fixture(t);f.fail();const a=f.send('继续规划','same-resume-id'),count=f.store.db.prepare('SELECT count(*) n FROM tasks').get().n,b=f.send('继续规划','same-resume-id');assert.equal(b.taskId,a.taskId);assert.equal(f.store.db.prepare('SELECT count(*) n FROM tasks').get().n,count);
  let resumed=a;if(a.roleId==='01'){resumed=f.store.record(f.scope,a.taskId,model('01'));const repeated=f.store.record(f.scope,a.taskId,model('01',{requirementsPatch:{groupSize:999}}));assert.equal(repeated.taskId,resumed.taskId);}
  assert.equal(resumed.roleId,'04');assert.equal(f.state().requirements.groupSize,20);assert.equal(f.store.db.prepare("SELECT count(*) n FROM messages WHERE scope=? AND message_id='same-resume-id'").get(f.scope).n,1);
});

test('新04成功后只进入05，重复04回传不会改已保存交通结果或重复派发05',t=>{
  const f=fixture(t);f.fail();const p=f.resume().packet,next=f.store.record(f.scope,p.taskId,model('04',{options:[],missing:['本次未取得可用整套交通，仍待核实']}));assert.equal(next.roleId,'05');
  const before=copy(f.state().artifacts['04']),count=f.store.db.prepare("SELECT count(*) n FROM tasks WHERE role='05'").get().n;
  const repeated=f.store.record(f.scope,p.taskId,model('04',{options:[{name:'重复回传不得覆盖'}],missing:[]}));assert.equal(repeated.taskId,next.taskId);assert.deepEqual(f.state().artifacts['04'],before);assert.equal(f.store.db.prepare("SELECT count(*) n FROM tasks WHERE role='05'").get().n,count);assert.equal(f.state().requirements.groupSize,20);
});

test('失败后同轮明确改预算再继续，原场馆保留且新04只拿新预算',t=>{
  const f=fixture(t);f.fail();const before=f.state(),{packet}=f.resume('继续规划，预算改成人均不超过450元，其他照旧');assert.equal(packet.roleId,'04');const input=JSON.parse(f.task(packet.taskId).input);assert.equal(input.requirements.budgetLimit,450);assert.equal(f.state().requirements.budgetLimit,450);assert.deepEqual(f.state().selectedSpots,before.selectedSpots);assert.equal(f.state().requirements.destination,'包头');assert.ok(f.state().conditionRevision>before.conditionRevision);
});

test('其他用户/会话不能retry或回传当前04，自己的继续也不复用别人resumeRole',t=>{
  const f=fixture(t);f.fail();for(const other of [{...identity,actorId:'other-user'},{...identity,conversationId:'other-conversation'}]){
    const opened=f.store.open(other),foreignBefore=f.store.snapshot(opened.scope),ownBefore=f.store.snapshot(f.scope);assert.throws(()=>f.store.retryTask(opened.scope,f.taskId),e=>e.code==='STALE_TASK');assert.throws(()=>f.store.record(opened.scope,f.taskId,model('04')),e=>e.code==='TASK_NOT_FOUND');assert.deepEqual(f.store.snapshot(opened.scope),foreignBefore);assert.deepEqual(f.store.snapshot(f.scope),ownBefore);
    const p=f.store.begin(other,'继续规划','foreign-continue',{entryMode:'continue',tripId:opened.snapshot.tripId});assert.notEqual(p.taskId,f.taskId);assert.notEqual(p.tripId,f.tripId);assert.equal(f.store.snapshot(opened.scope).state.resumeRole,null);assert.deepEqual(f.store.snapshot(f.scope),ownBefore);
  }
});
