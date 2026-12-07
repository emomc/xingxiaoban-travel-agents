'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
const {ConversationUnderstanding,validateResult}=require('./conversation-understanding.cjs');

function fixture(t,{seed=true,awaiting=true}={}){
 const store=new Store(':memory:','explicit-facts-synthetic-test-secret-0000000000');
 t.after(()=>store.db.close());
 const identity={tenantId:'regression',actorId:'synthetic',conversationId:'source-guard'},opened=store.open(identity),scope=opened.scope;
 const row=store.load(scope);
 if(seed){row.state.requirements={departCity:'呼和浩特',destination:'包头',travelDate:'2026年12月20日',travelDateExact:'2026-12-20',tripDays:2,travelTimeIncluded:true,groupSize:12,budget:'人均500元',budgetLimit:500,budgetBasis:'per_person',studyDirection:'文化研学'};row.state.confirmedDestination=true;row.state.selectedSpots=['合成甲馆'];}
 if(awaiting)row.state.awaiting={kind:'requirements',questionSpecs:[{field:'groupSize',kind:'open',question:'共多少人？'}],questions:['共多少人？']};
 store.save(scope,row.state,row.revision);
 const gateway=new ConversationUnderstanding(store);let counter=0;
 const state=()=>store.snapshot(scope).state;
 const execute=args=>store.begin(identity,args.message,args.requestId,args);
 const send=async(message,value,options={})=>{const p=gateway.begin(identity,message,'source-'+(++counter),{entryMode:'continue',tripId:store.snapshot(scope).tripId,...options});return gateway.complete(scope,p.taskId,value,execute);};
 return {store,identity,scope,gateway,trip:row.trip_id,state,send};
}
const apply=(facts,extra={})=>({intent:'apply',operation:'requirements',normalizedMessage:'人数改为20人，目的地北京，5天，人均100元',facts,clearFields:[],...extra});

