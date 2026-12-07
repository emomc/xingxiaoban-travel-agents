'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
const {splitCompoundResourceTurn,prepareFocusedContinuation,runFocusedContinuation}=require('./compound-resource.cjs');
const {runFocusedSearch}=require('./focused-flow.cjs');
const BASE='20名师生2026年11月20日从呼和浩特出发去包头，研学2天包含往返，人均不超过500元，注重实践，已选包头博物馆，先出讨论草案。';
function fixture(t){
 const store=new Store(':memory:','compound-resource-synthetic-00000000000000000'),identity={tenantId:'353067',actorId:'compound-test',conversationId:'store-no-network'},scope=store.scope(identity);let packet,n=0;t.after(()=>store.db.close());
 const f={store,identity,scope,get packet(){return packet;},state:()=>store.snapshot(scope).state,send(message){packet=store.begin(identity,message,'compound-turn-'+(++n),packet?{entryMode:'continue',tripId:packet.tripId}:{entryMode:'start'});return packet;},record(data={},status='draft',questions=[]){packet=store.record(scope,packet.taskId,{role:packet.roleId,status,questions,data});return packet;},count:role=>store.db.prepare('SELECT count(*) n FROM tasks WHERE role=?').get(role).n,finish(){for(let i=0;i<40&&!packet.done;i++){const input=JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(packet.taskId).input);f.record(packet.roleId==='05'?{days:input.routeRequest.expectedDays.map(d=>({day:d.day,date:d.date,events:[],note:'合成数据不足留白'}))}:{});}return packet;},run:(search,extra={})=>runFocusedContinuation({store,identity,packet,search,...extra})};f.send(BASE);f.finish();return f;
}
const successful=()=>({ok:true,summary:'合成餐馆参考，非真实商家团体报价',markdown:'合成餐馆，套餐与接待待核实',links:['https://example.invalid/restaurant']});
const deferred=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve};};

test('复合拆分只消费明确查询及筛选片段，主人数预算和查询城市价格不串写',()=>{
 const raw='人数改21，顺便帮我找成都人均不超过50元的素食餐馆，包间，预算改成人均450元',out=splitCompoundResourceTurn(raw);
 assert.ok(out);assert.equal(out.controlMessage.length,raw.length);assert.match(out.controlMessage,/人数改21/);assert.match(out.controlMessage,/预算改成人均450元/);assert.ok(!out.controlMessage.includes('成都'));assert.ok(!/(?<![0-9])50元/.test(out.controlMessage));assert.match(out.resourceMessage,/成都/);assert.match(out.resourceMessage,/50元/);assert.match(out.resourceMessage,/包间/);
 for(const span of out.consumedSpans)assert.equal(span.raw,raw.slice(span.start,span.end));
 assert.equal(splitCompoundResourceTurn('人数改21，不要找包头餐馆'),null);assert.equal(splitCompoundResourceTurn('我们想组织一次研学，帮我找包头酒店'),null);assert.equal(splitCompoundResourceTurn('查看行程，找包头酒店'),null);
});

test('同句无逗号的追加查询和真实数量修改可拆分，不把餐费修改本身当检索',()=>{
 for(const raw of ['人数改21并找包头餐馆','房数改为8，顺便找包头酒店','这次改成21人，帮我查找包头餐馆'])assert.ok(splitCompoundResourceTurn(raw),raw);
 assert.equal(splitCompoundResourceTurn('行程的餐费改为50元/人'),null);
});

test('承接绑定仅留当前行程用户查询，澄清短答重绑新run，新行程或取消不继承',()=>{
 const state={run:{id:'run-a'},requirements:{},lifecycle:'active'},first=prepareFocusedContinuation(state,'人数改21，找包头餐馆',{tripId:'trip-a',requestId:'request-a'});assert.equal(first.continuation.requiresValidation,true);assert.equal(first.continuation.status,'pending_validation');
 const previous=JSON.parse(JSON.stringify(first.continuation));state.run={id:'run-b'};const reply=prepareFocusedContinuation(state,'21人',{tripId:'trip-a',requestId:'request-b',previous});assert.equal(reply.continuation.id,previous.id);assert.equal(reply.continuation.runId,'run-b');assert.match(reply.continuation.resourceMessage,/包头/);
 state.run={id:'run-c'};assert.equal(prepareFocusedContinuation(state,'继续',{tripId:'different-trip',requestId:'new',previous}).continuation,null);
 assert.equal(prepareFocusedContinuation(state,'不用找餐馆了',{tripId:'trip-a',requestId:'cancel',previous}).continuation,null);
});

