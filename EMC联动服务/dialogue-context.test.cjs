'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
const {ConversationUnderstanding,validateResult}=require('./conversation-understanding.cjs');
const {planningOfferContext}=require('./dialogue-context.cjs');
const OFFER='你好！我是伴小行，很高兴为你服务。你是想规划一次研学行程吗？还是有其他问题想了解？';
const IDLE='好的，我在这里。如果你有关于研学行程的想法或问题，随时告诉我，我们可以继续规划。';
function fixture(t){
 const store=new Store(':memory:','dialogue-context-synthetic-test-secret-0000000'),identity={tenantId:'test-school',actorId:'synthetic',conversationId:'yes-after-invitation'},opened=store.open(identity),scope=opened.scope,gateway=new ConversationUnderstanding(store);let counter=0,p,executions=0;
 t.after(()=>store.db.close());
 const execute=args=>{args.assertCurrent?.();executions++;return store.begin(identity,args.message,args.requestId,args);};
 const send=async(message,model)=>{p=gateway.begin(identity,message,'context-'+(++counter),{entryMode:'continue',tripId:store.snapshot(scope).tripId});return p=await gateway.complete(scope,p.taskId,model,execute);};
 return {store,scope,identity,gateway,execute,send,get p(){return p;},get executions(){return executions;},state:()=>store.snapshot(scope).state,offer:()=>send('你好',{intent:'reply',reply:OFFER})};
}
for(const answer of ['是的','对','好的','可以','嗯，是的','开始吧'])test('问候后的规划邀请以肯定短答直接进入收集：'+answer,async t=>{
 const f=fixture(t);await f.offer();const before=f.store.snapshot(f.scope);const p=await f.send(answer,{intent:'reply',reply:IDLE});
 assert.equal(p.done,true);assert.equal(p.status,'needs_input');assert.match(p.replyText,/从哪个城市出发/);assert.match(p.replyText,/什么时候出发|安排几天/);assert.doesNotMatch(p.replyText,/随时告诉我|可以继续规划/);assert.equal(p.tripId,before.tripId);assert.deepEqual(f.state().requirements,{});assert.equal(f.state().awaiting.kind,'requirements');assert.equal(f.executions,1);assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM tasks').get().n,0);
});
test('模型误报confirm或损坏JSON也不会挡住明确的规划邀请承接，不写入臆造条件',()=>{
 const input={originalMessage:'是的',recentHistory:[{author:'assistant',content:OFFER}],confirmedRequirements:{}};
 for(const raw of [{intent:'confirm',confirmationEvidence:'是的'},'not json',{intent:'apply',facts:{destination:'北京',groupSize:100}}]){
  const r=validateResult(raw,input);assert.equal(r.intent,'apply');assert.equal(r.operation,'workflow');assert.equal(r.normalizedMessage,'我想规划研学');assert.deepEqual(r.facts,{});assert.equal(r.newTrip,false);
 }
});
test('开始收集后下一轮实际条件正常交给需求分析，不再问是否规划',async t=>{
 const f=fixture(t);await f.offer();await f.send('是的',{intent:'reply',reply:IDLE});const p=await f.send('呼和浩特出发，12月20日，研学5天',{intent:'apply',operation:'requirements',facts:{departCity:'呼和浩特',travelDate:'12月20日',tripDays:5}});assert.equal(p.roleId,'01');assert.equal(f.state().requirements.departCity,'呼和浩特');assert.equal(f.state().requirements.tripDays,5);
});
test('原先已出现是的到空泛回复的旧对话，下一句肯定可恢复收集',async t=>{
 const f=fixture(t);f.store.append(f.scope,'assistant',OFFER,'old-offer');f.store.append(f.scope,'user','是的','old-yes');f.store.append(f.scope,'assistant',IDLE,'old-idle');const p=await f.send('是的',{intent:'reply',reply:IDLE});assert.equal(p.status,'needs_input');assert.equal(f.state().awaiting.kind,'requirements');
});
for(const question of ['你需要我解释火车票预售期吗？','你想了解研学规划的费用吗？','你已经完成研学规划了吗？','你想先学习数学吗？'])test('其他问题的肯定回答不会启动研学：'+question,async t=>{
 const f=fixture(t);await f.send('你好',{intent:'reply',reply:question});const p=await f.send('是的',{intent:'reply',reply:'好的，我来解释。'});assert.equal(p.status,'conversation_reply');assert.equal(f.state().awaiting,null);assert.equal(f.executions,0);
});
test('用户拒绝规划或转去聊天时保留普通对话，不因旧邀请误启动',async t=>{
 const f=fixture(t);await f.offer();await f.send('先聊别的',{intent:'reply',reply:'好的，我在这里，可以先聊聊。'});const p=await f.send('是的',{intent:'reply',reply:'好的，你想聊什么？'});assert.equal(p.status,'conversation_reply');assert.equal(f.state().awaiting,null);assert.equal(f.executions,0);
});
test('上一条已有其他问题时，不复用更早的规划邀请',()=>{
 const context=planningOfferContext([{author:'assistant',content:OFFER},{author:'user',content:'是的'},{author:'assistant',content:'你想了解火车预售期吗？'}]);assert.equal(context.offeredAction,null);
});
test('已有行程时接受规划邀请只恢复当前行程，不清空或归档',async t=>{
 const f=fixture(t),row=f.store.load(f.scope);row.state.requirements={departCity:'呼和浩特',destination:'包头',tripDays:2};row.state.selectedSpots=['合成甲馆'];f.store.save(f.scope,row.state,row.revision);await f.offer();const trip=f.store.snapshot(f.scope).tripId;await f.send('是的',{intent:'reply',reply:IDLE});assert.equal(f.store.snapshot(f.scope).tripId,trip);assert.equal(f.state().requirements.destination,'包头');assert.deepEqual(f.state().selectedSpots,['合成甲馆']);assert.equal(f.store.db.prepare('SELECT count(*) n FROM trip_archives').get().n,0);
});
test('有真实往返口径问题时是的仍只回答该问题，不能改成泛化启动',async t=>{
 const f=fixture(t),row=f.store.load(f.scope);row.state.requirements={departCity:'呼和浩特',destination:'包头',tripDays:2};row.state.awaiting={kind:'requirements',questionSpecs:[{field:'travelTimeIncluded',kind:'boolean',question:'这2天包含往返时间吗？'}],questions:['这2天包含往返时间吗？']};f.store.save(f.scope,row.state,row.revision);f.store.append(f.scope,'assistant',OFFER,'old-offer');await f.send('是的',{intent:'apply',operation:'requirements',facts:{travelTimeIncluded:true}});assert.equal(f.state().requirements.travelTimeIncluded,true);assert.equal(f.state().requirements.destination,'包头');
});
test('待确认歧义提议优先于闲聊里的规划邀请，肯定仍确认原提议',async t=>{
 const f=fixture(t);await f.send('后台出发',{intent:'propose',meaning:'后天出发',confirmationReason:'后台可能是后天',normalizedMessage:'后天出发',facts:{travelDate:'后天'},questions:['你是指后天出发吗？'],corrections:[{original:'后台',suggestion:'后天'}]});f.store.append(f.scope,'assistant',OFFER,'later-chat-offer');await f.send('是的',{intent:'confirm',confirmationEvidence:'是的'});assert.equal(f.state().requirements.travelDate,'后天');assert.equal(f.gateway.pending(f.scope),null);
});
test('空需求的已有收集问题遇到规划邀请肯定，恢复原问题不新建',async t=>{
 const f=fixture(t);f.store.begin(f.identity,'我想规划研学','initial',{entryMode:'auto'});await f.offer();const before=f.store.snapshot(f.scope);const p=await f.send('是的',{intent:'reply',reply:IDLE});assert.equal(p.status,'needs_input');assert.deepEqual(f.store.snapshot(f.scope),before);assert.equal(f.executions,0);
});
test('肯定中包含明确新条件时不套纯启动适配，保留城市人数',async t=>{
 const f=fixture(t);await f.offer();await f.send('是的，呼和浩特出发，20人',{intent:'apply',operation:'requirements',facts:{departCity:'呼和浩特',groupSize:20}});assert.equal(f.state().requirements.departCity,'呼和浩特');assert.equal(f.state().requirements.groupSize,20);
});
