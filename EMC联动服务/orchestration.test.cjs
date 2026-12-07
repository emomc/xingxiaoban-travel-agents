'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
const itinerary=require('./itinerary.cjs');
const {shape}=require('./model-result.cjs');
const identity={tenantId:'353067',actorId:'orchestration-test',conversationId:'synthetic-only'};
const output=(role,data={},status='draft',questions=[])=>({role,status,reply:'合成协议回包，不代表真实模型或出行证据',questions,data});
function fixture(days=28){
  const store=new Store(':memory:','test-only-orchestration-key-0000000000000000');
  let packet=store.begin(identity,`20名师生2026年11月20日从呼和浩特出发去包头，研学${days}天包含往返，人均不超过500元，注重实践，已选包头博物馆。请直接生成讨论草案。`,'initial');
  const scope=store.scope(identity),routine={lunch:'12:00-13:00',sleep:'22:00-07:00'};
  const finish01=()=>{packet=store.record(scope,packet.taskId,output('01',{requirementsPatch:{studyDirection:'注重实践'},selection:{spots:['包头博物馆']}}));};
  const through04=()=>{
    finish01();packet=store.record(scope,packet.taskId,output('02'));
    packet=store.record(scope,packet.taskId,output('03',{routine}));
    return packet;
  };
  const startRoute=()=>{through04();packet=store.record(scope,packet.taskId,output('04'));return packet;};
  return {store,scope,routine,finish01,through04,startRoute,get packet(){return packet;},set packet(p){packet=p;},state:()=>store.snapshot(scope).state,
    request:()=>JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(packet.taskId).input),
    dayBatch:()=>{const w=JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(packet.taskId).input).routeRequest;return {days:w.expectedDays.map(d=>({day:d.day,events:[{start:'12:00',end:'13:00',name:'合成测试用餐',kind:'meal',verification:'测试数据，无实际报价'}],note:'测试用日程，不用于出行'}))};},
    close:()=>store.db.close()};
}

test('28天按天真实派发独立任务，缺一日不能推进预算，日期跨月不截断14天',()=>{
  const c=fixture(28);c.startRoute();const tasks=[];
  for(let day=1;day<=28;day++){
    assert.equal(c.packet.roleId,'05');assert.deepEqual(c.request().routeRequest.expectedDays.map(d=>d.day),[day]);
    tasks.push(c.packet.taskId);c.packet=c.store.record(c.scope,c.packet.taskId,output('05',c.dayBatch()));
    if(day<28){assert.equal(c.packet.roleId,'05');assert.equal(c.state().artifacts['05'].complete,false);}
  }
  assert.equal(c.packet.roleId,'06');const s=c.state();assert.equal(s.routeProgress.complete,true);assert.equal(s.artifacts['05'].complete,true);assert.equal(new Set(tasks).size,28);
  assert.deepEqual(s.artifacts['05'].result.data.days.map(d=>d.day),Array.from({length:28},(_,i)=>i+1));
  assert.equal(s.artifacts['05'].result.data.days.at(-1).date,'2026-12-17');assert.equal(c.store.dateCalendar(s.requirements).length,28);
  assert.equal(JSON.parse(c.store.db.prepare('SELECT result FROM tasks WHERE task_id=?').get(tasks[0]).result).data.days.length,1);
  const text=c.store.renderFinal(s);assert.match(text,/已覆盖28\/28天/);assert.match(text,/第28天（2026-12-17）/);assert.doesNotMatch(text,/待安排的天数/);c.close();
});

test('路线遗漏、重复、越界、非法时间不能作为完整天数；修正后仍用同一任务',()=>{
  const c=fixture(3);c.startRoute();const id=c.packet.taskId;
  for(const days of [[],[{day:2,events:[],note:'越界'}],[{day:1,events:[]},{day:1,events:[]}],[{day:1,events:[{name:'活动',start:'25:00',end:'26:00'}]}]]){
    assert.throws(()=>c.store.record(c.scope,id,output('05',{days})),e=>e.code==='MODEL_SCHEMA_INVALID');
    assert.equal(c.state().routeProgress.days.length,0);assert.equal(c.store.db.prepare('SELECT status FROM tasks WHERE task_id=?').get(id).status,'pending');
  }
  const p=c.store.record(c.scope,id,output('05',c.dayBatch()));assert.equal(p.roleId,'05');assert.equal(c.state().routeProgress.days.length,1);c.close();
});

