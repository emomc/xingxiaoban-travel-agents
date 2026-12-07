'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {beginWeather,resolveLocation,executeWeather}=require('./weather-flow.cjs');
// Synthetic fixtures only. No test calls a provider, reads credentials or a DB.
const NOW='2026-11-13T04:00:00.000Z',USAGE={mode:'noncommercial_education',licenseAcknowledged:true};
const LOCATION={id:1,name:'呼和浩特',latitude:40.81,longitude:111.65,timezone:'Asia/Shanghai',countryCode:'CN',country:'中国',admin1:'内蒙古自治区',admin2:''};
const OTHER={...LOCATION,id:2,name:'呼和浩特白塔机场',latitude:40.85,longitude:111.82};
const UNITS={weather_code:'wmo code',temperature_2m_max:'°C',temperature_2m_min:'°C',precipitation_sum:'mm',precipitation_probability_max:'%',wind_speed_10m_max:'m/s'};
const copy=x=>JSON.parse(JSON.stringify(x));
const input=(extra={})=>({tripId:'synthetic-trip',conditionRevision:7,requestId:'weather-1',city:'呼和浩特',countryCode:'CN',startDate:'2026-11-20',endDate:'2026-11-22',...extra});
const plus=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const day=date=>({date,weather_code:2,weatherDescription:'局部多云',temperature_2m_min:0,temperature_2m_max:10,precipitation_sum:1,precipitation_probability_max:30,wind_speed_10m_max:3});
function forecast(extra={}){return {ok:true,status:'forecast_available',provider:'Open-Meteo',sourceType:'weather_model_forecast',queriedAt:NOW,location:LOCATION,forecastGrid:{latitude:40.82,longitude:111.66,timezone:'Asia/Shanghai'},units:UNITS,days:['2026-11-20','2026-11-21','2026-11-22'].map(day),coverage:{forecastWindowStart:'2026-11-13',forecastWindowEnd:'2026-11-28',complete:true},sources:[{kind:'forecast',url:'https://api.open-meteo.com/v1/forecast?latitude=40.81&longitude=111.65',queriedAt:NOW}],...extra};}
const ambiguous=()=>({ok:false,status:'needs_location',queriedAt:NOW,candidates:[LOCATION,OTHER],sources:[{kind:'geocoding',url:'https://geocoding-api.open-meteo.com/v1/search?name=Hohhot',queriedAt:NOW}]});
function host(queryWeather=async()=>forecast()){
  let current={tripId:'synthetic-trip',conditionRevision:7,weatherBinding:null},weatherState=null,sequence=0;
  const calls=[],deps={usage:USAGE,clock:()=>new Date(NOW),idFactory:()=>String(++sequence),readCurrent:async()=>copy(current),queryWeather:async(q,d)=>{calls.push({query:q,deps:d});return queryWeather(q,d);}};
  return {calls,deps,get current(){return current;},get weather(){return weatherState;},setCurrent(patch){current={...current,...patch};},
    commit(packet){
      if(!packet.statePatch||packet.binding.tripId!==current.tripId||packet.binding.conditionRevision!==current.conditionRevision)return false;
      if(packet.expectedBinding&&JSON.stringify(packet.expectedBinding)!==JSON.stringify(current.weatherBinding))return false;
      weatherState=copy(packet.statePatch.weather);current.weatherBinding=copy(packet.binding);return true;
    },
    begin(extra={}){const prepared=beginWeather(input(extra),deps);assert.equal(this.commit(prepared),true);return prepared;}
  };
}
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};

test('begin只准备一个城市的白名单patch，主控提交绑定后才执行，不修改输入',()=>{
  const h=host(),raw=input({scopeToken:'SYNTHETIC_PRIVATE',identity:{actorId:'PRIVATE-ACTOR'},latitude:0,longitude:0}),before=JSON.stringify(raw);
  const out=beginWeather(raw,h.deps);assert.equal(out.status,'prepared_only');assert.equal(out.readyToExecute,true);assert.equal(h.calls.length,0);assert.deepEqual(Object.keys(out.statePatch),['weather']);assert.equal(out.statePatch.weather.query.city,'呼和浩特');assert.equal(JSON.stringify(raw),before);
  for(const value of ['SYNTHETIC_PRIVATE','PRIVATE-ACTOR','scopeToken','latitude','longitude'])assert.ok(!JSON.stringify(out).includes(value),value);
});

