'use strict';
// Pure state proposals around a read-only provider call. The host must reserve
// statePatch.weather atomically, then call executeWeather, then compare-and-save
// its final patch against binding. No Store import, state mutation or I/O here.
const {createHash,randomUUID}=require('node:crypto');
const provider=require('./weather-resources.cjs');
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const clone=x=>JSON.parse(JSON.stringify(x));
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const label=(x,max=100)=>typeof x==='string'?x.replace(/[\u0000-\u001f\u007f<>]/g,' ').trim().slice(0,max):'';
const sameName=(a,b)=>label(a).normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().replace(/市$/,'')===label(b).normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().replace(/市$/,'');
const FIELDS=['weather_code','temperature_2m_max','temperature_2m_min','precipitation_sum','precipitation_probability_max','wind_speed_10m_max'];
const UNITS={weather_code:'wmo code',temperature_2m_max:'°C',temperature_2m_min:'°C',precipitation_sum:'mm',precipitation_probability_max:'%',wind_speed_10m_max:'m/s'};
const ALERTS=Object.freeze({status:'not_queried',source:null,items:null,note:'未查询气象部门官方预警，不能据此判断有无官方预警。'});
function fail(code,message){const error=new TypeError(message);error.code=code;return error;}
function exactDate(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value?value:null;}
const plus=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
function timestamp(value){if(typeof value!=='string')return null;const date=new Date(value);return Number.isFinite(date.getTime())?date.toISOString():null;}
function time(deps){try{return new Date(typeof deps.clock==='function'?deps.clock():Date.now()).toISOString();}catch{throw fail('WEATHER_CLOCK_INVALID','天气任务需要有效的查询时钟。');}}
function id(value,name){if(typeof value!=='string'||!value.trim()||value.length>200||/[\u0000-\u001f]/.test(value))throw fail('WEATHER_BINDING_INVALID',name+'无效。');return value;}
function zone(value){try{if(typeof value!=='string'||value.length>80)return null;new Intl.DateTimeFormat('en',{timeZone:value});return value;}catch{return null;}}
function queryOf(input){return {city:label(input.city,80),countryCode:typeof input.countryCode==='string'?input.countryCode.trim().toUpperCase():'',admin1:label(input.admin1,80),startDate:exactDate(input.startDate),endDate:exactDate(input.endDate)};}
function queryIssue(input,q){
  if(Array.isArray(input.cities)||Array.isArray(input.city))return 'multiple_cities_require_separate_queries';
  if(typeof input.city!=='string'||input.city.trim().length>80||q.city.length<2||/[\r\n<>]/.test(input.city)||input.countryCode!==undefined&&!/^[A-Z]{2}$/.test(q.countryCode)||input.admin1!==undefined&&(typeof input.admin1!=='string'||input.admin1.trim().length>80||/[\r\n<>]/.test(input.admin1)))return 'explicit_city_required';
  if(!q.startDate||!q.endDate||q.startDate>q.endDate)return 'exact_dates_required';
  if(input.locationId!==undefined)return 'stored_location_selection_required';
  return null;
}
function fingerprint(query,selectedLocationId=null,candidateFingerprint=null){return digest({query,selectedLocationId,candidateFingerprint});}
function binding(input,query,deps,selectedLocationId=null,candidateFingerprint=null){
  const tripId=id(input.tripId,'tripId'),requestId=id(input.requestId,'requestId');
  if(!Number.isSafeInteger(input.conditionRevision)||input.conditionRevision<0)throw fail('WEATHER_BINDING_INVALID','conditionRevision无效。');
  const jobId=id(typeof deps.idFactory==='function'?deps.idFactory():randomUUID(),'jobId');
  return {tripId,conditionRevision:input.conditionRevision,requestId,jobId,queryFingerprint:fingerprint(query,selectedLocationId,candidateFingerprint)};
}
function storedBinding(raw){
  if(!object(raw)||!Number.isSafeInteger(raw.conditionRevision)||raw.conditionRevision<0||typeof raw.queryFingerprint!=='string'||!/^[0-9a-f]{64}$/.test(raw.queryFingerprint))throw fail('WEATHER_BINDING_INVALID','已保存的天气绑定无效。');
  return {tripId:id(raw.tripId,'tripId'),conditionRevision:raw.conditionRevision,requestId:id(raw.requestId,'requestId'),jobId:id(raw.jobId,'jobId'),queryFingerprint:raw.queryFingerprint};
}
function candidate(raw){
  if(!object(raw)||!Number.isSafeInteger(raw.id)||raw.id<1||!label(raw.name)||typeof raw.latitude!=='number'||!Number.isFinite(raw.latitude)||Math.abs(raw.latitude)>90||typeof raw.longitude!=='number'||!Number.isFinite(raw.longitude)||Math.abs(raw.longitude)>180||!zone(raw.timezone))return null;
  return {id:raw.id,name:label(raw.name),latitude:raw.latitude,longitude:raw.longitude,timezone:raw.timezone,countryCode:label(raw.countryCode,2),country:label(raw.country),admin1:label(raw.admin1),admin2:label(raw.admin2),coordinateSystem:'WGS84',coordinateSource:'Open-Meteo geocoding / GeoNames'};
}
function candidatesOf(rows){
  if(!Array.isArray(rows)||!rows.length||rows.length>10)return null;
  const parsed=rows.map(candidate);if(parsed.some(x=>!x)||new Set(parsed.map(x=>x.id)).size!==parsed.length)return null;return parsed;
}
function sourcesOf(rows){
  const hosts=new Set(['open-meteo.com','api.open-meteo.com','geocoding-api.open-meteo.com','customer-api.open-meteo.com','customer-geocoding-api.open-meteo.com']);
  return (Array.isArray(rows)?rows:[]).slice(0,4).flatMap(row=>{
    if(!object(row)||!['geocoding','forecast'].includes(row.kind)||typeof row.url!=='string'||row.url.length>4096||!timestamp(row.queriedAt))return [];
    try{const url=new URL(row.url);if(url.protocol!=='https:'||!hosts.has(url.hostname)||url.username||url.password)return [];for(const key of [...url.searchParams.keys()])if(/key|token|auth|secret|password|cookie/i.test(key))url.searchParams.delete(key);url.hash='';return [{kind:row.kind,url:url.toString(),queriedAt:timestamp(row.queriedAt)}];}catch{return [];}
  });
}
function baseResult(raw){return {provider:'Open-Meteo',sourceType:'weather_model_forecast',queriedAt:timestamp(raw?.queriedAt),days:[],coverage:null,officialAlerts:clone(ALERTS),sources:sourcesOf(raw?.sources),documentation:clone(provider.DOCUMENTATION),attribution:provider.ATTRIBUTION};}
function pendingResult(raw,reason='provider_unavailable'){return {...baseResult(raw),status:'pending',pendingReason:reason};}
function completeCoverage(query,days,raw={}){
  const covered=days.map(x=>x.date).sort(),gaps=[];let cursor=query.startDate;
  for(const date of covered){if(cursor<date)gaps.push({from:cursor,to:plus(date,-1),reason:'forecast_not_returned'});cursor=plus(date,1);}
  if(cursor<=query.endDate)gaps.push({from:cursor,to:query.endDate,reason:'forecast_not_returned'});
  const from=exactDate(raw.forecastWindowStart),to=exactDate(raw.forecastWindowEnd),validWindow=from&&to&&to>=from&&to<=plus(from,15),pending=[];
  for(const gap of gaps){
    let a=gap.from,b=gap.to;
    if(validWindow&&a<from){pending.push({from:a,to:b<from?b:plus(from,-1),reason:'past_dates_not_forecast'});a=from;}
    if(a>b)continue;
    if(validWindow&&a<=to){pending.push({from:a,to:b<to?b:to,reason:'forecast_not_returned'});a=plus(to,1);}
    if(a<=b)pending.push({from:a,to:b,reason:validWindow?'outside_forecast_window':'forecast_not_returned'});
  }
  const variablesComplete=days.every(x=>x.missingVariables.length===0);
  return {requestedStart:query.startDate,requestedEnd:query.endDate,requestedDayCount:Math.round((Date.parse(query.endDate)-Date.parse(query.startDate))/86400000)+1,forecastWindowStart:validWindow?from:null,forecastWindowEnd:validWindow?to:null,maximumForecastDays:16,coveredDates:covered,pendingRanges:pending,dateCoverageComplete:pending.length===0,variablesComplete,complete:pending.length===0&&variablesComplete};
}
function projectResult(raw,weather){
  if(!object(raw))return pendingResult(null,'invalid_provider_result');
  if(raw.status==='needs_location'){
    const rows=candidatesOf(raw.candidates);if(!rows)return pendingResult(raw,'invalid_location_candidates');
    return {...baseResult(raw),status:'needs_location',candidates:rows,candidateFingerprint:digest(rows)};
  }
  if(raw.ok!==true||!['forecast_available','partial'].includes(raw.status)){
    const allowed=new Set(['usage_configuration_required','outside_forecast_window','geocoding_unavailable','forecast_unavailable','forecast_not_returned','location_not_resolved','invalid_geocoding_response','invalid_location_id','invalid_location_request','travel_dates_required','fetch_unavailable','invalid_query_clock']);
    return pendingResult(raw,allowed.has(raw.pendingReason)?raw.pendingReason:'provider_unavailable');
  }
  const location=candidate(raw.location);
  if(raw.provider!=='Open-Meteo'||raw.sourceType!=='weather_model_forecast'||!location||weather.selectedLocationId&&location.id!==weather.selectedLocationId||!Array.isArray(raw.days)||raw.days.length>16||!object(raw.units)||!FIELDS.every(key=>raw.units[key]===UNITS[key]))return pendingResult(raw,'invalid_provider_result');
  if(!weather.selectedLocationId&&!sameName(location.name,weather.query.city)||weather.query.countryCode&&location.countryCode.toUpperCase()!==weather.query.countryCode)return pendingResult(raw,'location_not_resolved');
  const days=[],seen=new Set();
  for(const row of raw.days){
    const date=exactDate(row?.date);if(!date||seen.has(date))return pendingResult(raw,'invalid_provider_result');seen.add(date);
    if(date<weather.query.startDate||date>weather.query.endDate)continue;
    const windowStart=exactDate(raw.coverage?.forecastWindowStart),windowEnd=exactDate(raw.coverage?.forecastWindowEnd);
    if(windowStart&&windowEnd&&windowEnd>=windowStart&&windowEnd<=plus(windowStart,15)&&(date<windowStart||date>windowEnd))continue;
    const fields={},missing=[];
    for(const key of FIELDS){
      const value=row[key];let valid=typeof value==='number'&&Number.isFinite(value);
      if(key==='weather_code')valid=valid&&Number.isInteger(value)&&value>=0&&value<=99;
      if(key==='precipitation_probability_max')valid=valid&&value>=0&&value<=100;
      if(key==='precipitation_sum'||key==='wind_speed_10m_max')valid=valid&&value>=0;
      if(key==='temperature_2m_max'||key==='temperature_2m_min')valid=valid&&value>=-100&&value<=80;
      fields[key]=valid?value:null;if(!valid)missing.push(key);
    }
    if(FIELDS.every(key=>fields[key]===null))continue;
    if(fields.temperature_2m_min!==null&&fields.temperature_2m_max!==null&&fields.temperature_2m_min>fields.temperature_2m_max)return pendingResult(raw,'invalid_provider_result');
    const description=label(row.weatherDescription,80);
    days.push({date,...fields,weatherDescription:description&&!/预警|气象局/.test(description)?description:'天气类型待核实',status:missing.length?'partial_forecast':'forecast',missingVariables:missing,verification:'model_forecast_not_observation',isOfficialAlert:false});
  }
  if(!days.length)return pendingResult(raw,'forecast_not_returned');days.sort((a,b)=>a.date.localeCompare(b.date));
  const coverage=completeCoverage(weather.query,days,raw.coverage),result={...baseResult(raw),status:coverage.complete?'forecast_available':'partial',location,units:clone(UNITS),days,coverage};
  if(object(raw.forecastGrid)&&typeof raw.forecastGrid.latitude==='number'&&Number.isFinite(raw.forecastGrid.latitude)&&Math.abs(raw.forecastGrid.latitude)<=90&&typeof raw.forecastGrid.longitude==='number'&&Number.isFinite(raw.forecastGrid.longitude)&&Math.abs(raw.forecastGrid.longitude)<=180&&zone(raw.forecastGrid.timezone))result.forecastGrid={latitude:raw.forecastGrid.latitude,longitude:raw.forecastGrid.longitude,timezone:raw.forecastGrid.timezone,coordinateMeaning:'城市预报网格，不代表具体场馆天气。'};
  return result;
}
function reply(weather){
  const q=weather.query;
  if(weather.status==='running')return '天气查询已准备，尚未执行；仅查询'+q.city+' '+q.startDate+'至'+q.endDate+'。';
  if(weather.status==='needs_location')return '天气地点需要确认，请选择具体城市候选：\n'+weather.candidates.map((c,i)=>`${i+1}．${c.name}｜${[c.country,c.admin1,c.admin2].filter(Boolean).join('·')}（地点ID ${c.id}）`).join('\n')+'\n未自动选择第一条，也尚未取得天气预报。';
  if(['forecast_available','partial'].includes(weather.status)){
    const r=weather.result,lines=[`${q.city}天气模式预报参考｜${q.startDate}至${q.endDate}`,`实际返回${r.days.length}/${r.coverage.requestedDayCount}天；超出覆盖或缺失数据保持未知。`];
    for(const d of r.days.slice(0,3))lines.push(`${d.date} ${d.weatherDescription}；${d.temperature_2m_min??'待核实'}—${d.temperature_2m_max??'待核实'}℃`);
    if(r.coverage.pendingRanges.length)lines.push('待核实日期：'+r.coverage.pendingRanges.map(x=>x.from===x.to?x.from:x.from+'至'+x.to).join('、'));
    lines.push('来源：Open-Meteo；查询时间：'+(r.queriedAt||'待核实')+'。气象部门官方预警尚未查询。');return lines.join('\n');
  }
  const reason=weather.pendingReason||weather.result?.pendingReason;
  if(reason==='multiple_cities_require_separate_queries')return '请按每座明确城市及对应日期分别查询天气，不能把一个城市的预报复制给多座城市。';
  if(reason==='explicit_city_required')return '请明确这次要查天气的城市，必要时说明国家和省区。';
  if(reason==='exact_dates_required')return '天气查询需要明确的起止年月日，不能自行补全“周末”等日期。';
  if(reason==='usage_configuration_required')return '天气来源的许可用途尚未配置，本次未发送天气请求，天气保持待核实。';
  return '本次未取得可用天气预报，天气保持待核实；未编造晴雨、温度或官方预警。';
}
function packet(weather,expectedBinding=null){return {status:weather.status==='running'?'prepared_only':weather.status,binding:clone(weather.binding),expectedBinding:expectedBinding?clone(expectedBinding):null,readyToExecute:weather.status==='running',statePatch:{weather},replyText:reply(weather)};}
function beginWeather(input={},deps={}){
  if(!object(input)||!object(deps))throw fail('WEATHER_INPUT_INVALID','天气任务参数无效。');
  const query=queryOf(input),issue=queryIssue(input,query),at=time(deps),b=binding(input,query,deps);
  return packet({version:1,binding:b,query,status:issue?'pending':'running',startedAt:at,updatedAt:at,candidates:[],candidateFingerprint:null,selectedLocationId:null,...(issue?{pendingReason:issue,result:pendingResult(null,issue)}:{result:null})});
}
function resolveLocation(input={},deps={}){
  const previous=input.weatherState;
  if(!object(previous)||previous.status!=='needs_location')throw fail('WEATHER_LOCATION_NOT_PENDING','当前没有待选择的天气地点候选。');
  const candidates=candidatesOf(previous.candidates);
  if(!candidates||digest(candidates)!==previous.candidateFingerprint)throw fail('WEATHER_CANDIDATES_CHANGED','天气地点候选快照已变化，请重新查询。');
  if(!Number.isSafeInteger(input.locationId)||!candidates.some(x=>x.id===input.locationId))throw fail('WEATHER_LOCATION_NOT_CANDIDATE','只能选择本次实际返回候选的地点ID。');
  const query=queryOf(previous.query),previousBinding=storedBinding(previous.binding);
  if(previousBinding.queryFingerprint!==fingerprint(query))throw fail('WEATHER_BINDING_INVALID','天气地点候选与原查询不匹配。');
  const b=binding({...previousBinding,requestId:input.requestId},query,deps,input.locationId,previous.candidateFingerprint),at=time(deps);
  return packet({version:1,binding:b,query,status:'running',startedAt:at,updatedAt:at,candidates,candidateFingerprint:previous.candidateFingerprint,selectedLocationId:input.locationId,locationSelection:{source:'user_selected_geocoding_candidate',locationId:input.locationId,candidateFingerprint:previous.candidateFingerprint},result:null},previousBinding);
}
function currentMatches(current,b){return object(current)&&current.tripId===b.tripId&&current.conditionRevision===b.conditionRevision&&object(current.weatherBinding)&&['tripId','conditionRevision','requestId','jobId','queryFingerprint'].every(key=>current.weatherBinding[key]===b[key]);}
function stale(b,reason='weather_task_superseded'){return {status:'stale',binding:clone(b),readyToExecute:false,statePatch:null,staleReason:reason,replyText:'行程城市、日期或天气任务已更新，旧天气结果未写入当前行程。'};}
async function executeWeather(weatherState,deps={}){
  if(!object(weatherState)||weatherState.status!=='running'||!object(weatherState.binding)||!object(deps))throw fail('WEATHER_TASK_INVALID','需要已保存的天气查询任务。');
  const weather={query:queryOf(weatherState.query||{}),binding:storedBinding(weatherState.binding),selectedLocationId:weatherState.selectedLocationId??null,candidateFingerprint:weatherState.candidateFingerprint??null,candidates:[],startedAt:timestamp(weatherState.startedAt)},b=weather.binding,selected=weather.selectedLocationId;
  const issue=queryIssue({...weather.query,countryCode:weather.query.countryCode||undefined,admin1:weather.query.admin1||undefined},weather.query);
  if(issue)throw fail('WEATHER_TASK_INVALID','已保存的天气任务缺少明确城市或年月日。');
  if(b.queryFingerprint!==fingerprint(weather.query,selected,weather.candidateFingerprint))throw fail('WEATHER_BINDING_INVALID','天气任务查询条件已变化。');
  if(selected){const rows=candidatesOf(weatherState.candidates);if(!Number.isSafeInteger(selected)||!rows||digest(rows)!==weather.candidateFingerprint||!rows.some(x=>x.id===selected))throw fail('WEATHER_CANDIDATES_CHANGED','所选天气地点不属于已保存的真实候选。');weather.candidates=rows;}
  else if(weather.candidateFingerprint!==null)throw fail('WEATHER_CANDIDATES_CHANGED','带候选快照的任务必须明确选择候选ID。');
  if(typeof deps.readCurrent!=='function')return stale(b,'current_binding_unavailable');
  const current=async()=>{try{return await deps.readCurrent();}catch{return null;}};
  if(!currentMatches(await current(),b))return stale(b);
  let raw;
  const usage=deps.usage,permitted=object(usage)&&usage.licenseAcknowledged===true&&(usage.mode==='noncommercial_education'||usage.mode==='commercial_customer'&&typeof usage.apiKey==='string'&&usage.apiKey.length>=8&&usage.apiKey.length<=512&&!/\s/.test(usage.apiKey));
  if(!permitted)raw={status:'pending',pendingReason:'usage_configuration_required'};
  else{
    const query=Object.fromEntries(Object.entries(weather.query).filter(([,value])=>value!=='')),queryWeather=Object.hasOwn(deps,'queryWeather')?deps.queryWeather:provider.queryWeather;
    if(selected)query.locationId=selected;
    let timer;const timeoutMs=Number.isInteger(deps.timeoutMs)?Math.max(1,Math.min(deps.timeoutMs,15000)):8000;
    try{
      if(typeof queryWeather!=='function')throw Error();
      const queryDeps={usage,now:typeof deps.clock==='function'?deps.clock:Date.now,timeoutMs};
      if(Object.hasOwn(deps,'fetchImpl'))queryDeps.fetchImpl=deps.fetchImpl;
      if(Number.isInteger(deps.maxResponseBytes))queryDeps.maxResponseBytes=deps.maxResponseBytes;
      raw=await Promise.race([Promise.resolve().then(()=>queryWeather(query,queryDeps)),new Promise(resolve=>{timer=setTimeout(()=>resolve({status:'pending',pendingReason:'forecast_unavailable'}),timeoutMs);})]);
    }catch{raw={status:'pending',pendingReason:'forecast_unavailable'};}finally{clearTimeout(timer);}
  }
  if(!currentMatches(await current(),b))return stale(b);
  const result=projectResult(raw,weather),at=time(deps),next={version:1,binding:b,query:weather.query,status:result.status,startedAt:weather.startedAt||at,updatedAt:at,completedAt:at,candidates:result.status==='needs_location'?result.candidates:weather.candidates,candidateFingerprint:result.status==='needs_location'?result.candidateFingerprint:weather.candidateFingerprint,selectedLocationId:selected,locationSelection:selected?{source:'user_selected_geocoding_candidate',locationId:selected,candidateFingerprint:weather.candidateFingerprint}:null,result};
  if(result.status==='pending')next.pendingReason=result.pendingReason;
  return packet(next,b);
}
module.exports={beginWeather,resolveLocation,executeWeather};
