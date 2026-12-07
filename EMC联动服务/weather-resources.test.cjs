'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {queryWeather,FORECAST_DAYS,DOCUMENTATION}=require('./weather-resources.cjs');

// All weather and geocoding values below are synthetic fixtures. No test sends
// a network request or makes any claim about the actual weather in these cities.
const NOW='2026-11-13T04:00:00.000Z';
const USAGE={mode:'noncommercial_education',licenseAcknowledged:true};
const LOCATION={id:2036892,name:'呼和浩特',latitude:40.81,longitude:111.65,timezone:'Asia/Shanghai',country_code:'CN',country:'中国',admin1:'内蒙古自治区'};
const request=(extra={})=>({city:'呼和浩特',countryCode:'CN',startDate:'2026-11-20',endDate:'2026-11-22',...extra});
const add=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const response=value=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});
function forecast(extra={}){
 const time=Array.from({length:16},(_,i)=>add('2026-11-13',i));
 return {latitude:40.82,longitude:111.66,timezone:'Asia/Shanghai',timezone_abbreviation:'GMT+8',utc_offset_seconds:28800,daily_units:{weather_code:'wmo code',temperature_2m_max:'°C',temperature_2m_min:'°C',precipitation_sum:'mm',precipitation_probability_max:'%',wind_speed_10m_max:'m/s'},daily:{time,weather_code:time.map(()=>2),temperature_2m_max:time.map(()=>10),temperature_2m_min:time.map(()=>0),precipitation_sum:time.map(()=>1),precipitation_probability_max:time.map(()=>40),wind_speed_10m_max:time.map(()=>4)},...extra};
}
function stub({locations=[LOCATION],weather=forecast(),geoResponse,forecastResponse}={}){
 const calls=[];
 return {calls,fetchImpl:async (value,options)=>{
  const url=new URL(value);calls.push({url,options});
  if(url.hostname.includes('geocoding'))return geoResponse?geoResponse(url):response(url.pathname.endsWith('/get')?locations[0]:{results:locations});
  return forecastResponse?forecastResponse(url):response(weather);
 }};
}
const deps=(transport,extra={})=>({fetchImpl:transport.fetchImpl,now:()=>new Date(NOW),usage:USAGE,timeoutMs:500,...extra});

test('缺少明确许可用途、未确认许可或customer缺key时保持pending且不发请求',async()=>{
 for(const usage of [undefined,{mode:'noncommercial_education'},{mode:'commercial_customer',licenseAcknowledged:true},{mode:'commercial_customer',apiKey:'SYNTHETIC_TEST_KEY',licenseAcknowledged:false}]){
  const s=stub(),out=await queryWeather(request(),deps(s,{usage}));assert.equal(out.status,'pending');assert.equal(out.pendingReason,'usage_configuration_required');assert.equal(s.calls.length,0);assert.equal(out.days.length,0);
 }
});
test('显式禁用fetch或传入空请求时保持pending，不悄悄使用全局网络实现',async()=>{
 const off=await queryWeather(request(),{usage:USAGE,fetchImpl:null,now:()=>new Date(NOW)});assert.equal(off.pendingReason,'fetch_unavailable');
 const s=stub(),invalid=await queryWeather(null,deps(s));assert.equal(invalid.pendingReason,'invalid_location_request');assert.equal(s.calls.length,0);
});

test('唯一准确地点用真实来源坐标和IANA时区查询，返回网格坐标、查询时间及逐日有效日期',async()=>{
 const s=stub(),out=await queryWeather(request(),deps(s));assert.equal(out.status,'forecast_available');assert.equal(out.queriedAt,NOW);assert.deepEqual(out.days.map(x=>x.date),['2026-11-20','2026-11-21','2026-11-22']);assert.equal(out.location.latitude,LOCATION.latitude);assert.equal(out.location.coordinateSystem,'WGS84');assert.equal(out.forecastGrid.latitude,40.82);assert.equal(out.forecastGrid.timezone,'Asia/Shanghai');assert.equal(out.forecastGrid.utcOffsetSeconds,28800);assert.equal(out.units.wind_speed_10m_max,'m/s');
 const q=s.calls[1].url;assert.equal(q.searchParams.get('latitude'),String(LOCATION.latitude));assert.equal(q.searchParams.get('timezone'),'Asia/Shanghai');assert.equal(q.searchParams.get('forecast_days'),'16');assert.equal(q.searchParams.get('wind_speed_unit'),'ms');assert.equal(q.searchParams.get('temperature_unit'),'celsius');assert.equal(q.searchParams.get('precipitation_unit'),'mm');assert.equal(s.calls[0].url.searchParams.get('countryCode'),'CN');assert.match(out.attribution,/Open-Meteo.*GeoNames/);
});

