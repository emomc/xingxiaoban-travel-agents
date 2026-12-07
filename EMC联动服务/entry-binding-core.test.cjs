'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{Store}=require('./fixture-activity-window.cjs');
const BASE='2026年11月20日从呼和浩特出发去包头，20名师生研学2天包含往返，注重实践，人均不超过500元。';
const identity={tenantId:'353067',actorId:'entry-binding-synthetic-user',conversationId:'same-platform-conversation'};
function fixture(t){const store=new Store(':memory:','entry-binding-core-test-0000000000000000000');t.after(()=>store.db.close());return store;}
const dbCounts=store=>Object.fromEntries(['sessions','messages','tasks','trip_archives'].map(table=>[table,store.db.prepare('SELECT COUNT(*) n FROM '+table).get().n]));

test('错误continue在全新会话只读拒绝，不先建空session或发送任何任务',t=>{
 const store=fixture(t),before=dbCounts(store);assert.throws(()=>store.begin(identity,'使用这份作息','missing-session',{entryMode:'continue',tripId:'not-this-trip'}),e=>e.code==='STALE_TRIP'&&e.http===409);assert.deepEqual(dbCounts(store),before);assert.throws(()=>store.begin(identity,'继续','missing-binding',{entryMode:'continue'}),e=>e.code==='STALE_TRIP');assert.deepEqual(dbCounts(store),before);
});

test('相同平台会话start显式绑定当前tripId可续答作息和数量，不归档旧计划或清空条件',t=>{
 const store=fixture(t);let p=store.begin(identity,BASE,'seed',{entryMode:'start'}),scope=store.scope(identity);for(const role of ['01','02'])p=store.record(scope,p.taskId,{role,status:'draft',data:role==='03'?{candidates:[]}: {}});assert.equal(store.snapshot(scope).state.awaiting.kind,'daily_routine');const oldTrip=p.tripId,before=dbCounts(store);
 p=store.begin(identity,'使用这份作息','start-bound-routine',{entryMode:'start',tripId:oldTrip});let state=store.snapshot(scope).state;assert.equal(p.tripId,oldTrip);assert.equal(state.awaiting.kind,'daily_targets');assert.equal(state.dailyPlan.routine.confirmed,true);assert.equal(state.requirements.departCity,'呼和浩特');assert.equal(state.requirements.destination,'包头');assert.equal(state.requirements.groupSize,20);assert.equal(state.requirements.budgetLimit,500);assert.equal(dbCounts(store).trip_archives,before.trip_archives);
 p=store.begin(identity,'每天上午0、下午0、晚上0','start-bound-targets',{entryMode:'start',tripId:oldTrip});state=store.snapshot(scope).state;assert.equal(p.tripId,oldTrip);assert.equal(state.awaiting.kind,'daily_review');assert.deepEqual(state.dailyPlan.targets.defaults,{AM:0,PM:0,EVENING:0});assert.equal(dbCounts(store).trip_archives,before.trip_archives);
});

test('start传过期tripId也必须拒绝，不借入口模式清空当前行程',t=>{
 const store=fixture(t),p=store.begin(identity,BASE,'seed'),scope=store.scope(identity),snapshot=store.snapshot(scope),before=dbCounts(store);assert.throws(()=>store.begin(identity,'1','stale-start',{entryMode:'start',tripId:'old-unrelated-trip'}),e=>e.code==='STALE_TRIP');assert.deepEqual(store.snapshot(scope),snapshot);assert.deepEqual(dbCounts(store),before);assert.equal(store.snapshot(scope).tripId,p.tripId);
});

test('别的conversation/actor/tenant不能借合法tripId接旧行程，也不留下新空会话',t=>{
 const store=fixture(t),p=store.begin(identity,BASE,'seed'),before=dbCounts(store),original=store.snapshot(store.scope(identity));for(const other of [{...identity,conversationId:'another-flow-created-conversation'},{...identity,actorId:'another-user'},{...identity,tenantId:'another-school'}])for(const entryMode of ['start','continue'])assert.throws(()=>store.begin(other,'1',entryMode+'-cross-scope',{entryMode,tripId:p.tripId}),e=>e.code==='STALE_TRIP');assert.deepEqual(dbCounts(store),before);assert.deepEqual(store.snapshot(store.scope(identity)),original);
});

test('显式绑定仍允许用户新行程开场，旧绑定此后失效；无绑定的新入口不偷读其他会话',t=>{
 const store=fixture(t),old=store.begin(identity,BASE,'seed'),next=store.begin(identity,'重新开始一次师生研学','new-generic',{entryMode:'start',tripId:old.tripId});assert.notEqual(next.tripId,old.tripId);assert.deepEqual(store.snapshot(store.scope(identity)).state.requirements,{});assert.throws(()=>store.begin(identity,'1','old-after-reset',{entryMode:'start',tripId:old.tripId}),e=>e.code==='STALE_TRIP');
 const other={...identity,conversationId:'fresh-flow'};const fresh=store.begin(other,'自己填写','unbound-start',{entryMode:'start'});assert.notEqual(fresh.tripId,next.tripId);assert.deepEqual(store.snapshot(store.scope(other)).state.requirements,{});assert.equal(store.snapshot(store.scope(identity)).tripId,next.tripId);
});
