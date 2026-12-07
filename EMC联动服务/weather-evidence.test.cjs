'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs'),{runWeather}=require('./weather-service.cjs'),{projectWeather,reviewWeather}=require('./weather-evidence.cjs');
const NOW='2026-11-13T04:00:00.000Z',USAGE={mode:'noncommercial_education',licenseAcknowledged:true};
const LOCATION={id:1,name:'包头',latitude:40.65,longitude:109.83,timezone:'Asia/Shanghai',countryCode:'CN',country:'中国',admin1:'内蒙古自治区',admin2:''};
const UNITS={weather_code:'wmo code',temperature_2m_max:'°C',temperature_2m_min:'°C',precipitation_sum:'mm',precipitation_probability_max:'%',wind_speed_10m_max:'m/s'};
const day=date=>({date,weather_code:2,weatherDescription:'局部多云',temperature_2m_max:10,temperature_2m_min:0,precipitation_sum:1,precipitation_probability_max:30,wind_speed_10m_max:3});
const forecast=(extra={})=>({ok:true,status:'forecast_available',provider:'Open-Meteo',sourceType:'weather_model_forecast',queriedAt:NOW,location:LOCATION,units:UNITS,days:['2026-11-20','2026-11-21','2026-11-22'].map(day),coverage:{forecastWindowStart:'2026-11-13',forecastWindowEnd:'2026-11-28'},sources:[{kind:'forecast',url:'https://api.open-meteo.com/v1/forecast?latitude=40.65',queriedAt:NOW}],...extra});
const copy=x=>JSON.parse(JSON.stringify(x));
function fixture(t){
 const store=new Store(':memory:','weather-evidence-test-synthetic-00000000000000');t.after(()=>store.db.close());const identity={tenantId:'353067',actorId:'weather-evidence-only',conversationId:'synthetic'},opened=store.open(identity),scope=opened.scope;
 store.patch(scope,{departCity:'呼和浩特',destination:'包头',travelDateExact:'2026-11-20',tripDays:3,travelTimeIncluded:true,groupSize:20,planningMode:'draft'},0);const row=store.load(scope);row.state.confirmedDestination=true;row.state.run={id:'weather-evidence-run',requestId:'seed',message:'合成复核场景',cursor:0,started:1};store.save(scope,row.state,row.revision);
 return {store,scope,tripId:opened.snapshot.tripId,state:()=>store.snapshot(scope).state,weather:extra=>runWeather({store,scope,tripId:opened.snapshot.tripId,requestId:'weather-evidence-query',usage:USAGE,clock:()=>new Date(NOW),queryWeather:async()=>forecast(),...extra})};
}