test('同名城市或模糊前缀不能按第一条、人口最大者或近似名字自动选点',async()=>{
 for(const locations of [[LOCATION,{...LOCATION,id:2,admin1:'另一省',population:999999999}], [{...LOCATION,name:'呼和浩特东'}]]){
  const s=stub({locations}),out=await queryWeather(request(),deps(s));assert.equal(out.status,'needs_location');assert.equal(out.pendingReason,'location_confirmation_required');assert.equal(out.candidates.length,locations.length);assert.equal(s.calls.length,1);assert.equal(out.days.length,0);
 }
});

test('省区和国家明确时才按它们筛选，错误国家代码不截短成另一个国家',async()=>{
 const s=stub({locations:[LOCATION,{...LOCATION,id:2,admin1:'另一省'}]});const out=await queryWeather(request({admin1:'内蒙古自治区'}),deps(s));assert.equal(out.status,'forecast_available');assert.equal(out.location.admin1,'内蒙古自治区');assert.equal(s.calls[0].url.searchParams.get('name'),'呼和浩特, 内蒙古自治区');
 const invalid=stub(),bad=await queryWeather(request({countryCode:'CHN'}),deps(invalid));assert.equal(bad.pendingReason,'invalid_location_request');assert.equal(invalid.calls.length,0);
});

test('调用方明确确认地点ID后可查询该ID，使用API返回坐标而不是模型/代码猜坐标',async()=>{
 const s=stub(),out=await queryWeather(request({city:'Hohhot',locationId:LOCATION.id}),deps(s));assert.equal(out.status,'forecast_available');assert.equal(out.location.resolution,'explicit_confirmed_id');assert.equal(s.calls[0].url.pathname,'/v1/get');assert.equal(s.calls[0].url.searchParams.get('id'),String(LOCATION.id));assert.equal(s.calls[1].url.searchParams.get('longitude'),String(LOCATION.longitude));
});

test('28天行程只保留当前16日窗口中的真实日期，其余明确待核实，不补或复用天气',async()=>{
 const s=stub(),out=await queryWeather(request({startDate:'2026-11-20',endDate:'2026-12-17'}),deps(s));assert.equal(out.status,'partial');assert.equal(out.days.length,9);assert.equal(out.days.at(-1).date,'2026-11-28');assert.equal(out.coverage.requestedDayCount,28);assert.equal(out.coverage.maximumForecastDays,FORECAST_DAYS);assert.deepEqual(out.coverage.pendingRanges,[{from:'2026-11-29',to:'2026-12-17',reason:'outside_forecast_window'}]);assert.equal(out.coverage.complete,false);assert.equal(s.calls[1].url.searchParams.get('forecast_days'),'16');
});

test('全部日期超出窗口或已过去时不查询天气，不把历史/气候平均当未来预报',async()=>{
 for(const [startDate,endDate,reason]of [['2027-01-01','2027-01-28','outside_forecast_window'],['2026-11-01','2026-11-05','past_dates_not_forecast']]){
  const s=stub(),out=await queryWeather(request({startDate,endDate}),deps(s));assert.equal(out.status,'pending');assert.equal(out.pendingReason,'outside_forecast_window');assert.equal(out.days.length,0);assert.equal(s.calls.length,1);assert.equal(out.coverage.pendingRanges[0].reason,reason);
 }
});

