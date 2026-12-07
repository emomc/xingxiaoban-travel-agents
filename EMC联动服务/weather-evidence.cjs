'use strict';
// Only controller-owned state.weather is projected. Model role outputs, quoted
// JSON, source flags and booking metadata are never weather evidence sources.
const {createHash}=require('node:crypto');
const {journeyWindow}=require('./itinerary.cjs');
const {DOCUMENTATION,ATTRIBUTION}=require('./weather-resources.cjs');
const {journeyWeatherContexts}=require('./journey-weather.cjs');
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const clean=(x,max=120)=>typeof x==='string'?x.replace(/[\u0000-\u001f<>]/g,' ').trim().slice(0,max):'';
const sameCity=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.trim().replace(/市$/,'')===b.trim().replace(/市$/,'');
const plus=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const ALERT='气象部门官方预警尚未查询，不能据此判断有无官方预警；出发前仍需核实。';
const FIELDS=['weather_code','temperature_2m_max','temperature_2m_min','precipitation_sum','precipitation_probability_max','wind_speed_10m_max'];
const UNITS={weather_code:'wmo code',temperature_2m_max:'°C',temperature_2m_min:'°C',precipitation_sum:'mm',precipitation_probability_max:'%',wind_speed_10m_max:'m/s'};
function exactDate(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value?value:null;}
function candidate(raw){
  if(!object(raw)||!Number.isSafeInteger(raw.id)||raw.id<1||!clean(raw.name)||typeof raw.latitude!=='number'||!Number.isFinite(raw.latitude)||Math.abs(raw.latitude)>90||typeof raw.longitude!=='number'||!Number.isFinite(raw.longitude)||Math.abs(raw.longitude)>180||typeof raw.timezone!=='string'||raw.timezone.length>80)return null;
  try{new Intl.DateTimeFormat('en',{timeZone:raw.timezone});}catch{return null;}
  return {id:raw.id,name:clean(raw.name),latitude:raw.latitude,longitude:raw.longitude,timezone:raw.timezone,countryCode:clean(raw.countryCode,2),country:clean(raw.country),admin1:clean(raw.admin1),admin2:clean(raw.admin2),coordinateSystem:'WGS84',coordinateSource:'Open-Meteo geocoding / GeoNames'};
}
function gaps(from,to,dates){const out=[];let at=from;for(const date of dates){if(at<date)out.push({from:at,to:plus(date,-1),reason:'weather_not_returned'});at=plus(date,1);}if(at<=to)out.push({from:at,to,reason:'weather_not_returned'});return out;}
function publicSources(rows){return (Array.isArray(rows)?rows:[]).slice(0,4).flatMap(row=>{if(!object(row)||!['geocoding','forecast'].includes(row.kind)||typeof row.url!=='string')return [];try{const url=new URL(row.url);if(url.protocol!=='https:'||!['api.open-meteo.com','geocoding-api.open-meteo.com','customer-api.open-meteo.com','customer-geocoding-api.open-meteo.com'].includes(url.hostname)||url.username||url.password)return [];for(const k of [...url.searchParams.keys()])if(/key|token|auth|secret|cookie|password/i.test(k))url.searchParams.delete(k);url.hash='';const at=new Date(row.queriedAt);return Number.isFinite(at.getTime())?[{kind:row.kind,url:url.toString(),queriedAt:at.toISOString()}]:[];}catch{return [];}});}
function projectSingleWeather(state={},options={},context=null){
  const r=state.requirements||{},window=journeyWindow(r),from=exactDate(context?context.startDate:window.activityStartDate),to=exactDate(context?context.endDate:window.activityEndDate),weather=context?state.weather?.mode==='journey'?state.weather.stops?.[context.stopId]:null:state.weather?.mode==='journey'?null:state.weather;
  const out={evidenceStatus:'pending',reason:'not_queried',sourceType:'weather_model_forecast',provider:'Open-Meteo',city:clean(context?context.city:r.destination,80),...(context?{stopId:context.stopId,stopOrder:context.stopOrder}:{}),activityStartDate:from,activityEndDate:to,days:[],coverage:null,location:null,queriedAt:null,officialAlerts:{status:'not_queried',source:null,items:null,note:ALERT},sources:[],documentation:{...DOCUMENTATION},attribution:ATTRIBUTION,pendingChecks:[]};
  const pending=(reason,message)=>({...out,reason,pendingChecks:[message,ALERT]});
  if(context?.reason)return pending(context.reason,'本站城市或活动日期未明确或存在冲突，未借用其他站或交通查询日期，天气仍待核实。');
  if(!context&&(state.confirmedDestination!==true||!out.city||/[、,，;；|/\\\r\n]/.test(out.city)))return pending('single_destination_unconfirmed','天气尚未对应一座用户确认的目的地；不能用首站天气代表多城市全程。');
  if(!from||!to||!context&&window.conflicts?.length)return pending('activity_dates_unresolved','目的地活动日期未明确或有冲突，天气未完成核实。');
  if(typeof options.tripId!=='string'||!options.tripId)return pending('trip_binding_unverified','天气证据缺少当前行程绑定，未作为本次复核依据。');
  if(!object(weather)||weather.provenance?.kind!=='weather_service')return pending('not_queried','尚无本会话服务端取得的当前目的地天气预报，天气仍待核实。');
  const b=weather.binding,q=weather.query,c=weather.canonicalContext;
  if(context&&(c?.mode!=='journey'||c.stopId!==context.stopId||c.stopSignature!==context.stopSignature))return pending('stale_weather','天气对应的本站城市、活动日期或站点签名已变化，旧预报未作为当前依据。');
  if(!object(b)||b.tripId!==options.tripId||b.conditionRevision!==state.conditionRevision||!object(q)||!sameCity(q.city,out.city)||!exactDate(q.startDate)||!exactDate(q.endDate)||q.startDate<from||q.endDate>to||q.startDate>q.endDate||!object(c)||!sameCity(c.city,out.city)||c.startDate!==from||c.endDate!==to)return pending('stale_weather','天气对应的行程、条件版本、城市或活动日期已变化，旧预报未作为当前依据。');
  const expected=hash({query:q,selectedLocationId:weather.selectedLocationId??null,candidateFingerprint:weather.selectedLocationId?weather.candidateFingerprint??null:null});
  if(b.queryFingerprint!==expected)return pending('invalid_weather_binding','天气查询条件与已保存任务绑定不一致，仍待核实。');
  if(weather.status==='needs_location')return pending('location_confirmation_required','天气地点仍需用户确认真实地理候选，尚未取得该城市预报。');
  if(!['forecast_available','partial'].includes(weather.status))return pending(weather.pendingReason==='usage_configuration_required'?'usage_configuration_required':'weather_unavailable',weather.pendingReason==='usage_configuration_required'?'天气来源许可用途尚未配置，未发送天气请求；天气不能算核实通过。':'天气查询未取得可用结果，不能将缺失天气认定为可行。');
  const result=weather.result,location=candidate(result?.location);
  if(!object(result)||result.provider!=='Open-Meteo'||result.sourceType!=='weather_model_forecast'||!location||!Array.isArray(result.days)||result.days.length>16||!object(result.units)||!FIELDS.every(key=>result.units[key]===UNITS[key]))return pending('invalid_weather_result','天气来源、位置、计量单位或逐日数据无法验证，仍待核实。');
  if(weather.selectedLocationId){
    const candidates=(weather.candidates||[]).map(candidate);
    if(!Number.isSafeInteger(weather.selectedLocationId)||location.id!==weather.selectedLocationId||weather.locationSelection?.source!=='user_selected_geocoding_candidate'||weather.locationSelection.locationId!==weather.selectedLocationId||candidates.some(x=>!x)||hash(candidates)!==weather.candidateFingerprint||!candidates.some(x=>x.id===weather.selectedLocationId))return pending('location_binding_invalid','天气位置未对应本次用户确认的真实候选，未作为当前依据。');
  }else if(!sameCity(location.name,out.city))return pending('location_binding_invalid','天气位置与当前目的地不一致，未借用其他城市天气。');
  const at=new Date(result.queriedAt);
  if(!Number.isFinite(at.getTime())||typeof result.queriedAt!=='string')return pending('weather_query_time_missing','天气缺少实际查询时间，来源时效仍待核实。');
  const seen=new Set(),days=[];
  for(const raw of result.days){
    const date=exactDate(raw?.date);if(!date||seen.has(date))return pending('invalid_weather_days','天气日期数据重复或无效，仍待核实。');seen.add(date);
    if(date<q.startDate||date>q.endDate||date<from||date>to)continue;
    const row={date},missing=[];
    for(const key of FIELDS){const value=raw[key];let valid=typeof value==='number'&&Number.isFinite(value);if(key==='weather_code')valid=valid&&Number.isInteger(value)&&value>=0&&value<=99;if(key==='precipitation_probability_max')valid=valid&&value>=0&&value<=100;if(key==='precipitation_sum'||key==='wind_speed_10m_max')valid=valid&&value>=0;if(key==='temperature_2m_max'||key==='temperature_2m_min')valid=valid&&value>=-100&&value<=80;row[key]=valid?value:null;if(!valid)missing.push(key);}
    if(FIELDS.every(key=>row[key]===null))continue;
    row.weatherDescription=/预警|气象局/.test(String(raw.weatherDescription||''))?'天气类型待核实':clean(raw.weatherDescription,80)||'天气类型待核实';row.missingVariables=missing;row.isOfficialAlert=false;days.push(row);
  }
  days.sort((a,b)=>a.date.localeCompare(b.date));if(!days.length)return pending('weather_not_returned','供应方未返回本次活动日期的有效天气，不能算核实通过。');
  out.days=days;out.location=location;out.queriedAt=at.toISOString();out.sources=publicSources(result.sources);out.units={...UNITS};
  const missing=gaps(from,to,days.map(x=>x.date)),variablesComplete=days.every(x=>!x.missingVariables.length);
  out.coverage={activityStartDate:from,activityEndDate:to,requestedDayCount:Math.round((Date.parse(to)-Date.parse(from))/86400000)+1,coveredDates:days.map(x=>x.date),pendingRanges:missing,variablesComplete,complete:missing.length===0&&variablesComplete};
  out.evidenceStatus=out.coverage.complete?'available':'partial';out.reason=out.coverage.complete?'forecast_only':'incomplete_activity_coverage';
  if(missing.length)out.pendingChecks.push('天气仅覆盖部分目的地活动日期，未覆盖的日期保持未知：'+missing.map(x=>x.from===x.to?x.from:x.from+'至'+x.to).join('、')+'。');
  if(!variablesComplete)out.pendingChecks.push('天气预报存在缺失变量，不能把缺温度、降水或风速当作正常值。');
  if(days.some(x=>[95,96,97,99].includes(x.weather_code)))out.pendingChecks.push('部分日期模式预报为雷暴或冰雹类型，需结合实际活动、场馆通知和官方信息核实调整；这不是官方预警。');
  out.pendingChecks.push('当前仅为城市网格天气模式预报，不能替代具体场馆或山区天气及出发前复核。',ALERT);
  return out;
}
function projectWeather(state={},options={}){
  const journey=journeyWeatherContexts(state);if(!journey.active)return projectSingleWeather(state,options);
  const stops=journey.contexts.map(c=>projectSingleWeather(state,options,c)),unallocated=journey.unallocatedDayIndexes||[],complete=stops.length>0&&!unallocated.length&&stops.every(c=>c.evidenceStatus==='available'),some=stops.some(c=>['available','partial'].includes(c.evidenceStatus)),sources=[...new Map(stops.flatMap(c=>c.sources).map(s=>[s.kind+'|'+s.url,s])).values()],times=stops.map(c=>c.queriedAt).filter(Boolean).sort();
  const pendingChecks=stops.flatMap(c=>c.pendingChecks.map(x=>`第${c.stopOrder}站${c.city||'城市待明确'}：${x}`));
  if(unallocated.length)pendingChecks.push(`全程第${unallocated.join('、')}天尚未分配明确的活动城市和日期，未借用任一站天气补齐；天气仍待核实。`);
  const valid=journey.contexts.some(c=>!c.reason);if(!valid)pendingChecks.unshift('多城市逐城天气尚未接齐；各站城市或活动日期未明确，不能把首站天气代表全程。');
  return {mode:'journey',evidenceStatus:complete?'available':some?'partial':'pending',reason:complete?'journey_forecast_only':valid?'journey_weather_incomplete':'multi_city_weather_unresolved',sourceType:'weather_model_forecast',provider:'Open-Meteo',city:null,days:[],stops,coverage:{scope:'confirmed_stop_activity_dates',stopCount:stops.length,fullyCoveredStopCount:stops.filter(c=>c.evidenceStatus==='available').length,partiallyCoveredStopCount:stops.filter(c=>c.evidenceStatus==='partial').length,unresolvedStopIds:stops.filter(c=>!['available','partial'].includes(c.evidenceStatus)).map(c=>c.stopId),unallocatedDayIndexes:unallocated,complete},queriedAt:times.at(-1)||null,officialAlerts:{status:'not_queried',source:null,items:null,note:ALERT},sources,documentation:{...DOCUMENTATION},attribution:ATTRIBUTION,pendingChecks:[...new Set(pendingChecks)]};
}
function reviewWeather(state,options={}){const weather=projectWeather(state,options);return {evidenceStatus:weather.evidenceStatus,pendingChecks:[...weather.pendingChecks],conflicts:[]};}
module.exports={projectWeather,reviewWeather};
