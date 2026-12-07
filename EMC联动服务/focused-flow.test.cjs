'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {Store}=require('./core.cjs');const {runFocusedSearch}=require('./focused-flow.cjs');
const identity={tenantId:'353067',actorId:'focused-flow-test',conversationId:'synthetic-no-network'};
const successful=(name='合成商家',links=['https://example.invalid/resource'])=>({ok:true,summary:name+'，具体报价、日期和团体政策请核实。',links,cached:false});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function fixture(){
 const store=new Store(':memory:','focused-flow-test-secret-0000000000000000');const opened=store.open(identity),scope=opened.scope;
 return {store,scope,tripId:opened.snapshot.tripId,state:()=>store.snapshot(scope).state,
  call:(message,requestId,extra={})=>runFocusedSearch({store,identity,message,requestId,search:async()=>successful(),...extra}),
  close:()=>store.db.close()};
}
test('明确单城市餐馆查询真实调用依赖，仅新增focusedSearch和业务history，不污染主行程',async()=>{
 const f=fixture(),row=f.store.load(f.scope);Object.assign(row.state,{requirements:{destination:'旧已选城市',groupSize:17,budget:'人均450元'},selectedSpots:['旧已选场馆'],routeProgress:{days:[{day:1,events:[]}]},confirmedTransport:{ref:'old-choice'},recommendedTransport:{ref:'old-choice'},artifacts:{'05':{result:{data:{days:[]}}}},lastReply:'原主行程草案',awaiting:{kind:'daily_review'},run:{id:'existing-main-run'}});f.store.save(f.scope,row.state,row.revision);const before=JSON.parse(JSON.stringify(f.state())),calls=[];
 const out=await f.call('帮我找包头能接待20名师生的餐馆，素食','restaurant-1',{search:async(q,city,options)=>{calls.push({q,city,options});return successful('合成素食餐馆');}});
 assert.equal(out.status,'focused_ready');assert.equal(out.modelCalls,0);assert.equal(calls.length,1);assert.equal(calls[0].city,'包头');assert.match(calls[0].q,/20名师生/);assert.match(calls[0].q,/素食/);assert.match(calls[0].q,/不预订/);assert.ok(calls[0].options.signal instanceof AbortSignal);assert.ok(calls[0].options.timeoutMs<=45000);assert.equal(out.focusedSearch.sources.groupSize.kind,'user_text');
 const after=f.state();for(const key of Object.keys(before))assert.deepEqual(after[key],before[key],key);assert.equal(after.focusedSearch.status,'completed');assert.equal(f.store.history(f.scope).messages.length,2);assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM tasks').get().n,0);assert.equal(out.scopeToken,undefined);assert.equal(out.taskContext,undefined);assert.equal(out.tripStateJson,undefined);f.close();
});
test('start不继承旧筛选，continue只有匹配当前tripId才允许只读继承并标来源',async()=>{
 const f=fixture();f.store.patch(f.scope,{destination:'包头',groupSize:20,dietaryNeeds:['清真餐']},f.store.load(f.scope).revision);
 let out=await f.call('找大同餐馆','start',{entryMode:'start'});assert.equal(out.focusedSearch.conditions.city,'大同');assert.equal(out.focusedSearch.conditions.groupSize,undefined);assert.equal(out.focusedSearch.conditions.dietaryNeeds,undefined);
 out=await f.call('找餐馆','continue',{entryMode:'continue',tripId:f.tripId});assert.equal(out.focusedSearch.conditions.city,'包头');assert.equal(out.focusedSearch.conditions.groupSize,20);assert.equal(out.focusedSearch.sources.city.kind,'previous_confirmed');
 let called=false;out=await f.call('找餐馆','wrong-trip',{entryMode:'continue',tripId:'old-invalid-trip',search:async()=>{called=true;return successful();}});assert.equal(out.status,'focused_stale');assert.equal(called,false);assert.deepEqual(f.state().requirements,{destination:'包头',destinationUndecided:false,groupSize:20,dietaryNeeds:['清真餐']});f.close();
});
test('城市缺失先问，下一轮单城市短答恢复本次餐食和人数，不用主行程默认城市',async()=>{
 const f=fixture();f.store.patch(f.scope,{destination:'旧城市',groupSize:17},f.store.load(f.scope).revision);let calls=0;
 const first=await f.call('帮我找能接待20名师生的餐馆，素食','missing-city',{search:async()=>{calls++;return successful();}});assert.equal(first.status,'focused_missing_city');assert.equal(first.awaitingUser,true);assert.equal(calls,0);assert.equal(f.state().focusedSearch.conditions.groupSize,20);assert.equal(f.state().requirements.destination,'旧城市');
 const out=await f.call('包头','city-answer',{entryMode:'continue',tripId:first.tripId,search:async(q,city)=>{calls++;assert.equal(city,'包头');assert.match(q,/20名师生/);assert.match(q,/素食/);return successful();}});assert.equal(out.status,'focused_ready');assert.equal(calls,1);assert.equal(out.focusedSearch.conditions.city,'包头');assert.equal(f.state().requirements.destination,'旧城市');assert.equal(f.state().requirements.groupSize,17);f.close();
});
test('多个城市不自动选第一个，明确城市后才查；非资源意图返回null不创建角色任务',async()=>{
 const f=fixture();let calls=0;const first=await f.call('比较包头和呼和浩特的酒店','many',{search:async()=>{calls++;return successful();}});assert.equal(first.status,'focused_missing_city');assert.equal(calls,0);
 const out=await f.call('呼和浩特','one',{entryMode:'continue',tripId:first.tripId,search:async(q,city)=>{calls++;assert.equal(city,'呼和浩特');return successful();}});assert.equal(out.status,'focused_ready');assert.equal(calls,1);assert.equal(out.focusedSearch.conditions.cities,undefined);
 for(const message of ['想组织研学，要住酒店','行程餐费改为50元/人','查看第2天行程','继续规划'])assert.equal(await f.call(message,'non-'+message),null,message);assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM tasks').get().n,0);f.close();
});
test('同requestId重复仅查一次且业务history不重复，换消息不能冒用旧编号',async()=>{
 const f=fixture();let calls=0;const search=async()=>{calls++;return successful();};const first=await f.call('找包头酒店','idem',{search}),again=await f.call('找包头酒店','idem',{search});assert.deepEqual(again,first);assert.equal(calls,1);assert.equal(f.store.history(f.scope).messages.length,2);
 const conflict=await f.call('找成都酒店','idem',{search});assert.equal(conflict.status,'focused_conflict');assert.equal(conflict.retryable,true);assert.equal(calls,1);f.close();
});
test('同requestId并行重放得到进行中，不启动第二次上游查询',async()=>{
 const f=fixture(),hold=deferred();let calls=0;const search=async()=>{calls++;return hold.promise;};const running=f.call('找包头酒店','same-id',{search});await Promise.resolve();const repeat=await f.call('找包头酒店','same-id',{search});assert.equal(repeat.status,'focused_in_progress');assert.equal(calls,1);hold.resolve(successful());assert.equal((await running).status,'focused_ready');assert.equal((await f.call('找包头酒店','same-id',{search})).status,'focused_ready');assert.equal(calls,1);f.close();
});
test('两项独立查询最多并行2个，一项失败保留另一项来源并标部分完成',async()=>{
 const f=fixture(),barrier=deferred();let active=0,max=0;const running=f.call('帮我比较包头酒店和餐馆','two',{search:async(q,city,options)=>{active++;max=Math.max(max,active);await barrier.promise;active--;if(options.queryKind==='lodging')throw new Error('provider private failure');return successful('合成餐饮成功');}});await Promise.resolve();await Promise.resolve();assert.equal(max,2);barrier.resolve();const out=await running;assert.equal(out.status,'focused_partial');assert.equal(out.focusedSearch.results.length,2);assert.equal(out.focusedSearch.results.filter(r=>r.ok).length,1);assert.match(out.replyText,/合成餐饮成功/);assert.ok(!out.replyText.includes('provider private failure'));f.close();
});
test('上游忽略AbortSignal也在统一时限退出，迟到promise不会写入新结果',async()=>{
 const f=fixture(),hold=deferred();let signal;const started=Date.now();const out=await f.call('找包头酒店','timeout',{timeoutMs:15,search:async(q,city,options)=>{signal=options.signal;return hold.promise;}});assert.ok(Date.now()-started<1000);assert.equal(signal.aborted,true);assert.equal(out.status,'focused_lookup_failed');assert.equal(out.focusedSearch.results[0].code,'FOCUSED_LOOKUP_TIMEOUT');const prior=f.state().focusedSearch.completedAt;hold.resolve(successful('迟到不能写入'));await Promise.resolve();assert.equal(f.state().focusedSearch.completedAt,prior);assert.ok(!JSON.stringify(f.state().focusedSearch).includes('迟到不能写入'));f.close();
});
test('查询等待不持事务锁，独立主行程更新仍可写且完成时不被覆盖',async()=>{
 const f=fixture();const out=await f.call('找包头酒店','no-lock',{search:async()=>{const row=f.store.load(f.scope);f.store.patch(f.scope,{budget:'人均不超过600元'},row.revision);return successful();}});assert.equal(out.status,'focused_ready');assert.equal(f.state().requirements.budget,'人均不超过600元');f.close();
});
test('新trip后迟到结果不写当前行程，新查询覆盖时旧查询返回明确冲突',async()=>{
 const f=fixture(),hold=deferred();f.store.patch(f.scope,{destination:'旧主行程城市'},0);const running=f.call('找包头酒店','old-trip',{search:async()=>hold.promise});await Promise.resolve();const newTrip=f.store.begin(identity,'我们想组织一次师生研学','fresh-trip',{entryMode:'start'});assert.notEqual(newTrip.tripId,f.tripId);hold.resolve(successful('旧行程商家'));const stale=await running;assert.equal(stale.status,'focused_stale');assert.equal(f.state().focusedSearch,undefined);assert.ok(!JSON.stringify(f.state()).includes('旧行程商家'));f.close();
 const g=fixture(),a=deferred();const old=g.call('找包头餐馆','query-a',{search:async()=>a.promise});await Promise.resolve();const current=await g.call('找成都餐馆','query-b',{search:async()=>successful('新查询商家')});a.resolve(successful('旧查询商家'));const superseded=await old;assert.equal(current.status,'focused_ready');assert.equal(superseded.status,'focused_conflict');assert.equal(g.state().focusedSearch.conditions.city,'成都');assert.ok(!JSON.stringify(g.state().focusedSearch).includes('旧查询商家'));g.close();
});
test('不同会话和用户查询隔离，无法用另一会话tripId继承主行程筛选',async()=>{
 const f=fixture();f.store.patch(f.scope,{destination:'包头',groupSize:20},0);const other={...identity,conversationId:'other-conversation'};let called=false;const out=await runFocusedSearch({store:f.store,identity:other,message:'找酒店',requestId:'cross',entryMode:'continue',tripId:f.tripId,search:async()=>{called=true;return successful();}});assert.equal(out.status,'focused_stale');assert.equal(called,false);assert.equal(f.state().requirements.destination,'包头');f.close();
});
test('安全结果白名单移除原始HTML与scope/task鉴权字段，仅保留安全原始跳转',async()=>{
 const f=fixture();const out=await f.call('找包头餐馆','safe',{search:async()=>({ok:true,summary:'<b>合成餐馆</b><script>alert(1)</script>\nscopeToken=PRIVATE_KEY\ntaskContext=TASK_PRIVATE\n联系电话13800138000',markdown:'<img src=x onerror=alert(1)>',scopeToken:'NO',taskContext:'NO',links:['javascript:alert(1)','http://127.0.0.1/private','http://[::1]/private','https://example.invalid/?taskContext=private','https://example.invalid/dining']})});const shown=JSON.stringify(out);assert.match(out.replyText,/合成餐馆/);for(const unsafe of ['<b>','<script>','<img','PRIVATE_KEY','TASK_PRIVATE','scopeToken','taskContext','13800138000','127.0.0.1'])assert.ok(!shown.includes(unsafe),unsafe);assert.deepEqual(out.links,['https://example.invalid/dining']);assert.equal(out.modelCalls,0);f.close();
});
test('供应方summary只有开场白时仍展示正文中的具体商家信息，不只给泛化引导和裸链接',async()=>{
 const f=fixture();const out=await f.call('找包头素食餐馆','detailed',{search:async()=>({ok:true,summary:'为你查询了适合团队的素食餐饮。',markdown:'## 1. 合成素食餐馆甲\n地址：合成路1号\n套餐与团体接待待核实\n## 2. 合成素食餐馆乙\n地址：合成路2号',links:['https://example.invalid/a','https://example.invalid/b']})});assert.match(out.replyText,/合成素食餐馆甲/);assert.match(out.replyText,/合成素食餐馆乙/);assert.match(out.replyText,/合成路1号/);assert.match(out.replyText,/供应方参考/);assert.equal(out.modelCalls,0);f.close();
});
test('复合人数或半天修改让主控先处理，focused预检不查询也不写任何行程状态',async()=>{
 for(const message of ['这次改成21人，顺便找包头餐馆','增加到21人，帮我找包头餐馆','把研学改成半天，顺便找包头酒店','这次改成半天，找包头酒店']){
  const f=fixture();f.store.patch(f.scope,{destination:'包头',groupSize:20,tripDays:2},0);const before=f.store.snapshot(f.scope);let calls=0;
  const out=await f.call(message,'composite',{entryMode:'continue',tripId:f.tripId,search:async()=>{calls++;return successful();}});
  assert.equal(out,null,message);assert.equal(calls,0);assert.deepEqual(f.store.snapshot(f.scope),before);f.close();
 }
});
test('实际固定课程和待补场次答复优先交主控，预检本身保持纯读',async()=>{
 const {interpretSessionTurn}=require('./session-turns.cjs');
 for(const pending of [false,true]){
  const f=fixture();f.store.patch(f.scope,{destination:'包头',tripDays:2,travelDateExact:'2026-11-20'},0);
  if(pending){const row=f.store.load(f.scope),turn=interpretSessionTurn(row.state,'我们要在合成馆参加木工课程');assert.equal(turn.pending.length,1);row.state.pendingFixedSessions=turn.pending;row.state.fixedSessions=turn.sessions;f.store.save(f.scope,row.state,row.revision);}
  const before=f.store.snapshot(f.scope),message=pending?'第2天14:00-15:30，顺便找包头酒店':'第2天14:00-15:30在合成馆参加讲座，必须参加，顺便找包头酒店';let calls=0;
  const out=await f.call(message,'session-composite',{entryMode:'continue',tripId:f.tripId,search:async()=>{calls++;return successful();}});
  assert.equal(out,null);assert.equal(calls,0);assert.deepEqual(f.store.snapshot(f.scope),before);f.close();
 }
});
test('只提酒店附近课程或酒店配套课程仍是独立查询，不被课程关键词拦截',async()=>{
 for(const message of ['帮我找包头有研学课程的酒店','帮我找包头合成馆讲座附近的酒店','找包头酒店，附近有木工课程','帮我找包头酒店，附近最好有手工课程可体验']){
  const f=fixture();let calls=0;const out=await f.call(message,'course-nearby',{search:async()=>{calls++;return successful();}});
  assert.equal(out.status,'focused_ready',message);assert.equal(calls,1);assert.equal(f.state().fixedSessions,undefined);f.close();
 }
});
test('全新会话的明确固定课程加酒店也先交主控，不为独立查询创建会话',async()=>{
 const store=new Store(':memory:','fresh-composite-synthetic-00000000000000000');let calls=0;
 try{
  const out=await runFocusedSearch({store,identity:{...identity,conversationId:'new-session-with-course'},message:'2026年11月21日14:00-15:30在合成馆参加讲座，必须参加，顺便找包头酒店',requestId:'new-composite',entryMode:'start',search:async()=>{calls++;return successful();}});
  assert.equal(out,null);assert.equal(calls,0);assert.equal(store.db.prepare('SELECT count(*) AS n FROM sessions').get().n,0);
 }finally{store.db.close();}
});
