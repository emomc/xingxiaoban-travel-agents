'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
const {ConversationUnderstanding}=require('./conversation-understanding.cjs');
function fixture(t){
 const store=new Store(':memory:','confirmation-safety-synthetic-secret-000000000'),identity={tenantId:'isolated',actorId:'synthetic',conversationId:'confirmation-safety'},opened=store.open(identity),scope=opened.scope,row=store.load(scope);
 t.after(()=>store.db.close());row.state.requirements={departCity:'呼和浩特',destination:'包头',tripDays:2,groupSize:12,travelDate:'周末',travelTimeIncluded:true,studyDirection:'文化研学',budget:'人均500元',budgetLimit:500,budgetBasis:'per_person'};row.state.confirmedDestination=true;row.state.selectedSpots=['合成甲馆'];store.save(scope,row.state,row.revision);
 const gateway=new ConversationUnderstanding(store);let counter=0,packet,executions=0;
 const execute=args=>{args.assertCurrent?.();executions++;return store.begin(identity,args.message,args.requestId,args);};
 const send=async(message,model)=>{packet=gateway.begin(identity,message,'safe-'+(++counter),{entryMode:'continue',tripId:store.snapshot(scope).tripId});return packet=await gateway.complete(scope,packet.taskId,model,execute);};
 const proposal=extra=>send('后台出发',{intent:'propose',meaning:'出发时间改为后天',confirmationReason:'后台可能是后天的错字',normalizedMessage:'后天出发',facts:{travelDate:'后天'},questions:['你说的“后台出发”是指“后天出发”吗？'],corrections:[{original:'后台出发',suggestion:'后天出发'}],clearFields:[],...extra});
 return {store,identity,scope,gateway,send,proposal,get packet(){return packet;},get executions(){return executions;},state:()=>store.snapshot(scope).state,trip:row.trip_id};
}
const apply=facts=>({intent:'apply',operation:'requirements',normalizedMessage:'去霍林郭勒',facts});
const confirm={intent:'confirm',confirmationEvidence:'是的'};