test('任务尚未提交为最新binding时拒绝执行，不发请求',async()=>{
  const h=host(),prepared=beginWeather(input(),h.deps),out=await executeWeather(prepared.statePatch.weather,h.deps);
  assert.equal(out.status,'stale');assert.equal(out.statePatch,null);assert.equal(h.calls.length,0);
});

test('实际候选快照保存needs_location，不自动选择第一条且没有预报',async()=>{
  const h=host(async()=>ambiguous()),prepared=h.begin(),out=await executeWeather(prepared.statePatch.weather,h.deps);
  assert.equal(out.status,'needs_location');assert.equal(h.calls.length,1);assert.equal(h.calls[0].query.locationId,undefined);
  const state=out.statePatch.weather;assert.equal(state.selectedLocationId,null);assert.deepEqual(state.candidates.map(x=>x.id),[1,2]);assert.match(state.candidateFingerprint,/^[0-9a-f]{64}$/);assert.equal(state.result.days.length,0);assert.match(out.replyText,/未自动选择第一条/);assert.equal(h.commit(out),true);
});

test('用户只能选已保存候选ID，resolve准备新job后查询只传ID、不采注入坐标',async()=>{
  const h=host(async q=>q.locationId?forecast({location:OTHER}):ambiguous()),prepared=h.begin(),needs=await executeWeather(prepared.statePatch.weather,h.deps);h.commit(needs);
  assert.throws(()=>resolveLocation({weatherState:h.weather,locationId:999,requestId:'choose-invalid'},h.deps),e=>e.code==='WEATHER_LOCATION_NOT_CANDIDATE');
  assert.throws(()=>resolveLocation({weatherState:h.weather,locationId:'2',requestId:'choose-string'},h.deps),e=>e.code==='WEATHER_LOCATION_NOT_CANDIDATE');
  const selected=resolveLocation({weatherState:h.weather,locationId:2,requestId:'choose-2',latitude:0,longitude:0},h.deps);
  assert.notEqual(selected.binding.jobId,needs.binding.jobId);assert.deepEqual(selected.expectedBinding,needs.binding);assert.equal(h.commit(selected),true);
  const out=await executeWeather(h.weather,h.deps);assert.equal(out.status,'forecast_available');assert.equal(h.calls[1].query.locationId,2);assert.equal(h.calls[1].query.latitude,undefined);assert.equal(h.calls[1].query.longitude,undefined);assert.equal(out.statePatch.weather.result.location.id,2);
});

test('候选坐标、名称或数组被改动但指纹未变时拒绝选择，原快照不变',async()=>{
  const h=host(async()=>ambiguous()),prepared=h.begin(),needs=await executeWeather(prepared.statePatch.weather,h.deps),original=copy(needs.statePatch.weather);
  for(const edit of [s=>{s.candidates[0].latitude=0;},s=>{s.candidates[0].name='另一个城市';},s=>{s.candidates.reverse();}]){
    const changed=copy(original);edit(changed);assert.throws(()=>resolveLocation({weatherState:changed,locationId:1,requestId:'tampered'},h.deps),e=>e.code==='WEATHER_CANDIDATES_CHANGED');
  }
  assert.deepEqual(needs.statePatch.weather,original);
});

test('查询期间新trip、新条件revision或新天气job均让迟到结果作废且不返回patch',async()=>{
  for(const change of ['trip','revision','job']){
    const wait=deferred(),started=deferred(),h=host(async()=>{started.resolve();return wait.promise;}),prepared=h.begin(),running=executeWeather(prepared.statePatch.weather,h.deps);await started.promise;
    if(change==='trip')h.setCurrent({tripId:'new-trip'});
    if(change==='revision')h.setCurrent({conditionRevision:8});
    if(change==='job')h.begin({requestId:'weather-new'});
    wait.resolve(forecast());const out=await running;assert.equal(out.status,'stale',change);assert.equal(out.statePatch,null);assert.equal(h.commit(out),false);
  }
});

