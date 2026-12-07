'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs');const {runWeather}=require('./weather-service.cjs');
// Real Store + SQLite, synthetic queryWeather only. No provider/platform calls.
const NOW='2026-11-13T04:00:00.000Z',USAGE={mode:'noncommercial_education',licenseAcknowledged:true};
const LOCATION={id:1,name:'包头',latitude:40.65,longitude:109.83,timezone:'Asia/Shanghai',countryCode:'CN',country:'中国',admin1:'内蒙古自治区',admin2:''};
const AIRPORT={...LOCATION,id:2,name:'包头东河机场',longitude:109.99};
const UNITS={weather_code:'wmo code',temperature_2m_max:'°C',temperature_2m_min:'°C',precipitation_sum:'mm',precipitation_probability_max:'%',wind_speed_10m_max:'m/s'};
const copy=x=>JSON.parse(JSON.stringify(x));
const day=date=>({date,weather_code:2,weatherDescription:'局部多云',temperature_2m_max:10,temperature_2m_min:0,precipitation_sum:1,precipitation_probability_max:30,wind_speed_10m_max:3});
const forecast=(extra={})=>({ok:true,status:'forecast_available',provider:'Open-Meteo',sourceType:'weather_model_forecast',queriedAt:NOW,location:LOCATION,units:UNITS,days:['2026-11-20','2026-11-21','2026-11-22'].map(day),coverage:{forecastWindowStart:'2026-11-13',forecastWindowEnd:'2026-11-28'},sources:[],...extra});
const ambiguous=()=>({ok:false,status:'needs_location',queriedAt:NOW,candidates:[LOCATION,AIRPORT]});
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
function fixture(t,changes={}){
  const store=new Store(':memory:','weather-service-synthetic-000000000000000000');t.after(()=>store.db.close());
  const identity={tenantId:'353067',actorId:'weather-test',conversationId:'synthetic-only'},opened=store.open(identity),scope=opened.scope,calls=[];
  store.patch(scope,{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',tripDays:3,travelTimeIncluded:true,groupSize:20,studyDirection:'实践',...changes},0);
  const row=store.load(scope);row.state.confirmedDestination=true;row.state.awaiting={kind:'daily_review',questions:['原行程问题']};row.state.selectedSpots=['合成馆'];row.state.lastReply='原主行程回复';row.state.routeProgress={days:[{day:1,events:[]}],signature:'synthetic-route'};store.save(scope,row.state,row.revision);
  let next=0;return {store,scope,identity,tripId:opened.snapshot.tripId,token:opened.scopeToken,calls,state:()=>store.snapshot(scope).state,
    async call(extra={}){return runWeather({store,scope,tripId:opened.snapshot.tripId,requestId:'weather-message-'+(++next),usage:USAGE,clock:()=>new Date(NOW),queryWeather:async(q,d)=>{calls.push({query:q,deps:d});return forecast();},...extra});}};
}
function withoutWeather(state){const out=copy(state);delete out.weather;return out;}

test('当前活动日期真实Store两阶段CAS，只写state.weather，不改主需求/日程/awaiting',async t=>{
  const f=fixture(t),before=f.state(),out=await f.call();
  assert.equal(out.status,'forecast_available');assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0].query,{city:'包头',startDate:'2026-11-20',endDate:'2026-11-22'});
  assert.deepEqual(withoutWeather(f.state()),before);assert.equal(f.state().weather.status,'forecast_available');assert.match(out.replyText,/仅当前确认目的地/);assert.match(out.coverageNote,/不代表途中出发城市或多城市/);assert.equal(out.modelCalls,0);
});

test('净研学只缺真实返程时仍可查已明确活动日期，不按净天数猜返程',async t=>{
  const f=fixture(t,{travelTimeIncluded:false,tripDays:2,activityStartDate:'2026年11月21日',activityStartDateExact:'2026-11-21'}),out=await f.call();
  assert.equal(out.status,'forecast_available');assert.equal(f.calls[0].query.startDate,'2026-11-21');assert.equal(f.calls[0].query.endDate,'2026-11-22');assert.equal(f.state().requirements.returnDateExact,undefined);assert.equal(f.state().requirements.travelDateExact,'2026-11-20');
});

test('缺明确年月日或未确认单城时needs_input，不修改awaiting、不补默认日期',async t=>{
  for(const mode of ['relative','unconfirmed','multiple']){
    const f=fixture(t),row=f.store.load(f.scope);
    if(mode==='relative'){row.state.requirements.travelDate='周末';delete row.state.requirements.travelDateExact;}
    if(mode==='unconfirmed')row.state.confirmedDestination=false;
    if(mode==='multiple')row.state.requirements.destination='北京、天津';
    f.store.save(f.scope,row.state,row.revision);const before=f.state(),out=await f.call();
    assert.equal(out.status,'needs_input',mode);assert.ok(out.questions.length);assert.equal(f.calls.length,0);assert.deepEqual(f.state(),before);
  }
});