test('一个留白日期必须明确说明待安排，不靠缺项假装完整活动',()=>{
  const c=fixture(1);c.startRoute();assert.throws(()=>c.store.record(c.scope,c.packet.taskId,output('05',{days:[{day:1,events:[]}]})),e=>e.code==='MODEL_SCHEMA_INVALID');
  c.packet=c.store.record(c.scope,c.packet.taskId,output('05',{days:[{day:1,events:[],note:'活动资料不足，需补充用户意向'}]}));
  assert.equal(c.packet.roleId,'06');assert.match(c.store.renderFinal(c.state()),/活动资料不足/);assert.match(c.store.renderFinal(c.state()),/讨论草案/);c.close();
});

test('长行程中途模型失败后续办只继续未完成天数，不重做已完成日期',()=>{
  const c=fixture(7);c.startRoute();for(let n=0;n<3;n++)c.packet=c.store.record(c.scope,c.packet.taskId,output('05',c.dayBatch()));
  const failedId=c.packet.taskId;for(let n=0;n<3;n++)c.packet=c.store.retryTask(c.scope,failedId,'合成的格式错误');
  assert.equal(c.packet.status,'model_output_error');assert.equal(c.state().routeProgress.days.length,3);
  c.packet=c.store.begin(identity,'继续规划','resume',{entryMode:'continue',tripId:c.packet.tripId});
  c.finish01();assert.equal(c.packet.roleId,'05');
  assert.equal(c.request().routeRequest.fromDay,4);assert.equal(c.state().routeProgress.days.length,3);c.close();
});

test('条件修改后旧日期批次拒绝；新计划从新范围生成而非拼接旧行程',()=>{
  const c=fixture(28);c.startRoute();c.packet=c.store.record(c.scope,c.packet.taskId,output('05',c.dayBatch()));const old=c.packet;
  c.packet=c.store.begin(identity,'天数改为3天，其他条件不变','edit-days',{entryMode:'continue',tripId:old.tripId});
  assert.throws(()=>c.store.record(c.scope,old.taskId,output('05',{days:[{day:2,events:[],note:'旧结果'}]})),e=>e.code==='STALE_TASK');
  c.through04();c.packet=c.store.record(c.scope,c.packet.taskId,output('04'));
  assert.equal(c.request().routeRequest.totalDays,3);assert.equal(c.request().routeRequest.fromDay,1);assert.equal(c.state().routeProgress.days.length,0);c.close();
});

test('长行程同一批回包重发不重复日期或派发两个后续任务',()=>{
  const c=fixture(7);c.startRoute();const id=c.packet.taskId,data=output('05',c.dayBatch());
  const first=c.store.record(c.scope,id,data),second=c.store.record(c.scope,id,data);
  assert.equal(first.taskId,second.taskId);assert.equal(c.state().routeProgress.days.length,1);assert.equal(c.state().routeProgress.taskIds.length,1);c.close();
});

test('交通角色需要具体日期时总控暂停，不运行路线或预算；可续办同一角色',()=>{
  const c=fixture(2);c.through04();c.packet=c.store.record(c.scope,c.packet.taskId,output('04',{inputRequests:[{field:'travelDate',kind:'open',question:'请确认用于查票的具体出发日期。'}]},'needs_input'));
  assert.equal(c.packet.done,true);assert.equal(c.packet.status,'needs_input');assert.equal(c.state().awaiting.role,'04');assert.equal(c.state().artifacts['04'].complete,false);assert.equal(c.state().artifacts['05'],undefined);
  assert.match(c.packet.replyText,/具体出发日期/);c.packet=c.store.begin(identity,'继续规划','retry-question',{entryMode:'continue',tripId:c.packet.tripId});
  c.finish01();assert.equal(c.packet.roleId,'04');c.close();
});