test('候选选定后条件变化也不能用旧候选查天气',async()=>{
  const h=host(async()=>ambiguous()),p=h.begin(),out=await executeWeather(p.statePatch.weather,h.deps);h.commit(out);
  const selected=resolveLocation({weatherState:h.weather,locationId:1,requestId:'choose-old'},h.deps);h.setCurrent({conditionRevision:8});assert.equal(h.commit(selected),false);
  const stale=await executeWeather(selected.statePatch.weather,h.deps);assert.equal(stale.status,'stale');assert.equal(h.calls.length,1);
});

test('28天只保存真实返回9天，其余超窗保持未知，不听供应方包装的complete=true',async()=>{
  const h=host(async()=>forecast({status:'partial',days:Array.from({length:9},(_,i)=>day(plus('2026-11-20',i)))})),p=h.begin({endDate:'2026-12-17'}),out=await executeWeather(p.statePatch.weather,h.deps),r=out.statePatch.weather.result;
  assert.equal(out.status,'partial');assert.equal(r.days.length,9);assert.equal(r.days.at(-1).date,'2026-11-28');assert.equal(r.coverage.requestedDayCount,28);assert.deepEqual(r.coverage.pendingRanges,[{from:'2026-11-29',to:'2026-12-17',reason:'outside_forecast_window'}]);assert.equal(r.coverage.complete,false);assert.match(out.replyText,/实际返回9\/28天/);
});

test('缺日期和缺变量保持partial/null，实际返回范围之外的行不被复制进来',async()=>{
  const a=day('2026-11-20');a.temperature_2m_min=null;
  const h=host(async()=>forecast({days:[day('2026-11-19'),a,day('2026-11-22'),day('2026-11-29')]})),p=h.begin(),out=await executeWeather(p.statePatch.weather,h.deps),r=out.statePatch.weather.result;
  assert.equal(out.status,'partial');assert.deepEqual(r.days.map(d=>d.date),['2026-11-20','2026-11-22']);assert.equal(r.days[0].temperature_2m_min,null);assert.ok(r.days[0].missingVariables.includes('temperature_2m_min'));assert.deepEqual(r.coverage.pendingRanges,[{from:'2026-11-21',to:'2026-11-21',reason:'forecast_not_returned'}]);assert.equal(r.coverage.variablesComplete,false);
});

test('未显式配置许可、未确认许可或customer缺key时不调用任何天气依赖',async()=>{
  for(const usage of [undefined,{}, {mode:'noncommercial_education'}, {mode:'commercial_customer',licenseAcknowledged:true}]){
    const h=host(),p=h.begin(),out=await executeWeather(p.statePatch.weather,{...h.deps,usage});
    assert.equal(out.status,'pending');assert.equal(out.statePatch.weather.pendingReason,'usage_configuration_required');assert.equal(h.calls.length,0);assert.match(out.replyText,/未发送天气请求/);
  }
});

test('缺明确城市、相对日期、日期逆序或多城市时仅返回待补信息，不发请求',()=>{
  for(const extra of [{city:''},{startDate:'周末'},{startDate:'2026-11-23',endDate:'2026-11-20'},{cities:['呼和浩特','包头']},{city:['呼和浩特','包头']},{locationId:1}]){
    const h=host(),p=h.begin(extra);assert.equal(p.status,'pending');assert.equal(p.readyToExecute,false);assert.equal(h.calls.length,0);assert.equal(p.statePatch.weather.result.days.length,0);
  }
});

test('依赖异常或超时均降级pending，私有错误文案不进入state或展示',async()=>{
  for(const queryWeather of [async()=>{throw Error('PRIVATE_PROVIDER_KEY=synthetic-secret');},async()=>new Promise(()=>{})]){
    const h=host(queryWeather),p=h.begin(),out=await executeWeather(p.statePatch.weather,{...h.deps,timeoutMs:10});
    assert.equal(out.status,'pending');assert.equal(out.statePatch.weather.result.days.length,0);assert.doesNotMatch(JSON.stringify(out),/PRIVATE_PROVIDER_KEY|synthetic-secret/);
  }
});

