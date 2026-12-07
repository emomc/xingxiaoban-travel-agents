'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Store,genericTripRequest}=require('./core.cjs');
const {ConversationUnderstanding,validateResult}=require('./conversation-understanding.cjs');

test('无具体条件的启动意图不被空requirements或模型协议错误挡住，不补任何出行事实',()=>{
 const messages=['我想规划研学','帮我规划研学','我要规划研学','我希望组织一次师生研学','帮我安排一次师生研学','帮我设计研学规划','我要做一次研学','给我制定研学计划'];
 const outputs=[{intent:'apply',operation:'requirements',facts:{}},{intent:'propose',meaning:'开始研学',normalizedMessage:'规划研学'},{intent:'requirements',facts:{}},'不是JSON',{intent:'apply',operation:'requirements',facts:{destination:'模型臆造城市',groupSize:'错误人数'}}];
 for(const originalMessage of messages){assert.equal(genericTripRequest(originalMessage),true,originalMessage);for(const raw of outputs){const result=validateResult(raw,{originalMessage,confirmedRequirements:{}});assert.equal(result.intent,'apply');assert.equal(result.operation,'workflow');assert.deepEqual(result.facts,{});assert.deepEqual(result.questions,[]);assert.equal(result.newTrip,false);assert.equal(result.normalizedMessage,originalMessage);}}
});

test('你好后我想规划研学立即转入需求收集，没有三次重试或理解失败',async t=>{
 const store=new Store(':memory:','planning-start-test-secret-with-more-than-32-characters'),identity={tenantId:'test-school',actorId:'planning-user',conversationId:'hello-then-plan'},scope=store.scope(identity),gateway=new ConversationUnderstanding(store);t.after(()=>store.db.close());let executions=0;
 const execute=async args=>{args.assertCurrent?.();executions++;return store.begin(identity,args.message,args.requestId,{entryMode:args.entryMode,tripId:args.tripId,confirmedUnderstanding:args.confirmedUnderstanding});};
 let p=gateway.begin(identity,'你好','hello',{entryMode:'start'});p=await gateway.complete(scope,p.taskId,{intent:'reply',reply:'你好，有什么可以帮你的吗？'},execute);
 p=gateway.begin(identity,'我想规划研学','plan',{entryMode:'continue',tripId:p.tripId});const id=p.taskId;
 p=await gateway.complete(scope,id,{intent:'apply',operation:'requirements',facts:{}},execute);assert.equal(executions,1);assert.equal(store.db.prepare('SELECT attempts FROM dialogue_tasks WHERE id=?').get(id).attempts,0);
 assert.equal(p.done,true);assert.equal(p.status,'needs_input');assert.match(p.replyText,/从哪|城市|出发/);assert.doesNotMatch(p.replyText,/没整理准确|西安|需要确认/);assert.deepEqual(store.snapshot(scope).state.requirements,{});assert.equal(store.db.prepare('SELECT COUNT(*) n FROM tasks').get().n,0);
});

test('原话包含具体条件、否定或询问时不使用纯启动适配，不放宽事实和确认校验',()=>{
 for(const originalMessage of ['呼和浩特出发，20人','我不想规划研学','研学是什么意思','我想规划研学？']){
 assert.throws(()=>validateResult('不是JSON',{originalMessage,confirmedRequirements:{}}),e=>e.code==='UNDERSTANDING_INVALID');
 }
 assert.throws(()=>validateResult({intent:'apply',operation:'requirements',facts:{budget:500}},{originalMessage:'人均预算500元'}),/facts\.budget/);
});

test('进行中的行程收到普通规划请求时原位继续，模型不能强制另起',()=>{
 const result=validateResult({intent:'resume',normalizedMessage:'继续规划',facts:{destination:'西安'}},{originalMessage:'我想规划研学',confirmedRequirements:{destination:'西安',tripDays:5}});
 assert.equal(result.intent,'resume');assert.equal(result.newTrip,false);assert.deepEqual(result.facts,{});assert.equal(result.normalizedMessage,'继续规划');
});
