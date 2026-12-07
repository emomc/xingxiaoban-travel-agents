'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
const {ConversationUnderstanding}=require('./conversation-understanding.cjs');
const {keepsExistingTrip}=require('./entry-boundary.cjs');
const daily=require('./daily-planning.cjs');

function fixture(t){
 const store=new Store(':memory:','entry-boundary-test-secret-at-least-32-characters'),identity={tenantId:'test-school',actorId:'same-user',conversationId:'platform-reused-conversation'},scope=store.scope(identity),gateway=new ConversationUnderstanding(store);
 t.after(()=>store.db.close());store.open(identity);
 store.patch(scope,{departCity:'呼和浩特',destination:'西安',tripDays:5,travelTimeIncluded:true,groupSize:10,studyDirection:'动手实践'},0);
 const row=store.load(scope);daily.gate(row.state,{candidates:[{name:'西安合成实践馆',suggestedMinutes:60}]});daily.handle(row.state,'使用这份作息');daily.handle(row.state,'每天上午1、下午0、晚上0');store.save(scope,row.state,row.revision);
 store.append(scope,'user','旧行程确定去西安，5天，10人','old-human');store.append(scope,'assistant','旧行程正在选择西安合成实践馆','old-assistant');
 const execute=async args=>{args.assertCurrent?.();return store.begin(identity,args.message,args.requestId,{entryMode:args.entryMode,tripId:args.tripId,confirmedUnderstanding:args.confirmedUnderstanding});};
 return {store,identity,scope,gateway,execute};
}

test('同一平台编号的新入口在模型读取前隔离旧行程，问候不带出西安和待选提醒',async t=>{
 const f=fixture(t),before=f.store.snapshot(f.scope),packet=f.gateway.begin(f.identity,'你好','new-entry',{entryMode:'start'}),input=JSON.parse(f.store.db.prepare('SELECT input FROM dialogue_tasks WHERE id=?').get(packet.taskId).input);
 assert.notEqual(packet.tripId,before.tripId);assert.deepEqual(input.confirmedRequirements,{});assert.equal(input.awaiting,null);assert.equal(input.currentQuestion,'');assert.deepEqual(input.recentHistory,[]);assert.deepEqual(input.pendingChoiceOptions,[]);assert.doesNotMatch(packet.prompt,/西安合成实践馆|旧行程确定去西安/);
 const reply=await f.gateway.complete(f.scope,packet.taskId,{intent:'reply',reply:'你好，我是伴小行。想先了解什么？'},f.execute);assert.doesNotMatch(reply.replyText,/西安|上面的选项/);assert.deepEqual(f.store.snapshot(f.scope).state.requirements,{});
 const archive=f.store.db.prepare('SELECT state FROM trip_archives WHERE trip_id=? AND scope=?').get(before.tripId,f.scope);assert.deepEqual(JSON.parse(archive.state),before.state);assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM messages WHERE scope=?').get(f.scope).n,4);
 const again=f.gateway.begin(f.identity,'你好','new-entry',{entryMode:'start'});assert.equal(again.tripId,packet.tripId);assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM trip_archives').get().n,1);
});

test('真实循环内问候保留当前进度，不能把所有你好都当成重置',async t=>{
 const f=fixture(t),before=f.store.snapshot(f.scope),packet=f.gateway.begin(f.identity,'你好','bound-hello',{entryMode:'continue',tripId:before.tripId});
 const input=JSON.parse(f.store.db.prepare('SELECT input FROM dialogue_tasks WHERE id=?').get(packet.taskId).input);assert.equal(input.confirmedRequirements.destination,'西安');
 const reply=await f.gateway.complete(f.scope,packet.taskId,{intent:'reply',reply:'你好，有什么想了解的？'},f.execute);assert.match(reply.replyText,/上面的选项还没有选择/);assert.deepEqual(f.store.snapshot(f.scope),before);assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM trip_archives').get().n,0);
});

test('明确继续上次的首次入口保留当前行程，新开任务的旧提议和在途模型均被隔离',async t=>{
 const f=fixture(t),before=f.store.snapshot(f.scope),resume=f.gateway.begin(f.identity,'继续上次的研学','explicit-resume',{entryMode:'start'});assert.equal(resume.tripId,before.tripId);
 const resumeInput=JSON.parse(f.store.db.prepare('SELECT input FROM dialogue_tasks WHERE id=?').get(resume.taskId).input);assert.equal(resumeInput.confirmedRequirements.destination,'西安');
 const fresh=f.gateway.begin(f.identity,'新建一次研学','fresh-after-running',{entryMode:'start'});assert.notEqual(fresh.tripId,before.tripId);
 await assert.rejects(f.gateway.complete(f.scope,resume.taskId,{intent:'resume'},f.execute),e=>e.code==='STALE_TASK');
 assert.throws(()=>f.gateway.begin(f.identity,'确认数量','old-trip-answer',{entryMode:'continue',tripId:before.tripId}),e=>e.code==='STALE_TRIP');
});

test('绑定当前行程的普通规划请求继续旧景点，只有明确新建才清空',async t=>{
 const f=fixture(t),before=f.store.snapshot(f.scope),packet=f.gateway.begin(f.identity,'帮我规划研学','generic-request',{entryMode:'continue',tripId:before.tripId});
 const reply=await f.gateway.complete(f.scope,packet.taskId,{intent:'resume',normalizedMessage:'继续规划'},f.execute);assert.equal(reply.tripId,before.tripId);assert.deepEqual(f.store.snapshot(f.scope),before);assert.equal(f.store.snapshot(f.scope).state.awaiting?.kind,'daily_choices');
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM trip_archives WHERE trip_id=? AND scope=?').get(before.tripId,f.scope).n,0);
});

test('入口沿用只接受明确的旧计划引用，不从问候或新条件猜测',()=>{
 for(const message of ['你好','帮我规划研学','呼和浩特出发，12月20日去包头，2天','重新开始一次研学，之前的不继续'])assert.equal(keepsExistingTrip(message),false,message);
 for(const message of ['继续上次的研学','咱们接着刚才的研学说吧','查看当前条件','导出Excel','选项失效了','请重新发送选项','使用这份作息','预算改成人均450元'])assert.equal(keepsExistingTrip(message),true,message);
});