test('真实Store先完成当前01再查更新人数，保持同trip、主预算、已选场馆与03到05',async t=>{
 const f=fixture(t),before=f.state(),counts=Object.fromEntries(['03','04','05'].map(r=>[r,f.count(r)])),tripId=f.packet.tripId;let calls=0;
 f.send('人数改21，顺便找成都人均不超过50元的素食餐馆');assert.equal(f.packet.roleId,'01',f.packet.replyText);assert.equal(f.state().requirements.groupSize,21);assert.equal(f.state().requirements.destination,'包头');assert.equal(f.state().requirements.budgetLimit,500);
 const still01=await f.run(async()=>{calls++;return successful();});assert.equal(still01.taskId,f.packet.taskId);assert.equal(calls,0);assert.equal(f.state().run.focusedContinuation.status,'pending_validation');
 f.record({requirementsPatch:{destination:'成都',budgetLimit:50,groupSize:999}});const task=f.packet,withSearch=await f.run(async(q,city)=>{calls++;assert.equal(city,'成都');assert.match(q,/21名师生/);assert.match(q,/50元/);assert.match(q,/素食/);return successful();});
 assert.equal(calls,1);assert.equal(withSearch.tripId,tripId);assert.equal(withSearch.taskId,task.taskId);assert.equal(withSearch.roleId,task.roleId);assert.equal(withSearch.focusedSearchResult.status,'focused_ready');assert.equal(f.state().requirements.destination,'包头');assert.equal(f.state().requirements.budgetLimit,500);assert.equal(f.state().requirements.groupSize,21);assert.deepEqual(f.state().selectedSpots,before.selectedSpots);assert.deepEqual(f.state().artifacts['05'],before.artifacts['05']);for(const r of ['03','04','05'])assert.equal(f.count(r),counts[r],r);
 await f.run(async()=>{calls++;return successful();});assert.equal(calls,1);
 f.finish();const final=await f.run(async()=>{calls++;return successful();});assert.equal(final.done,true);assert.match(final.replyText,/合成餐馆/);assert.match(final.replyText,/接待.*核实|团体容量/);assert.equal(calls,1);
});

test('真实Store数量修改不会因查询重做景点或路线，修改仍保存且查询执行',async t=>{
 const f=fixture(t),before=f.state(),old03=f.count('03'),old05=f.count('05');let calls=0;
 f.send('房数改为8，顺便找包头酒店');assert.equal(f.state().costQuantities.lodging.roomCount.value,8);assert.equal(f.packet.roleId,'01',f.packet.replyText);assert.equal(f.state().run.focusedContinuation.status,'pending_validation');f.record({});
 const result=await f.run(async(q,city)=>{calls++;assert.equal(city,'包头');return successful();});assert.equal(calls,1);assert.equal(result.focusedSearchResult.status,'focused_ready');assert.equal(f.state().costQuantities.lodging.roomCount.value,8);assert.deepEqual(f.state().artifacts['05'],before.artifacts['05']);assert.equal(f.count('03'),old03);assert.equal(f.count('05'),old05);
});

test('真实Store含糊人数先澄清，短答后保留原查询并用确认的新人数执行',async t=>{
 const f=fixture(t),tripId=f.packet.tripId;let calls=0;f.send('人数改为21或22人，顺便找包头餐馆');assert.equal(f.packet.roleId,'01');f.record({});assert.equal(f.packet.status,'needs_input');await f.run(async()=>{calls++;return successful();});assert.equal(calls,0);assert.ok(f.state().run.focusedContinuation);
 f.send('21人');assert.equal(f.packet.roleId,'01',f.packet.replyText);f.record({});await f.run(async q=>{calls++;assert.match(q,/21名师生/);return successful();});assert.equal(calls,1);assert.equal(f.state().requirements.groupSize,21);assert.equal(f.packet.tripId,tripId);
});

test('复合查询进行中幂等且同run条件变更后的迟到回包不写旧商家结果',async t=>{
 const f=fixture(t),hold=deferred();let calls=0;f.send('人数改21，找包头餐馆');f.record({});
 const pending=f.run(async()=>{calls++;return hold.promise;});await Promise.resolve();await Promise.resolve();const repeat=await f.run(async()=>{calls++;return successful();});assert.equal(repeat.focusedContinuation.status,'running');assert.equal(calls,1);
 const row=f.store.load(f.scope);f.store.patch(f.scope,{groupSize:22},row.revision);hold.resolve(successful());const result=await pending;assert.equal(result.focusedContinuation.status,'superseded');assert.equal(f.state().requirements.groupSize,22);assert.ok(!JSON.stringify(f.state().focusedSearch?.results||[]).includes('合成餐馆参考'));
});

test('内部focused绑定错误在发请求前拒绝，默认独立查询协议保持原样',async t=>{
 const f=fixture(t),s=f.state();let calls=0;
 const result=await runFocusedSearch({store:f.store,identity:f.identity,message:'找包头餐馆',requestId:'wrong-binding',entryMode:'continue',tripId:f.packet.tripId,expectedBinding:{tripId:f.packet.tripId,runId:s.run.id,conditionRevision:s.conditionRevision,continuationId:'not-stored'},search:async()=>{calls++;return successful();}});assert.equal(result.status,'focused_stale');assert.equal(calls,0);
});

test('复合查询缺城市可沿focused短答选择续查，不重问旧城市也不触发新主链',async t=>{
 const f=fixture(t);let calls=0;f.send('人数改21，比较成都和北京的餐馆');f.record({});const pending=await f.run(async()=>{calls++;return successful();});assert.equal(pending.focusedSearchResult.status,'focused_missing_city');assert.equal(calls,0);const before=f.state(),taskCount=f.store.db.prepare('SELECT count(*) n FROM tasks').get().n;
 const selected=await runFocusedSearch({store:f.store,identity:f.identity,message:'成都',requestId:'compound-city-answer',entryMode:'continue',tripId:f.packet.tripId,search:async(q,city)=>{calls++;assert.equal(city,'成都');assert.match(q,/21名师生/);return successful();}});
 const shown=await runFocusedContinuation({store:f.store,identity:f.identity,packet:selected,search:async()=>{calls++;return successful();}});assert.equal(shown.status,'focused_ready');assert.doesNotMatch(shown.replyText,/请先选一座城市|你想查询哪座城市/);assert.equal(calls,1);assert.equal(f.state().run.focusedContinuation.status,'completed');assert.equal(f.store.db.prepare('SELECT count(*) n FROM tasks').get().n,taskCount);assert.deepEqual(f.state().requirements,before.requirements);
});