test('模型指定其他城市、范围外日期、非法ID或原始候选不能覆盖当前目的地',async t=>{
  const f=fixture(t),before=f.state();
  for(const extra of [{city:'大连'},{startDate:'2026-11-19'},{endDate:'2026-11-23'},{startDate:'周末'},{locationId:999,candidates:[{id:999,name:'大连',latitude:0,longitude:0}]},{locationId:null}]){
    const out=await f.call(extra);assert.equal(out.status,'needs_input');assert.equal(f.calls.length,0);assert.deepEqual(f.state(),before);
  }
});

test('明确范围内单日可查但仅用canonical城市，不能扩展到额外停留或途中城市',async t=>{
  const f=fixture(t),out=await f.call({city:'包头市',startDate:'2026-11-21',endDate:'2026-11-21'});
  assert.equal(out.status,'forecast_available');assert.deepEqual(f.calls[0].query,{city:'包头',startDate:'2026-11-21',endDate:'2026-11-21'});assert.deepEqual(out.weather.result.days.map(x=>x.date),['2026-11-21']);
});

test('真实候选保存后等待ID，选择后只传保存的ID而不采外部坐标',async t=>{
  const f=fixture(t),queries=[],queryWeather=async q=>{queries.push(q);return q.locationId?forecast({location:AIRPORT}):ambiguous();};
  const first=await f.call({queryWeather});assert.equal(first.status,'needs_location');assert.equal(f.state().weather.selectedLocationId,null);assert.equal(f.state().weather.candidates.length,2);assert.equal(queries.length,1);
  const before=f.state(),invalid=await f.call({locationId:99,queryWeather});assert.equal(invalid.status,'needs_input');assert.deepEqual(f.state(),before);assert.equal(queries.length,1);
  const selected=await f.call({locationId:2,latitude:0,longitude:0,queryWeather});assert.equal(selected.status,'forecast_available');assert.equal(queries[1].locationId,2);assert.equal(queries[1].latitude,undefined);assert.equal(queries[1].longitude,undefined);assert.equal(f.state().weather.locationSelection.source,'user_selected_geocoding_candidate');
});

test('缺许可配置保持pending且不调用天气依赖，也不吞原主控问题',async t=>{
  const f=fixture(t),before=f.state(),out=await f.call({usage:undefined});assert.equal(out.status,'pending');assert.equal(out.weather.pendingReason,'usage_configuration_required');assert.equal(f.calls.length,0);assert.deepEqual(withoutWeather(f.state()),before);assert.match(out.replyText,/未发送天气请求/);
});

test('异步查询期间条件修改时，迟到天气不覆盖新城市日期或主行程',async t=>{
  const f=fixture(t),wait=deferred(),started=deferred(),running=f.call({queryWeather:async()=>{started.resolve();return wait.promise;}});await started.promise;
  const row=f.store.load(f.scope);f.store.patch(f.scope,{destination:'大连',travelDate:'2026年11月23日',travelDateExact:'2026-11-23'},row.revision);const changed=f.state();
  wait.resolve(forecast());const out=await running;assert.equal(out.status,'stale');assert.deepEqual(f.state(),changed);assert.equal(f.state().weather.status,'running');
});

test('即便外部错误地未增加conditionRevision，canonical城市日期变化仍拒绝旧回包',async t=>{
  const f=fixture(t),wait=deferred(),started=deferred(),running=f.call({queryWeather:async()=>{started.resolve();return wait.promise;}});await started.promise;
  const row=f.store.load(f.scope);row.state.requirements.destination='大连';f.store.save(f.scope,row.state,row.revision);const changed=f.state();
  wait.resolve(forecast());assert.equal((await running).status,'stale');assert.deepEqual(f.state(),changed);
});

test('新行程不接收旧天气响应，也不会在天气服务自动open另一个会话',async t=>{
  const f=fixture(t),wait=deferred(),started=deferred(),running=f.call({queryWeather:async()=>{started.resolve();return wait.promise;}});await started.promise;
  const next=f.store.begin(f.identity,'我们想组织一次师生研学','new-trip',{entryMode:'start'});assert.notEqual(next.tripId,f.tripId);
  wait.resolve(forecast());assert.equal((await running).status,'stale');assert.equal(f.state().weather,undefined);
  const count=f.store.db.prepare('SELECT count(*) AS n FROM sessions').get().n,out=await f.call({scope:'unknown-synthetic-scope'});assert.equal(out.status,'needs_input');assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM sessions').get().n,count);
});

