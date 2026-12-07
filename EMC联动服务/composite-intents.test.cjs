'use strict';

// Synthetic protocol tests only: no model, platform or supplier is contacted.
// dispatch mirrors server.cjs's begin priority: focused lookup before Store.begin.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
const {runFocusedSearch}=require('./focused-flow.cjs');
const {interpretSessionTurn}=require('./session-turns.cjs');

function fixture(t){
  const store=new Store(':memory:','composite-protocol-synthetic-0000000000000000');
  t.after(()=>store.db.close());
  const identity={tenantId:'353067',actorId:'composite-protocol-only',conversationId:'synthetic-no-network'};
  const opened=store.open(identity),scope=opened.scope,calls=[];
  store.patch(scope,{
    departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',
    tripDays:2,travelTimeIncluded:true,groupSize:20,budget:'人均不超过500元',budgetLimit:500,
    budgetBasis:'per_person',studyDirection:'实践',planningMode:'draft'
  },0);
  const row=store.load(scope);
  row.state.confirmedDestination=true;row.state.selectedSpots=['合成馆'];
  row.state.run={id:'synthetic-seeded-run',message:'合成行程已有确认条件',requestId:'seed',cursor:0,started:1};
  row.state.lifecycle='active';store.save(scope,row.state,row.revision);
  let sequence=0;
  return {store,scope,identity,scopeToken:opened.scopeToken,tripId:opened.snapshot.tripId,calls,
    state:()=>store.snapshot(scope).state,
    async dispatch(message){
      const requestId='composite-message-'+(++sequence),tripId=store.snapshot(scope).tripId;
      const focused=await runFocusedSearch({store,identity,message,requestId,entryMode:'continue',tripId,
        search:async(query,city,options)=>{
          calls.push({query,city,kind:options.queryKind});
          return {ok:true,markdown:'合成查询候选，仅测试消息路由，不是实际供应方报价。',links:['https://example.invalid/synthetic-resource']};
        }});
      return focused||store.begin(identity,message,requestId,{entryMode:'continue',tripId});
    }
  };
}

for(const message of [
  '这次改成21人，顺便找包头餐馆',
  '增加到21人，帮我找包头餐馆'
])test('复合消息必须先保存主行程人数更新：'+message,async t=>{
  const f=fixture(t),out=await f.dispatch(message),state=f.state();
  assert.equal(state.requirements.groupSize,21,
    '查询筛选人数不能替代主行程人数更新；当前路由只返回'+out.status+'而保留旧总人数');
  assert.equal(state.requirements.destination,'包头');assert.equal(state.requirements.budgetLimit,500);
  assert.equal(f.store.snapshot(f.scope).tripId,f.tripId);
});

test('显式带人数标签的修改加餐馆查询仍能保留主行程更新',async t=>{
  const f=fixture(t);await f.dispatch('把人数改为21人，顺便在包头找餐馆');
  assert.equal(f.state().requirements.groupSize,21);assert.equal(f.store.snapshot(f.scope).tripId,f.tripId);
});

test('单独找21人餐馆不是修改主行程总人数，不能用无条件合并修复复合路由',async t=>{
  const f=fixture(t),before=f.state().requirements,out=await f.dispatch('帮我找能接待21名师生的包头餐馆');
  assert.equal(out.status,'focused_ready');assert.equal(out.focusedSearch.conditions.groupSize,21);
  assert.deepEqual(f.state().requirements,before);assert.equal(f.state().requirements.groupSize,20);
});

test('固定课程和酒店同轮提出时不能只查酒店而丢用户明确场次',async t=>{
  const f=fixture(t),message='第2天14:00-15:30在合成馆参加讲座，必须参加，顺便找包头酒店';
  const explicit=interpretSessionTurn(f.state(),message);
  assert.equal(explicit.sessions.length,1,'先确认本轮确有可解析的用户固定场次，而不是泛提酒店或课程');
  await f.dispatch(message);
  const sessions=f.state().fixedSessions||[];
  assert.ok(sessions.some(row=>row.venue==='合成馆'&&row.day===2&&row.start==='14:00'&&row.end==='15:30'),
    '主控必须保存本轮固定讲座，不能因同轮酒店查询而丢失');
});

test('补固定课程日期时刻并查酒店时，原待补场次必须得到续填',async t=>{
  const f=fixture(t),pending=interpretSessionTurn(f.state(),'我们要在合成馆参加木工课程');
  assert.equal(pending.pending.length,1);const row=f.store.load(f.scope);
  row.state.fixedSessions=pending.sessions;row.state.pendingFixedSessions=pending.pending;
  f.store.save(f.scope,row.state,row.revision);
  const message='第2天14:00-15:30，顺便找包头酒店';
  assert.equal(interpretSessionTurn(f.state(),message).sessions.length,1,'补答本来能完成原场次');
  await f.dispatch(message);
  assert.ok((f.state().fixedSessions||[]).some(s=>s.venue==='合成馆'&&s.day===2&&s.start==='14:00'),
    '待补固定场次的本轮补答不能被酒店查询分支截走');
  assert.equal((f.state().pendingFixedSessions||[]).length,0);
});

for(const format of ['html','csv'])test('导出'+format+'后继续修改仍是同一次行程且保留授权上下文',async t=>{
  const f=fixture(t),before=f.store.snapshot(f.scope);
  const file=f.store.exportDocument(f.store.authorize(f.identity,f.scopeToken),format);
  assert.equal(file.ok,true);assert.equal(file.publicSharing,false);assert.equal(file.revision,before.revision);
  assert.deepEqual(f.store.snapshot(f.scope),before,'导出不能改变run、awaiting、revision或行程条件');
  await f.dispatch('把人数改为21人，其他条件不变');
  const after=f.store.snapshot(f.scope);
  assert.equal(after.tripId,before.tripId);assert.equal(after.state.requirements.groupSize,21);
  assert.equal(after.state.requirements.tripDays,2);assert.equal(after.state.requirements.destination,'包头');
  assert.equal(f.store.authorize(f.identity,f.scopeToken),f.scope);
});

test('导出后只查餐馆再继续改人数，不要求重建行程或重新提供全部条件',async t=>{
  const f=fixture(t);f.store.exportDocument(f.scope,'html');
  const query=await f.dispatch('找包头餐馆');assert.equal(query.status,'focused_ready');
  assert.equal(f.state().requirements.groupSize,20);
  await f.dispatch('把人数改为21人，其他条件不变');
  assert.equal(f.state().requirements.groupSize,21);assert.equal(f.state().requirements.budgetLimit,500);
  assert.equal(f.store.snapshot(f.scope).tripId,f.tripId);
});