test('预报窗口以实际地点时区的今天为准，不用UTC日期误截当地第一天',async()=>{
 const s=stub(),out=await queryWeather(request({startDate:'2026-11-13',endDate:'2026-11-13'}),deps(s,{now:()=>new Date('2026-11-12T23:30:00.000Z')}));assert.equal(out.status,'forecast_available');assert.equal(out.coverage.forecastWindowStart,'2026-11-13');assert.equal(out.days[0].date,'2026-11-13');
});

test('相对日期、非法日期及逆序范围不自行换算，不发送地理/天气请求',async()=>{
 for(const dates of [{startDate:'周末'},{startDate:'2026-02-30'},{startDate:'2026-11-22',endDate:'2026-11-20'}]){const s=stub(),out=await queryWeather(request(dates),deps(s));assert.equal(out.pendingReason,'travel_dates_required');assert.equal(s.calls.length,0);}
});

test('接口HTTP失败、错误JSON或error对象返回pending，绝不补默认晴天和温度',async()=>{
 const cases=[()=>new Response('服务失败',{status:503}),()=>new Response('not-json'),()=>response({error:true,reason:'synthetic provider error'})];
 for(const geoResponse of cases){const s=stub({geoResponse}),out=await queryWeather(request(),deps(s));assert.equal(out.status,'pending');assert.equal(out.pendingReason,'geocoding_unavailable');assert.equal(out.days.length,0);assert.equal(out.officialAlerts.items,null);}
 const s=stub({forecastResponse:()=>new Response('查询失败',{status:429})}),out=await queryWeather(request(),deps(s));assert.equal(out.pendingReason,'forecast_unavailable');assert.equal(out.errorCode,'WEATHER_HTTP_429');assert.equal(out.days.length,0);assert.ok(out.location);
});

test('声明长度和实际UTF8回包字节均受上限约束，不仅检查字符数',async()=>{
 const declared=stub({geoResponse:()=>new Response('{}',{headers:{'content-length':'99999999'}})}),a=await queryWeather(request(),deps(declared,{maxResponseBytes:1024}));assert.equal(a.errorCode,'WEATHER_RESPONSE_TOO_LARGE');
 const payload={results:[LOCATION],extra:'雪'.repeat(400)};assert.ok(JSON.stringify(payload).length<1024);assert.ok(Buffer.byteLength(JSON.stringify(payload))>1024);const streamed=stub({geoResponse:()=>response(payload)}),b=await queryWeather(request(),deps(streamed,{maxResponseBytes:1024}));assert.equal(b.errorCode,'WEATHER_RESPONSE_TOO_LARGE');assert.equal(b.days.length,0);
});

test('fetch忽略取消或响应流悬停时也受统一超时约束，且不返回旧天气',async()=>{
 const never=async()=>new Promise(()=>{});const a=await queryWeather(request(),{fetchImpl:never,usage:USAGE,now:()=>new Date(NOW),timeoutMs:10});assert.equal(a.errorCode,'WEATHER_TIMEOUT');assert.equal(a.days.length,0);
 const s=stub({geoResponse:()=>new Response(new ReadableStream({pull(){}}))}),b=await queryWeather(request(),deps(s,{timeoutMs:10}));assert.equal(b.errorCode,'WEATHER_TIMEOUT');assert.equal(b.days.length,0);
});

test('天气回包时区、网格地点、计量单位或数组长度不对应时不转述为有效天气',async()=>{
 for(const weather of [{...forecast(),timezone:'Europe/Berlin'},{...forecast(),latitude:0,longitude:0},{...forecast(),daily_units:{...forecast().daily_units,wind_speed_10m_max:'km/h'}},{...forecast(),daily:{...forecast().daily,temperature_2m_max:[20]}}]){
  const s=stub({weather}),out=await queryWeather(request(),deps(s));assert.equal(out.status,'pending');assert.equal(out.pendingReason,'forecast_unavailable');assert.equal(out.days.length,0);
 }
});