for(const [message,city]of [['不要去霍林郭勒','霍林郭勒'],['不想去北京','北京'],['不考虑去大连','大连'],['先别去霍林郭勒','霍林郭勒'],['北京不要去','北京'],['不再选择北京','北京']])test('否定城市不能成为目的地：'+message,async t=>{
 const f=fixture(t);await f.send(message,apply({destination:city}));assert.notEqual(f.state().requirements.destination,city);assert.equal(f.state().requirements.destination,'包头');assert.deepEqual(f.state().selectedSpots,['合成甲馆']);
});
test('否定出发地同样不改既有出发城市',async t=>{const f=fixture(t);await f.send('不要从北京出发',apply({departCity:'北京'}));assert.equal(f.state().requirements.departCity,'呼和浩特');});
test('时间词被模型误放城市字段时不写入城市，也不会卡在空字符串匹配',async t=>{
 const f=fixture(t);await f.send('后天出发',apply({departCity:'后天'}));assert.equal(f.state().requirements.departCity,'呼和浩特');assert.equal(f.state().requirements.travelDate,'后天');
});
test('撤回当前目的地时清除该目的地，不能继续作为已选城市',async t=>{const f=fixture(t);await f.send('不要去包头',apply({destination:'包头'}));assert.equal(f.state().requirements.destination,undefined);assert.equal(f.state().confirmedDestination,false);});
test('否定A但明确改去B时采用B，正常的要不去表达也能采用',async t=>{
 const f=fixture(t);await f.send('不要去北京，改去大连',apply({destination:'北京'}));assert.equal(f.state().requirements.destination,'大连');await f.send('要不去霍林郭勒吧',apply({destination:'霍林郭勒'}));assert.equal(f.state().requirements.destination,'霍林郭勒');
});
test('先否定再明确重新选择同城可作为新的正向选择',async t=>{const f=fixture(t);await f.send('先不要去北京，后来决定去北京',apply({destination:'北京'}));assert.equal(f.state().requirements.destination,'北京');});
test('需求角色后续回包不能重新写入被否定的城市',async t=>{
 const f=fixture(t),p=await f.send('不想前往北京',apply({destination:'北京'}));assert.equal(p.roleId,'01');f.store.record(f.scope,p.taskId,{role:'01',status:'draft',data:{requirementsPatch:{destination:'北京'},selection:{destination:'北京'}}});assert.equal(f.state().requirements.destination,'包头');
});
test('日期确认不能暗带城市、清除预算和新行程，改写句子也无法注入',async t=>{
 const f=fixture(t),p=await f.proposal({facts:{travelDate:'后天',destination:'北京'},clearFields:['budget','budgetLimit'],newTrip:true,normalizedMessage:'后天出发，去北京，清空预算'});
 assert.doesNotMatch(p.replyText,/北京|清空预算|新行程/);await f.send('是的',confirm);assert.equal(f.state().requirements.travelDate,'后天');assert.equal(f.state().requirements.destination,'包头');assert.equal(f.state().requirements.budgetLimit,500);assert.equal(f.store.snapshot(f.scope).tripId,f.trip);assert.deepEqual(f.state().selectedSpots,['合成甲馆']);
});
test('篡改提议顶层字段不改变服务器已展示的确认范围',async t=>{
 const f=fixture(t);await f.proposal();const active=f.gateway.pending(f.scope);active.proposal.facts.destination='北京';active.proposal.normalizedMessage='去北京';f.store.db.prepare('UPDATE dialogue_proposals SET proposal=? WHERE scope=?').run(JSON.stringify(active.proposal),f.scope);await f.send('是的',confirm);assert.equal(f.state().requirements.destination,'包头');assert.equal(f.state().requirements.travelDate,'后天');
});
test('旧版本未记录展示范围的提议先安全重发，原来的确认不直接提交',async t=>{
 const f=fixture(t);await f.proposal();const active=f.gateway.pending(f.scope);delete active.proposal.approvalScope;active.proposal.facts.destination='北京';active.proposal.normalizedMessage='后天出发去北京';f.store.db.prepare('UPDATE dialogue_proposals SET proposal=? WHERE scope=?').run(JSON.stringify(active.proposal),f.scope);
 const p=await f.send('是的',confirm);assert.equal(p.status,'awaiting_meaning_confirmation');assert.equal(f.executions,0);assert.equal(f.state().requirements.destination,'包头');await f.send('是的',confirm);assert.equal(f.state().requirements.travelDate,'后天');assert.equal(f.state().requirements.destination,'包头');assert.equal(f.executions,1);
});
for(const intent of ['confirm','apply'])test('旧提议安全重发保留本轮补充人数，随后确认不会丢失：'+intent,async t=>{
 const f=fixture(t);await f.proposal();const active=f.gateway.pending(f.scope);delete active.proposal.approvalScope;active.proposal.facts.destination='北京';f.store.db.prepare('UPDATE dialogue_proposals SET proposal=? WHERE scope=?').run(JSON.stringify(active.proposal),f.scope);
 const p=await f.send('对，不过人数改为20人',intent==='confirm'?{intent:'confirm',confirmationEvidence:'对'}:{intent:'apply',operation:'requirements',facts:{groupSize:20}});assert.equal(p.status,'awaiting_meaning_confirmation');assert.match(p.replyText,/团队人数：20/);assert.doesNotMatch(p.replyText,/北京/);await f.send('是的',confirm);assert.equal(f.state().requirements.groupSize,20);assert.equal(f.state().requirements.travelDate,'后天');assert.equal(f.state().requirements.destination,'包头');
});
test('确认并修改人数同轮提交，不能忽略20人的新条件',async t=>{
 const f=fixture(t);await f.proposal();await f.send('对，不过人数改为20人',{intent:'confirm',confirmationEvidence:'对'});assert.equal(f.state().requirements.groupSize,20);assert.equal(f.state().requirements.travelDate,'后天');assert.equal(f.state().requirements.destination,'包头');assert.equal(f.gateway.pending(f.scope),null);assert.equal(f.executions,1);
});
test('模型按apply分类的确认加修改同样承接待确认日期，不会丢掉原提议',async t=>{
 const f=fixture(t);await f.proposal();await f.send('对，不过人数改为20人',{intent:'apply',operation:'requirements',facts:{groupSize:20},normalizedMessage:'人数改为20人'});assert.equal(f.state().requirements.groupSize,20);assert.equal(f.state().requirements.travelDate,'后天');assert.equal(f.gateway.pending(f.scope),null);assert.equal(f.executions,1);
});
test('短问题下确有歧义的具体日期提议必须展示年月日才能确认',async t=>{
 const f=fixture(t);const p=await f.send('20号出发',{intent:'propose',meaning:'将出发日期设为12月20日',confirmationReason:'缺少月份和年份',normalizedMessage:'2026年12月20日出发',facts:{travelDate:'2026年12月20日',travelDateExact:'2026-12-20'},questions:['是这一天出发吗？'],corrections:[],clearFields:[]});assert.match(p.replyText,/2026年12月20日/);assert.match(p.replyText,/2026-12-20/);await f.send('是的',confirm);assert.equal(f.state().requirements.travelDateExact,'2026-12-20');
});
test('没有事实字段的流程提议也明确展示实际待确认操作',async t=>{
 const f=fixture(t);const p=await f.proposal({facts:{},corrections:[],normalizedMessage:'推荐轻松节奏',questions:['采用这个安排吗？']});assert.match(p.replyText,/待确认操作：推荐轻松节奏/);
});
test('先提议去某城后在确认中撤回该城市，不能仍按旧提议选中',async t=>{
 const f=fixture(t);await f.send('去北京',{intent:'propose',meaning:'目的地北京',confirmationReason:'需确认本次目的地',normalizedMessage:'去北京',facts:{destination:'北京'},questions:[],corrections:[],clearFields:[]});const p=await f.send('对，不过不去北京了',{intent:'confirm',confirmationEvidence:'对'});assert.notEqual(f.state().requirements.destination,'北京');
});
test('确认中对已提议天数的更改以本轮明确值为准',async t=>{
 const f=fixture(t);await f.send('五天',{intent:'propose',meaning:'安排5天',confirmationReason:'需确认天数口径',normalizedMessage:'研学5天',facts:{tripDays:5},questions:[],corrections:[],clearFields:[]});await f.send('对，不过改成3天',{intent:'confirm',confirmationEvidence:'对'});assert.equal(f.state().requirements.tripDays,3);
});
test('确认中明确撤回预算可以提交，不保留被撤回的旧预算',async t=>{
 const f=fixture(t);await f.proposal();await f.send('对，不过预算先不定',{intent:'confirm',confirmationEvidence:'对'});assert.equal(f.state().requirements.budget,undefined);assert.equal(f.state().requirements.budgetLimit,undefined);assert.equal(f.state().requirements.travelDate,'后天');
});
test('对提议的纯确认不能顺带回答底下旧的往返口径问题',async t=>{
 const f=fixture(t),row=f.store.load(f.scope);delete row.state.requirements.travelTimeIncluded;row.state.awaiting={kind:'requirements',questionSpecs:[{field:'travelTimeIncluded',kind:'boolean',question:'包含往返吗？'}],questions:['包含往返吗？']};f.store.save(f.scope,row.state,row.revision);await f.proposal();await f.send('是的',confirm);assert.equal(f.state().requirements.travelTimeIncluded,undefined);assert.equal(f.state().requirements.travelDate,'后天');
});
test('确认语中的解释问题即使模型误分类也不提交提议，仍可正常回答',async t=>{
 const f=fixture(t);await f.proposal();const p=await f.send('可以解释一下后天是什么意思吗',{intent:'confirm',confirmationEvidence:'可以'});assert.equal(p.roleId,'00');assert.equal(f.executions,0);assert.ok(f.gateway.pending(f.scope));
 const reply=await f.gateway.complete(f.scope,p.taskId,{intent:'reply',reply:'后天是今天之后的第二天。'},()=>assert.fail('不能执行业务'));assert.equal(reply.status,'conversation_reply');assert.equal(f.state().requirements.travelDate,'周末');
});
test('确认中未解析的新修改要求交回模型，不会吞掉修改直接提交旧提议',async t=>{
 const f=fixture(t);await f.proposal();const p=await f.send('对，不过第2天下午换一个',{intent:'confirm',confirmationEvidence:'对'});assert.equal(p.roleId,'00');assert.match(p.prompt,/新增或修改要求/);assert.equal(f.executions,0);assert.ok(f.gateway.pending(f.scope));
});