test('气象模式结果永不冒充官方预警，来源查询时间保留，不伪称预报发布时间',async()=>{
  const h=host(async()=>forecast({officialAlerts:{status:'issued',items:[{text:'FAKE-OFFICIAL-ALERT'}]},days:[{...day('2026-11-20'),weather_code:95,weatherDescription:'雷暴',isOfficialAlert:true}]})),p=h.begin(),out=await executeWeather(p.statePatch.weather,h.deps),r=out.statePatch.weather.result;
  assert.equal(r.officialAlerts.status,'not_queried');assert.equal(r.officialAlerts.items,null);assert.equal(r.days[0].isOfficialAlert,false);assert.equal(r.queriedAt,NOW);assert.equal(r.publishedAt,undefined);assert.doesNotMatch(JSON.stringify(out),/FAKE-OFFICIAL-ALERT/);assert.match(out.replyText,/官方预警尚未查询/);
});

test('只保留业务白名单，来源URL脱敏，不回传凭据、原始state或注入位置',async()=>{
  const secret='SYNTHETIC_CUSTOMER_KEY_ONLY',h=host(async()=>forecast({apiKey:secret,scopeToken:'PRIVATE_SCOPE',rawState:{identity:'PRIVATE_ID'},sources:[{kind:'forecast',url:'https://customer-api.open-meteo.com/v1/forecast?apikey='+secret+'&latitude=40.81',queriedAt:NOW},{kind:'forecast',url:'https://unknown.invalid/weather?token=PRIVATE',queriedAt:NOW}]})),p=h.begin();
  const state=copy(p.statePatch.weather);state.binding.scopeToken='EXTRA_BINDING_SECRET';state.query.secret='EXTRA_QUERY_SECRET';state.candidates=[{secret:'EXTRA_CANDIDATE_SECRET'}];state.locationSelection={secret:'EXTRA_SELECTION_SECRET'};
  const out=await executeWeather(state,{...h.deps,usage:{mode:'commercial_customer',licenseAcknowledged:true,apiKey:secret}}),shown=JSON.stringify(out);
  for(const value of [secret,'PRIVATE_SCOPE','PRIVATE_ID','EXTRA_BINDING_SECRET','EXTRA_QUERY_SECRET','EXTRA_CANDIDATE_SECRET','EXTRA_SELECTION_SECRET','unknown.invalid'])assert.ok(!shown.includes(value),value);
  assert.deepEqual(Object.keys(out.statePatch),['weather']);assert.equal(out.statePatch.weather.result.sources.length,1);assert.ok(!new URL(out.statePatch.weather.result.sources[0].url).searchParams.has('apikey'));
});

test('返回最终patch后主控仍需原子CAS，提交前revision变化必须拒绝保存',async()=>{
  const h=host(),p=h.begin(),out=await executeWeather(p.statePatch.weather,h.deps);assert.equal(out.status,'forecast_available');
  h.setCurrent({conditionRevision:8});assert.equal(h.commit(out),false);assert.equal(h.weather.status,'running');
});

test('没有readCurrent或读取失败时fail closed，不能无绑定执行或接受结果',async()=>{
  const h=host(),p=h.begin();for(const readCurrent of [undefined,async()=>{throw Error('PRIVATE_STORAGE_FAILURE');}]){
    const out=await executeWeather(p.statePatch.weather,{...h.deps,readCurrent});assert.equal(out.status,'stale');assert.equal(out.statePatch,null);
  }assert.equal(h.calls.length,0);
});

test('选定的地点ID与实际返回位置不符或其他城市预报不能冒充当前城市',async()=>{
  const h=host(async()=>forecast({location:{...LOCATION,name:'包头',id:999}})),p=h.begin(),out=await executeWeather(p.statePatch.weather,h.deps);
  assert.equal(out.status,'pending');assert.equal(out.statePatch.weather.result.days.length,0);
});