test('服务端授权天气按trip/条件/城市/活动日投影到真实07任务，仍不等于天气可行性通过',async t=>{
 const f=fixture(t);await f.weather();const p=f.store.prepare(f.scope,'07','review-task'),input=JSON.parse(f.store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input);
 assert.equal(input.weather.evidenceStatus,'available');assert.deepEqual(input.weather.days.map(x=>x.date),['2026-11-20','2026-11-21','2026-11-22']);assert.equal(input.weather.queriedAt,NOW);assert.equal(input.weather.officialAlerts.status,'not_queried');assert.match(p.prompt,/weather/);assert.ok(input.weather.pendingChecks.some(x=>/官方预警/.test(x)));
 const shown=JSON.stringify(input.weather);assert.doesNotMatch(shown,/scopeToken|taskContext|jobId|queryFingerprint|serviceRequestFingerprint/);
});
test('07模型把天气写成全部通过也不能删掉控制器的缺失天气与官方预警待核实',t=>{
 const f=fixture(t),p=f.store.prepare(f.scope,'07','no-weather-review');f.store.record(f.scope,p.taskId,{role:'07',status:'ready',reply:'合成模型声称天气通过',questions:[],data:{conflicts:[],pendingChecks:[],weather:{source:'provider_response',status:'passed',officialAlerts:[]}}});
 const review=f.state().artifacts['07'].result.data;assert.ok(review.pendingChecks.some(x=>/天气仍待核实|天气预报/.test(x)));assert.ok(review.pendingChecks.some(x=>/官方预警/.test(x)));assert.equal(review.weather.evidenceStatus,'pending');assert.equal(review.weather.reason,'not_queried');assert.equal(review.weather.officialAlerts.status,'not_queried');assert.equal(review.weather.status,undefined);
});
test('缺trip绑定、异trip、异条件或canonical日期城市变化不借用旧天气',async t=>{
 const f=fixture(t);await f.weather();const s=f.state();assert.equal(projectWeather(s).reason,'trip_binding_unverified');assert.equal(projectWeather(s,{tripId:'other-trip'}).reason,'stale_weather');
 for(const edit of [x=>x.conditionRevision++,x=>{x.requirements.destination='大连';},x=>{x.requirements.travelDateExact='2026-11-21';}]){const changed=copy(s);edit(changed);const out=projectWeather(changed,{tripId:f.tripId});assert.equal(out.evidenceStatus,'pending');assert.equal(out.days.length,0);}
});
test('子日期查询即便自身完整，也不能当成全活动日期天气已齐',async t=>{
 const f=fixture(t);await f.weather({startDate:'2026-11-21',endDate:'2026-11-21'});const out=projectWeather(f.state(),{tripId:f.tripId});
 assert.equal(out.evidenceStatus,'partial');assert.equal(out.days.length,1);assert.equal(out.coverage.requestedDayCount,3);assert.equal(out.coverage.pendingRanges.length,2);assert.ok(out.pendingChecks.some(x=>/仅覆盖部分/.test(x)));
});
test('未配置用途许可时07持有pending依据，不能把零请求当作天气核实成功',async t=>{
 const f=fixture(t);let calls=0;await f.weather({usage:undefined,queryWeather:async()=>{calls++;return forecast();}});const out=projectWeather(f.state(),{tripId:f.tripId});assert.equal(calls,0);assert.equal(out.reason,'usage_configuration_required');assert.equal(out.evidenceStatus,'pending');assert.ok(reviewWeather(f.state(),{tripId:f.tripId}).pendingChecks.length);
});
test('模型产物和伪source没有服务端weather provenance不成为固定天气证据',t=>{
 const f=fixture(t),s=f.state();s.artifacts['07']={result:{data:{weather:{source:'provider_response',...forecast()}}}};assert.equal(projectWeather(s,{tripId:f.tripId}).reason,'not_queried');s.weather={source:'weather_service',result:forecast()};assert.equal(projectWeather(s,{tripId:f.tripId}).reason,'not_queried');
});
test('多城市逐城天气未接齐时首站完整预报仍不表示整程天气通过',async t=>{
 const f=fixture(t);await f.weather();const s=f.state();s.journeyStops=[{source:'user_constraint',city:'包头'},{source:'user_constraint',city:'大同'}];const out=projectWeather(s,{tripId:f.tripId});assert.equal(out.evidenceStatus,'pending');assert.equal(out.reason,'multi_city_weather_unresolved');assert.match(out.pendingChecks[0],/逐城天气尚未接齐/);
});
test('地点候选需用户选择且指纹一致，所选位置被替换时天气不进入07',async t=>{
 const f=fixture(t),ambiguous=await f.weather({queryWeather:async()=>({status:'needs_location',queriedAt:NOW,candidates:[LOCATION,{...LOCATION,id:2,name:'包头机场'}]})});assert.equal(ambiguous.status,'needs_location');assert.equal(projectWeather(f.state(),{tripId:f.tripId}).reason,'location_confirmation_required');
 await f.weather({requestId:'select-location',locationId:1});const s=f.state();assert.equal(projectWeather(s,{tripId:f.tripId}).evidenceStatus,'available');s.weather.candidates[0].latitude=0;assert.equal(projectWeather(s,{tripId:f.tripId}).reason,'location_binding_invalid');
});
test('缺变量保留null，雷暴模式只是需核实风险，不伪造官方预警或自动宣布出行不可行',async t=>{
 const f=fixture(t);await f.weather({queryWeather:async()=>forecast({days:[{...day('2026-11-20'),weather_code:95,weatherDescription:'雷暴',precipitation_sum:null}]})});const out=projectWeather(f.state(),{tripId:f.tripId}),review=reviewWeather(f.state(),{tripId:f.tripId});assert.equal(out.evidenceStatus,'partial');assert.equal(out.days[0].precipitation_sum,null);assert.equal(out.days[0].isOfficialAlert,false);assert.equal(out.officialAlerts.items,null);assert.ok(review.pendingChecks.some(x=>/不是官方预警/.test(x)));assert.deepEqual(review.conflicts,[]);
});
test('坏单位、缺查询时间或重复日期不作为天气证据，原state保持不变',async t=>{
 const f=fixture(t);await f.weather();for(const edit of [x=>{x.weather.result.units.wind_speed_10m_max='km/h';},x=>{x.weather.result.queriedAt=null;},x=>{x.weather.result.days.push(x.weather.result.days[0]);}]){const s=copy(f.state());edit(s);const before=JSON.stringify(s),out=projectWeather(s,{tripId:f.tripId});assert.equal(out.evidenceStatus,'pending');assert.equal(out.days.length,0);assert.equal(JSON.stringify(s),before);}
});