test('缺变量保留null和partial，不把缺失降水当0或缺失天气码当晴',async()=>{
 const weather=forecast();weather.daily.weather_code=weather.daily.time.map(()=>null);weather.daily.precipitation_sum=weather.daily.time.map(()=>null);const s=stub({weather}),out=await queryWeather(request(),deps(s));assert.equal(out.status,'partial');assert.equal(out.days[0].weather_code,null);assert.equal(out.days[0].weatherDescription,'天气类型待核实');assert.equal(out.days[0].precipitation_sum,null);assert.ok(out.days[0].missingVariables.includes('weather_code'));assert.equal(out.coverage.variablesComplete,false);assert.equal(out.coverage.complete,false);
});

test('雷暴和冰雹只是模式预报，不冒充气象局预警或“无预警”',async()=>{
 const weather=forecast();weather.daily.weather_code=weather.daily.time.map(()=>97);const s=stub({weather}),out=await queryWeather(request(),deps(s));assert.equal(out.days[0].weatherDescription,'强雷暴');assert.equal(out.days[0].isOfficialAlert,false);assert.equal(out.days[0].officialWarning,undefined);assert.equal(out.officialAlerts.status,'not_queried');assert.equal(out.officialAlerts.items,null);assert.match(out.officialAlerts.note,/不能据此判断有无官方预警/);assert.equal(out.sourceType,'weather_model_forecast');
});

test('customer密钥仅用于官方客户端点内部请求，来源和错误结果均不泄露apikey',async()=>{
 const apiKey='SYNTHETIC_WEATHER_CUSTOMER_KEY_ONLY',usage={mode:'commercial_customer',licenseAcknowledged:true,apiKey};
 const s=stub(),out=await queryWeather(request(),deps(s,{usage}));assert.equal(out.status,'forecast_available');assert.equal(s.calls[0].url.hostname,'customer-geocoding-api.open-meteo.com');assert.equal(s.calls[1].url.hostname,'customer-api.open-meteo.com');assert.ok(s.calls.every(x=>x.url.searchParams.get('apikey')===apiKey));assert.ok(out.sources.every(x=>!new URL(x.url).searchParams.has('apikey')));assert.doesNotMatch(JSON.stringify(out),new RegExp(apiKey));
 const bad=stub({forecastResponse:()=>response({error:true,reason:'bad apikey '+apiKey})}),failed=await queryWeather(request(),deps(bad,{usage}));assert.doesNotMatch(JSON.stringify(failed),new RegExp(apiKey));assert.equal(failed.status,'pending');
});

test('地点缺坐标/时区或同ID数据相矛盾时不自动选择，也不转成默认北京坐标',async()=>{
 for(const locations of [[{...LOCATION,timezone:undefined}],[{...LOCATION,latitude:undefined}],[LOCATION,{...LOCATION,latitude:10}]]){
  const s=stub({locations}),out=await queryWeather(request(),deps(s));assert.equal(out.status,'pending');assert.equal(out.pendingReason,'invalid_geocoding_response');assert.equal(out.days.length,0);assert.equal(s.calls.length,1);
 }
});

test('缺日期或缺数据的日子有明确待核实范围，重复日期不伪装完整覆盖',async()=>{
 const weather=forecast();for(const key of ['time',...Object.keys(weather.daily).filter(k=>k!=='time')])weather.daily[key]=weather.daily[key].filter((_,i)=>i!==8);
 const s=stub({weather}),out=await queryWeather(request(),deps(s));assert.equal(out.status,'partial');assert.ok(out.coverage.pendingRanges.some(x=>x.from==='2026-11-21'&&x.reason==='forecast_not_returned'));
 const duplicate=forecast();duplicate.daily.time[9]=duplicate.daily.time[8];const bad=stub({weather:duplicate}),no=await queryWeather(request(),deps(bad));assert.equal(no.status,'pending');assert.equal(no.errorCode,'WEATHER_DAILY_DATE_INVALID');
});

test('文档来源精确指向官方参数和许可页面，不把公开探测失败当服务已验证',()=>{
 assert.deepEqual(DOCUMENTATION,{forecast:'https://open-meteo.com/en/docs',geocoding:'https://open-meteo.com/en/docs/geocoding-api',terms:'https://open-meteo.com/en/terms'});assert.equal(FORECAST_DAYS,16);
});
