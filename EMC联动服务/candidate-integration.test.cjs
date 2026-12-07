'use strict';
// These are synthetic controller callbacks, not live model/provider execution.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./fixture-activity-window.cjs');
function fixture(t){
  const store=new Store(':memory:','candidate-integration-synthetic-key-0000000000000'),id={tenantId:'353067',actorId:'candidate-integration',conversationId:'synthetic-only'};
  let counter=0,packet=store.begin(id,'20名师生2026年11月20日从呼和浩特出发，研学2天包含往返，人均不超过500元，注重实践，目的地未定。','initial');
  const scope=store.scope(id);t.after(()=>store.db.close());
  const finish=(role,data={})=>{assert.equal(packet.roleId,role);packet=store.record(scope,packet.taskId,{role,status:'draft',reply:'合成协议回包，不代表真实模型或供应方资料',data});return packet;};
  const send=text=>packet=store.begin(id,text,'message-'+(++counter),{entryMode:'continue',tripId:packet.tripId});
  const request=()=>JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(packet.taskId).input);
  finish('01');assert.equal(packet.roleId,'02');
  return {store,scope,id,finish,send,request,state:()=>store.snapshot(scope).state,get packet(){return packet;}};
}
function showInitial(c){
  c.finish('02',{candidates:[{city:'包头',studyAngle:'工业与地域文化探究'},{city:'大同',studyAngle:'历史文化比较'}]});
  c.finish('02',{candidates:[{city:'乌兰察布',studyAngle:'草原生态观察'},{city:'包头',studyAngle:'比较组织条件'}]});
}
test('未知目的地由两次独立02任务依次比较，收齐前不展示，合并最多3城并保留双方task来源',t=>{
  const c=fixture(t),first=c.packet.taskId;assert.equal(c.request().destinationRequest.view,'study_value');
  c.finish('02',{candidates:[{city:'包头市',studyAngle:'工业与地域文化探究'},{city:'大同',studyAngle:'历史文化比较'}]});
  assert.equal(c.packet.roleId,'02');assert.notEqual(c.packet.taskId,first);assert.equal(c.packet.awaitingUser,false);assert.equal(c.state().artifacts['02'].complete,false);assert.deepEqual(c.state().destinationComparison.lastShown,[]);assert.equal(c.request().destinationRequest.view,'organization_ease');const second=c.packet.taskId;
  c.finish('02',{candidates:[{city:'乌兰察布',studyAngle:'草原生态观察'},{city:'包头',studyAngle:'组织条件比较'}]});
  const state=c.state(),rows=state.awaiting.options,shared=rows.find(x=>x.city==='包头');assert.equal(c.packet.awaitingUser,true);assert.equal(rows.length,3);assert.equal(state.artifacts['02'].complete,true);assert.deepEqual(shared.views,['study_value','organization_ease']);assert.deepEqual(shared.perspectives.map(x=>x.taskId),[first,second]);assert.equal(state.requirements.destination,undefined);assert.equal(state.confirmedDestination,false);assert.match(c.packet.replyText,/团体报价.*待核实|团体报价、预约.*待核实/);assert.doesNotMatch(c.packet.replyText,/已选定目的地|保证.*返校/);
  assert.equal(c.store.db.prepare('SELECT count(*) AS n FROM tasks WHERE role=? AND status=?').get('02','completed').n,2);
});
test('尚未显示候选时回复序号不能预选城市，模型借序号夹带城市也拒绝，迟到02回包不覆盖新轮',t=>{
  const c=fixture(t);c.finish('02',{candidates:[{city:'包头'},{city:'大同'}]});const oldTask=c.packet.taskId;
  c.send('1');assert.equal(c.packet.roleId,'01');assert.equal(c.state().requirements.destination,undefined);
  c.finish('01',{requirementsPatch:{destination:'包头'},selection:{destination:'包头'}});assert.equal(c.state().requirements.destination,undefined);assert.equal(c.state().confirmedDestination,false);assert.deepEqual(c.state().destinationComparison.lastShown,[]);
  assert.throws(()=>c.store.record(c.scope,oldTask,{role:'02',status:'draft',data:{candidates:[{city:'北京'}]}}),e=>e.code==='STALE_TASK');
});
test('换一批只再调02双视角，排除已展示城市，保留其他出行条件和未确认选择',t=>{
  const c=fixture(t);showInitial(c);const oldCities=c.state().awaiting.options.map(x=>x.city),requirements=JSON.stringify(c.state().requirements),count01=c.store.db.prepare('SELECT count(*) AS n FROM tasks WHERE role=?').get('01').n;
  c.send('换一批');assert.equal(c.packet.roleId,'02');assert.deepEqual(c.request().destinationRequest.excludeCities,oldCities);assert.equal(c.request().destinationRequest.view,'study_value');assert.equal(c.store.db.prepare('SELECT count(*) AS n FROM tasks WHERE role=?').get('01').n,count01);
  c.finish('02',{candidates:[{city:oldCities[0]},{city:'霍林郭勒',studyAngle:'地方工业实践'}]});assert.equal(c.request().destinationRequest.view,'organization_ease');c.finish('02',{candidates:[{city:oldCities[1]},{city:'阿尔山',studyAngle:'生态观察实践'}]});
  const state=c.state();assert.deepEqual(state.awaiting.options.map(x=>x.city),['霍林郭勒','阿尔山']);assert.ok(state.awaiting.options.every(x=>!oldCities.includes(x.city)));assert.equal(JSON.stringify(state.requirements),requirements);assert.equal(state.confirmedDestination,false);assert.equal(state.candidateRefresh.status,'complete');
});
test('候选之外县级城市可手填，原日期、人数、天数、预算和往返口径均保留',t=>{
  const c=fixture(t);showInitial(c);const before={...c.state().requirements};c.send('要不去霍林郭勒吧');c.finish('01');
  if(c.packet.roleId==='02')c.finish('02');assert.equal(c.state().awaiting.kind,'daily_routine');assert.equal(c.packet.taskId,'');const state=c.state();assert.equal(state.requirements.destination,'霍林郭勒');assert.equal(state.confirmedDestination,true);
  for(const field of ['departCity','travelDate','travelDateExact','tripDays','travelTimeIncluded','groupSize','budget','budgetLimit','budgetBasis','studyDirection'])assert.deepEqual(state.requirements[field],before[field],field);
});
test('两视角都空仍只执行一轮，诚实显示空结果；自己填写是控制操作而非城市',t=>{
  const c=fixture(t);c.finish('02',{candidates:[]});c.finish('02',{candidates:[]});assert.equal(c.packet.done,true);assert.deepEqual(c.state().awaiting.options,[]);assert.match(c.packet.replyText,/没有找到.*新城市建议/);const count=c.store.db.prepare('SELECT count(*) AS n FROM tasks').get().n;
  c.send('自己填写');assert.equal(c.packet.done,true);assert.equal(c.packet.awaitingUser,true);assert.match(c.packet.replyText,/直接填写一座城市/);assert.equal(c.state().requirements.destination,undefined);assert.equal(c.store.db.prepare('SELECT count(*) AS n FROM tasks').get().n,count);
});