test('专业角色的单个人数问题支持无单位短答，已确认条件不丢失',()=>{
  const c=fixture(2);c.through04();c.packet=c.store.record(c.scope,c.packet.taskId,output('04',{inputRequests:[{field:'groupSize',kind:'open',question:'请确认这次共有多少名师生。'}]},'needs_input'));
  c.packet=c.store.begin(identity,'18','people-answer',{entryMode:'continue',tripId:c.packet.tripId});c.finish01();
  assert.equal(c.state().requirements.groupSize,18);assert.equal(c.state().requirements.destination,'包头');assert.equal(c.state().requirements.tripDays,2);c.close();
});

test('复核blocked不能继续呈现为通过，冲突显示给用户并保留已生成路线',()=>{
  const c=fixture(2);c.startRoute();c.packet=c.store.record(c.scope,c.packet.taskId,output('05',c.dayBatch()));c.packet=c.store.record(c.scope,c.packet.taskId,output('06'));
  c.packet=c.store.record(c.scope,c.packet.taskId,output('07',{conflicts:['示例：返校截止早于已选返程到达时刻']},'blocked',['是否调整返程或返校截止时间？']));
  assert.equal(c.packet.status,'blocked');assert.equal(c.packet.awaitingUser,true);assert.match(c.packet.replyText,/返校截止/);assert.equal(c.state().artifacts['08'],undefined);assert.equal(c.state().routeProgress.complete,true);c.close();
});

test('完整对话存储与给角色的当前行程历史分开；新行程不注入旧测试对话',()=>{
  const c=fixture(2);c.packet=c.store.begin(identity,'重新开始一次师生研学','new-trip',{entryMode:'continue',tripId:c.packet.tripId});
  c.packet=c.store.begin(identity,'从北京出发，周末两天包含往返，注重历史','new-details',{entryMode:'continue',tripId:c.packet.tripId});
  const p=c.request();assert.ok(p.recentHistory.some(x=>x.content.includes('从北京出发')));assert.ok(p.recentHistory.every(x=>!x.content.includes('20名师生2026年11月20日')));
  assert.ok(c.store.history(c.scope).messages.some(x=>x.content.includes('20名师生2026年11月20日')));assert.equal(c.state().requirements.groupSize,undefined);c.close();
});

test('查看需求与指定日期行程不调用模型，不修改天数和行程编号',()=>{
  const c=fixture(28);c.startRoute();for(let n=0;n<16;n++)c.packet=c.store.record(c.scope,c.packet.taskId,output('05',c.dayBatch()));
  const trip=c.packet.tripId,oldTaskCount=c.store.db.prepare('SELECT count(*) AS n FROM tasks').get().n;
  c.packet=c.store.begin(identity,'查看第15至16天行程','view-days',{entryMode:'start'});
  assert.equal(c.packet.done,true);assert.equal(c.packet.tripId,trip);assert.match(c.packet.replyText,/第15天/);assert.match(c.packet.replyText,/第16天/);assert.doesNotMatch(c.packet.replyText,/第1天（/);assert.equal(c.state().requirements.tripDays,28);
  c.packet=c.store.begin(identity,'查看当前条件','view-requirements',{entryMode:'start'});assert.equal(c.packet.tripId,trip);assert.match(c.packet.replyText,/天数：28/);assert.equal(c.store.db.prepare('SELECT count(*) AS n FROM tasks').get().n,oldTaskCount);c.close();
});