test('只改人数：模型额外城市日期预算、清除和重建都不能污染已确认行程',async t=>{
 const f=fixture(t),before=structuredClone(f.state());
 await f.send('人数改为20人',apply({groupSize:20,destination:'北京',travelDate:'2027年1月1日',travelDateExact:'2027-01-01',tripDays:5,budget:'人均100元',budgetLimit:100,budgetBasis:'group_total',studyDirection:'科技',teacherCount:2,studentCount:18},{clearFields:['returnBy','preference'],newTrip:true}));
 const state=f.state();assert.equal(f.store.snapshot(f.scope).tripId,f.trip);assert.equal(state.requirements.groupSize,20);
 for(const[key,value]of Object.entries(before.requirements))if(key!=='groupSize')assert.deepEqual(state.requirements[key],value,key);
 for(const key of ['teacherCount','studentCount'])assert.equal(state.requirements[key],undefined,key);
 assert.deepEqual(state.selectedSpots,before.selectedSpots);assert.equal(f.store.db.prepare('SELECT count(*) n FROM trip_archives').get().n,0);
});
test('Store再次校验直接事实，并拒绝通过改写原句夹带目的地',t=>{
 const f=fixture(t),raw='人数改为20人';
 f.store.begin(f.identity,'人数20人，改去北京','bypass',{tripId:f.trip,confirmedUnderstanding:{operation:'requirements',facts:{groupSize:20,destination:'北京'},clearFields:['budget'],originalMessage:raw,confirmationMessage:'',meaning:'修改人数'}});
 assert.equal(f.state().requirements.groupSize,20);assert.equal(f.state().requirements.destination,'包头');assert.equal(f.state().requirements.budgetLimit,500);assert.deepEqual(f.state().selectedSpots,['合成甲馆']);
});
test('模型报错人数时使用原话数值，不能把20人改为200人',async t=>{
 const f=fixture(t);await f.send('人数改为二十人',apply({groupSize:200}));assert.equal(f.state().requirements.groupSize,20);
});
test('只报出发日不能把日期数字作为人数；未知字段保持未知',async t=>{
 const f=fixture(t);await f.send('2026年12月20日出发',apply({travelDate:'2026年12月20日',groupSize:20,teacherCount:20}));assert.equal(f.state().requirements.groupSize,12);assert.equal(f.state().requirements.teacherCount,undefined);
});
test('教师学生分项不从总人数推算；个学生的明确口语可以识别',async t=>{
 const f=fixture(t);await f.send('改为10个学生，2位老师',apply({studentCount:10,teacherCount:2,groupSize:99}));assert.equal(f.state().requirements.studentCount,10);assert.equal(f.state().requirements.teacherCount,2);assert.notEqual(f.state().requirements.groupSize,99);
});
test('未提及的清除不会执行，明确撤回预算仍可执行',async t=>{
 const f=fixture(t);await f.send('人数改为20人',apply({groupSize:20},{clearFields:['destination','budget','travelDateExact']}));assert.equal(f.state().requirements.destination,'包头');assert.equal(f.state().requirements.travelDateExact,'2026-12-20');assert.equal(f.state().requirements.budgetLimit,500);
 await f.send('预算先不定',apply({},{normalizedMessage:'清空预算和目的地',clearFields:['budget','budgetLimit','budgetBasis','destination']}));assert.equal(f.state().requirements.destination,'包头');assert.equal(f.state().requirements.budget,undefined);
});
test('候选外城市和多项明确条件仍直接应用，无需多一层确认',async t=>{
 const f=fixture(t,{seed:false,awaiting:false});await f.send('呼和浩特出发，12月20日，研学5天，10个学生，想去霍林郭勒，注重实践',apply({departCity:'呼和浩特',destination:'霍林郭勒',travelDate:'12月20日',tripDays:5,studentCount:10,studyDirection:'实践'}));
 assert.equal(f.state().requirements.destination,'霍林郭勒');assert.equal(f.state().requirements.studentCount,10);assert.equal(f.state().requirements.tripDays,5);assert.equal(f.gateway.pending(f.scope),null);
});
for(const message of ['我想规划研学','帮我规划研学','我们想组织一次师生研学'])test('普通规划请求恢复当前问题，不归档不换行程：'+message,async t=>{
 const f=fixture(t),before=structuredClone(f.state());const p=await f.send(message,{intent:'apply',operation:'requirements',newTrip:true,facts:{destination:'北京'}});
 assert.equal(p.tripId,f.trip);assert.deepEqual(f.state(),before);assert.equal(f.store.db.prepare('SELECT count(*) n FROM trip_archives').get().n,0);
});
test('没有待答问题的既有行程也不会因泛化规划请求清空',async t=>{
 const f=fixture(t,{awaiting:false});await f.send('我想规划研学',{intent:'resume'});assert.equal(f.store.snapshot(f.scope).tripId,f.trip);assert.equal(f.state().requirements.destination,'包头');assert.deepEqual(f.state().selectedSpots,['合成甲馆']);
});
test('直接业务入口的泛化请求同样恢复正在进行的行程',t=>{
 const f=fixture(t),before=structuredClone(f.state());const p=f.store.begin(f.identity,'我想规划研学','generic',{entryMode:'auto'});assert.equal(p.tripId,f.trip);assert.deepEqual(f.state(),before);
});
test('新入口仍隔离旧行程，不把旧目的地带到新对话',async t=>{
 const f=fixture(t);const p=f.gateway.begin(f.identity,'我想规划研学','new-entry',{entryMode:'start'});assert.notEqual(p.tripId,f.trip);const input=JSON.parse(f.store.db.prepare('SELECT input FROM dialogue_tasks WHERE id=?').get(p.taskId).input);assert.deepEqual(input.confirmedRequirements,{});assert.equal(input.pending,null);
});
test('明确重新开始仍创建新行程并归档旧行程',async t=>{
 const f=fixture(t);const p=await f.send('重新开始一次研学，从天津出发，研学3天',apply({departCity:'天津',tripDays:3},{newTrip:true}));assert.notEqual(p.tripId,f.trip);assert.equal(f.state().requirements.destination,undefined);assert.equal(f.state().requirements.departCity,'天津');assert.equal(f.store.db.prepare('SELECT count(*) n FROM trip_archives').get().n,1);
});
test('单纯问候夹带工作流改写也不能把北京作为已选目的地',()=>{
 const r=validateResult(apply({destination:'北京'},{normalizedMessage:'去北京',operation:'workflow'}),{originalMessage:'人数20人',confirmedRequirements:{destination:'包头'}});assert.equal(r.facts.destination,undefined);
});
