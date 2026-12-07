'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs'),{seedJourney,syntheticProvider,legOption}=require('./journey-resource-fixture.cjs'),{resourcePlan}=require('./resource-queries.cjs');
function fixture(t,options){const store=new Store(':memory:','synthetic-journey-resources-key-000000000000'),identity={tenantId:'353067',actorId:'journey-resources',conversationId:'synthetic-only'},opened=seedJourney(store,identity,options);t.after(()=>store.db.close());return {store,identity,...opened,state:()=>store.snapshot(opened.scope).state,prepare:key=>store.envelope(opened.scope,store.prepareJourney(opened.scope,key))};}
function jt(f,p){return JSON.parse(f.store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input).journeyTask;}
function receipt(f,p,task,overrides={}){const plan=resourcePlan('04',f.state(),{journeyTask:task}),q=plan.queries[0],provider=syntheticProvider(q.query),payload={...provider,query:q.query,queryKind:q.kind,resourceTarget:q.resourceTarget,queriedAt:'2026-11-13T04:00:00Z',sourceType:'provider_response',...overrides};return f.store.resourceReceipt(f.store.resourceContext(p.taskId),q.query,payload);}
const result=(role,data)=>({role,status:'draft',questions:[],reply:'合成角色回包；未调用真实模型',data});
test('真实Store按四腿持久化与逐腿用户确认，建议不自动变成选择，三城最终回异地',t=>{
 const f=fixture(t),seen=[];let p=f.prepare('first-leg');
 for(let i=0;i<4;i++){
  assert.equal(p.roleId,'04');const task=jt(f,p);seen.push([task.leg.from,task.leg.to,task.leg.dateExact]);receipt(f,p,task);
  const waiting=f.store.record(f.scope,p.taskId,result('04',{options:[legOption(task)]})),entry=f.state().journeyExecution.legs[task.legId];
  assert.equal(waiting.awaitingUser,true);assert.equal(f.state().awaiting.kind,'journey_transport');assert.equal(entry.options.length,1);assert.equal(entry.selected,null);assert.equal(entry.options[0].source.resourceTarget.legId,task.legId);assert.equal(entry.options[0].groupInventoryConfirmed,false);
  p=f.store.begin(f.identity,'1','choose-leg-'+i,{entryMode:'continue',tripId:f.snapshot.tripId});
  const selected=f.state().journeyExecution.legs[task.legId].selected;assert.equal(selected.ref,entry.options[0].ref);assert.equal(selected.bookingActionsPerformed,false);
 }
 assert.deepEqual(seen,[['呼和浩特','包头','2026-11-20'],['包头','大同','2026-11-22'],['大同','北京','2026-11-24'],['北京','天津','2026-11-26']]);assert.equal(new Set(f.store.db.prepare("SELECT task_id FROM tasks WHERE role='04'").all().map(x=>x.task_id)).size,4);assert.ok(p.done||p.roleId!=='04');
});
test('真实Store拒绝其他腿来源和未知手填，失败空回执不生成班次；可明确本段待核实',t=>{
 const f=fixture(t),p=f.prepare('empty-leg'),task=jt(f,p);receipt(f,p,task,{ok:false,status:'error'});const paused=f.store.record(f.scope,p.taskId,result('04',{options:[legOption(task)]}));assert.equal(paused.awaitingUser,true);assert.equal(f.state().journeyExecution.legs[task.legId].options.length,0);
 const invalid=f.store.begin(f.identity,'G9999','invalid-leg-choice',{entryMode:'continue',tripId:f.snapshot.tripId});assert.equal(invalid.awaitingUser,true);assert.equal(f.state().journeyExecution.legs[task.legId].selected,null);
 const next=f.store.begin(f.identity,'本段交通待核实先出草案','defer-leg',{entryMode:'continue',tripId:f.snapshot.tripId});assert.equal(f.state().journeyExecution.legs[task.legId].deferred,true);assert.equal(next.roleId,'04');assert.notEqual(jt(f,next).legId,task.legId);
});
test('真实Store旧签名、旧revision、旧run及跨会话资源授权均不能污染当前交通来源',t=>{
 for(const change of ['signature','revision','run']){
  const f=fixture(t),p=f.prepare('stale-'+change),context=f.store.resourceContext(p.taskId),task=jt(f,p),row=f.store.load(f.scope);
  if(change==='signature')row.state.requirements.transportMode='包车';if(change==='revision')row.state.conditionRevision++;if(change==='run')row.state.run.id='new-synthetic-run';f.store.save(f.scope,row.state,row.revision);
  assert.throws(()=>f.store.resourceReceipt(context,'旧合成查询',{ok:true,resourceTarget:{legId:task.legId}}),e=>e.code==='STALE_TASK');assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM evidence WHERE task_id=?').get(p.taskId).n,0);
 }
 const f=fixture(t),p=f.prepare('cross-scope'),other=f.store.open({...f.identity,actorId:'other-synthetic-user'});assert.throws(()=>f.store.record(other.scope,p.taskId,result('04',{options:[]})),e=>e.code==='TASK_NOT_FOUND');assert.equal(f.state().journeyExecution.legs[jt(f,p).legId].selected,null);
});
test('真实Store已完成回传重放不覆盖已选交通，修改首段使旧选择失效而不复用其来源',t=>{
 const f=fixture(t),p=f.prepare('replay-leg'),task=jt(f,p);receipt(f,p,task);f.store.record(f.scope,p.taskId,result('04',{options:[legOption(task)]}));f.store.begin(f.identity,'1','confirmed',{entryMode:'continue',tripId:f.snapshot.tripId});const before=f.state().journeyExecution.legs[task.legId].selected;
 assert.throws(()=>f.store.record(f.scope,p.taskId,result('04',{options:[{...legOption(task),price:1}]})),e=>e.code==='STALE_TASK');assert.deepEqual(f.state().journeyExecution.legs[task.legId].selected,before);
 f.store.begin(f.identity,'第1段改为2026年11月21日出发','change-date',{entryMode:'continue',tripId:f.snapshot.tripId});const current=f.state().journeyExecution.legs[task.legId];assert.equal(current.selected,null);assert.equal(current.options.length,0);assert.notEqual(current.signature,task.signature);assert.throws(()=>f.store.resourceTask(f.store.resourceContext(p.taskId)),e=>e.code==='STALE_TASK');
});