test('同requestId并发只执行一次，同ID重放复用结果，不同天气参数报冲突',async t=>{
  const f=fixture(t),wait=deferred(),started=deferred();let calls=0;const args={requestId:'same-weather-id',queryWeather:async()=>{calls++;started.resolve();return wait.promise;}};
  const running=f.call(args);await started.promise;assert.equal((await f.call(args)).status,'in_progress');assert.equal(calls,1);
  wait.resolve(forecast());assert.equal((await running).status,'forecast_available');assert.equal((await f.call(args)).status,'forecast_available');assert.equal(calls,1);
  assert.equal((await f.call({...args,startDate:'2026-11-21'})).status,'conflict');assert.equal(calls,1);
});

test('相同条件的新天气job覆盖旧job后，旧响应不写最新天气',async t=>{
  const f=fixture(t),wait=deferred(),started=deferred(),first=f.call({requestId:'old-weather',queryWeather:async()=>{started.resolve();return wait.promise;}});await started.promise;
  const latest=await f.call({requestId:'new-weather',queryWeather:async()=>forecast({days:[{...day('2026-11-20'),temperature_2m_max:12}]})});assert.equal(latest.status,'partial');const before=f.state();wait.resolve(forecast());assert.equal((await first).status,'stale');assert.deepEqual(f.state(),before);assert.equal(f.state().weather.binding.requestId,'new-weather');
});

test('查询期间其他状态保存不丢失，结果事务读取最新row而非回写旧完整snapshot',async t=>{
  const f=fixture(t),out=await f.call({queryWeather:async()=>{const row=f.store.load(f.scope);row.state.lastReply='查询期间主控新回复';row.state.awaiting={kind:'transport',questions:['新的交通确认']};f.store.save(f.scope,row.state,row.revision);return forecast();}});
  assert.equal(out.status,'forecast_available');assert.equal(f.state().lastReply,'查询期间主控新回复');assert.equal(f.state().awaiting.kind,'transport');
});

test('flow结束检查后、service提交前发生变化仍被最终Store事务CAS拦截',async t=>{
  const f=fixture(t);let ticks=0;
  const out=await f.call({clock:()=>{ticks++;if(ticks===2){const row=f.store.load(f.scope);row.state.conditionRevision++;row.state.requirements.destination='大连';f.store.save(f.scope,row.state,row.revision);}return new Date(NOW);}});
  assert.equal(out.status,'stale');assert.equal(f.state().requirements.destination,'大连');assert.equal(f.state().weather.status,'running');
});

test('不同会话的tripId或候选ID不能借scope串读，返回不带目标会话内容',async t=>{
  const f=fixture(t),other=f.store.open({...f.identity,conversationId:'other-synthetic-conversation'}),before=f.store.snapshot(other.scope);
  const out=await f.call({scope:other.scope,locationId:2,tripId:f.tripId});assert.equal(out.status,'stale');assert.equal(f.calls.length,0);assert.deepEqual(f.store.snapshot(other.scope),before);assert.doesNotMatch(JSON.stringify(out),/呼和浩特|包头/);
});

test('API只返回安全业务天气，不含身份、scope/token、任务绑定或错误中的密钥',async t=>{
  const f=fixture(t),out=await f.call({requestId:'INTERNAL_REQUEST_ID',identity:{actorId:'PRIVATE_ACTOR'},scopeToken:f.token,queryWeather:async()=>forecast({scopeToken:'PRIVATE_PROVIDER_TOKEN',apiKey:'PRIVATE_PROVIDER_KEY'})});
  const shown=JSON.stringify(out);for(const value of [f.scope,f.token,'PRIVATE_ACTOR','PRIVATE_PROVIDER_TOKEN','PRIVATE_PROVIDER_KEY','INTERNAL_REQUEST_ID','scopeToken','jobId','queryFingerprint','serviceRequestFingerprint','candidateFingerprint'])assert.ok(!shown.includes(value),value);
  assert.equal(out.weather.result.officialAlerts.status,'not_queried');assert.equal(out.weather.result.officialAlerts.items,null);
});

test('供应方失败保持pending，28天只展示实际日期缺口，不升级为完整天气',async t=>{
  const f=fixture(t),failed=await f.call({queryWeather:async()=>{throw Error('SYNTHETIC_PRIVATE_ERROR');}});assert.equal(failed.status,'pending');assert.doesNotMatch(JSON.stringify(failed),/SYNTHETIC_PRIVATE_ERROR/);
  const row=f.store.load(f.scope);f.store.patch(f.scope,{tripDays:28},row.revision);
  const out=await f.call();assert.equal(out.status,'partial');assert.equal(out.weather.result.days.length,3);assert.equal(out.weather.result.coverage.requestedDayCount,28);assert.ok(out.weather.result.coverage.pendingRanges.length);assert.equal(out.weather.result.coverage.complete,false);
});