test('不含交通时间时不能把出发日期硬当第一个研学日；完整日历没有14天上限',()=>{
  assert.equal(itinerary.calendar({travelDateExact:'2026-11-20',tripDays:28,travelTimeIncluded:false}).length,0);
  const dates=itinerary.calendar({travelDateExact:'2026-11-20',tripDays:28,travelTimeIncluded:true});assert.equal(dates.length,28);assert.equal(dates.at(-1).date,'2026-12-17');
});
test('只改预算不重做已确认城市场馆交通和逐日路线，仅重算预算及复核呈现',()=>{
  const c=fixture(2);c.startRoute();c.packet=c.store.record(c.scope,c.packet.taskId,output('05',c.dayBatch()));
  for(const role of ['06','07','08'])c.packet=c.store.record(c.scope,c.packet.taskId,output(role));
  const old=c.state(),route=old.artifacts['05'].taskId,city=old.requirements.destination,trip=c.packet.tripId;
  c.packet=c.store.begin(identity,'把预算改成人均不超过450元，其他照旧','budget-only',{entryMode:'continue',tripId:trip});c.finish01();
  assert.equal(c.packet.roleId,'06');const s=c.state();assert.equal(s.requirements.destination,city);assert.equal(s.artifacts['05'].taskId,route);assert.equal(s.artifacts['05'].stale,false);assert.equal(s.requirements.budgetLimit,450);assert.equal(s.requirements.tripDays,2);c.close();
});

test('升级前已派发的旧路线任务可在重试时取得新日期窗口，条件不被重置',()=>{
  const c=fixture(28);c.startRoute();const input=c.request();delete input.routeRequest;
  c.store.db.prepare('UPDATE tasks SET input=? WHERE task_id=?').run(JSON.stringify(input),c.packet.taskId);
  const id=c.packet.taskId;c.packet=c.store.retryTask(c.scope,id,'升级前任务输出缺少日期');
  assert.equal(c.packet.taskId,id);assert.deepEqual(c.request().routeRequest.expectedDays.map(d=>d.day),[1]);assert.equal(c.request().protocolUpgrade,'daily_route_batches_v1');
  c.packet=c.store.record(c.scope,id,output('05',c.dayBatch()));assert.equal(c.packet.roleId,'05');assert.equal(c.state().requirements.tripDays,28);assert.equal(c.state().routeProgress.days.length,1);c.close();
});

test('常见中文日序和完整日期标签可归一，但错误日期及日序不被静默改写',()=>{
  const r={travelDateExact:'2026-11-20',travelTimeIncluded:true,tripDays:28};
  for(const label of ['第一天','第1天（2026-11-20）','2026年11月20日','Day 1'])assert.equal(itinerary.dayIndex(label,r),1,label);
  assert.equal(itinerary.dayIndex('第二十八天',r),28);assert.equal(itinerary.dayIndex('2026年2月30日',r),null);
  const c=fixture(3);c.startRoute();assert.throws(()=>c.store.record(c.scope,c.packet.taskId,output('05',{days:[{day:1,date:'2026-11-21',events:[],note:'错误日期'}]})),e=>e.code==='MODEL_SCHEMA_INVALID');c.close();
});

test('重试耗尽为明确终态，迟到的合法或重复错误回包不能重新推进',()=>{
  const c=fixture(3);c.startRoute();const id=c.packet.taskId,good=output('05',c.dayBatch());
  for(let i=0;i<3;i++)c.packet=c.store.retryTask(c.scope,id,'合成错误');
  assert.equal(c.store.db.prepare('SELECT status FROM tasks WHERE task_id=?').get(id).status,'failed');
  const late=c.store.record(c.scope,id,good),duplicate=c.store.retryTask(c.scope,id,'重复错误');
  assert.equal(late.status,'model_output_error');assert.equal(duplicate.status,'model_output_error');assert.equal(c.state().routeProgress.days.length,0);assert.equal(c.state().artifacts['05'],undefined);c.close();
});

test('只保存回包形状，区分空绑定与截断，不泄露模型正文和签名',()=>{
  assert.equal(shape('').empty,true);const partial=shape('{"role":"05","data":{"days":[');assert.equal(partial.endsClosed,false);assert.ok(partial.openContainers>0);
  const secret='never-echo-test-signature';const s=shape({role:'05',status:'draft',data:{days:[{day:1}],privateText:secret}});
  assert.equal(s.hasRole,true);assert.equal(s.dayCount,1);assert.doesNotMatch(JSON.stringify(s),new RegExp(secret));
});
