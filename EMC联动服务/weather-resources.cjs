'use strict';

// Official documentation checked 2026-11-13:
// https://open-meteo.com/en/docs
// https://open-meteo.com/en/docs/geocoding-api
// https://open-meteo.com/en/terms
// This is a model-forecast client, not an official weather-alert integration.
// Calling code must display attribution and explicitly configure permitted use.
// No default commercial entitlement is assumed or verified by this module.
const DOCUMENTATION=Object.freeze({forecast:'https://open-meteo.com/en/docs',geocoding:'https://open-meteo.com/en/docs/geocoding-api',terms:'https://open-meteo.com/en/terms'});
const ATTRIBUTION='天气预报：Open-Meteo（CC BY 4.0）；地理编码：GeoNames / Open-Meteo。';
const FORECAST_DAYS=16,DAY=86400000;
const VARIABLES=['weather_code','temperature_2m_max','temperature_2m_min','precipitation_sum','precipitation_probability_max','wind_speed_10m_max'];
const WMO={0:'晴',1:'大部晴朗',2:'局部多云',3:'阴',45:'雾',48:'雾凇雾',51:'小毛毛雨',53:'中等毛毛雨',55:'浓毛毛雨',56:'轻微冻毛毛雨',57:'较强冻毛毛雨',61:'小雨',63:'中雨',65:'大雨',66:'轻微冻雨',67:'较强冻雨',71:'小雪',73:'中雪',75:'大雪',77:'雪粒',80:'小阵雨',81:'中阵雨',82:'强阵雨',85:'小阵雪',86:'强阵雪',95:'雷暴',96:'雷暴伴小冰雹',97:'强雷暴',99:'雷暴伴较强冰雹'};
class WeatherError extends Error{constructor(code){super(code);this.code=code;}}
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const label=(x,max=160)=>typeof x==='string'?x.replace(/[\r\n\u0000-\u001f<>]/g,' ').trim().slice(0,max):'';
function exactDate(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value?value:null;}
const plus=(value,n)=>new Date(Date.parse(value+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);
const validZone=value=>{if(typeof value!=='string'||value.length>80)return false;try{new Intl.DateTimeFormat('en',{timeZone:value});return true;}catch{return false;}};
const zoneKey=value=>{try{return new Intl.DateTimeFormat('en',{timeZone:value}).resolvedOptions().timeZone;}catch{return null;}};
function localDate(now,zone){const p=Object.fromEntries(new Intl.DateTimeFormat('en',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day;}
function publicUrl(value){const u=new URL(value);for(const key of [...u.searchParams.keys()])if(/apikey|api_key|token|key/i.test(key))u.searchParams.delete(key);return u.toString();}
function usageConfig(value){
  if(!object(value)||value.licenseAcknowledged!==true)return null;
  if(value.mode==='noncommercial_education')return {mode:value.mode,forecast:'https://api.open-meteo.com/v1/forecast',geocoding:'https://geocoding-api.open-meteo.com/v1/',key:null};
  if(value.mode==='commercial_customer'&&typeof value.apiKey==='string'&&value.apiKey.length>=8&&value.apiKey.length<=512&&!/\s/.test(value.apiKey))return {mode:value.mode,forecast:'https://customer-api.open-meteo.com/v1/forecast',geocoding:'https://customer-geocoding-api.open-meteo.com/v1/',key:value.apiKey};
  return null;
}
function urlFor(base,params,usage){const u=new URL(base);for(const[k,v]of Object.entries(params))if(v!==undefined&&v!==null&&v!=='')u.searchParams.set(k,String(v));if(usage.key)u.searchParams.set('apikey',usage.key);return u;}
function abortable(promise,signal){
  if(signal.aborted)return Promise.reject(new WeatherError('WEATHER_TIMEOUT'));
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(new WeatherError('WEATHER_TIMEOUT'));signal.addEventListener('abort',abort,{once:true});
    Promise.resolve(promise).then(v=>{signal.removeEventListener('abort',abort);resolve(v);},e=>{signal.removeEventListener('abort',abort);reject(e);});
  });
}
async function readJson(url,{fetchImpl,signal,maxResponseBytes}){
  const response=await abortable(Promise.resolve().then(()=>fetchImpl(url.toString(),{method:'GET',signal,redirect:'error',headers:{accept:'application/json'}})),signal);
  if(!response||response.ok!==true)throw new WeatherError('WEATHER_HTTP_'+(Number.isInteger(response?.status)?response.status:'ERROR'));
  if(response.redirected===true)throw new WeatherError('WEATHER_REDIRECT_REJECTED');
  if(response.url&&new URL(response.url).origin!==url.origin)throw new WeatherError('WEATHER_ORIGIN_MISMATCH');
  const length=Number(response.headers?.get?.('content-length')||0);if(length>maxResponseBytes){try{Promise.resolve(response.body?.cancel?.()).catch(()=>{});}catch{}throw new WeatherError('WEATHER_RESPONSE_TOO_LARGE');}
  if(!response.body||typeof response.body.getReader!=='function')throw new WeatherError('WEATHER_RESPONSE_STREAM_REQUIRED');
  const reader=response.body.getReader(),chunks=[];let size=0;
  try{
    while(true){const next=await abortable(reader.read(),signal);if(next.done)break;const bytes=next.value instanceof Uint8Array?next.value:new Uint8Array(next.value);size+=bytes.byteLength;if(size>maxResponseBytes){try{Promise.resolve(reader.cancel()).catch(()=>{});}catch{}throw new WeatherError('WEATHER_RESPONSE_TOO_LARGE');}chunks.push(bytes);}
  }finally{if(signal.aborted)try{Promise.resolve(reader.cancel()).catch(()=>{});}catch{}try{reader.releaseLock();}catch{}}
  const bytes=new Uint8Array(size);let at=0;for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.byteLength;}
  let parsed;try{parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw new WeatherError('WEATHER_JSON_INVALID');}
  if(!object(parsed)||parsed.error===true)throw new WeatherError('WEATHER_PROVIDER_ERROR');return parsed;
}
function locationRow(raw){
  if(!object(raw)||!Number.isSafeInteger(raw.id)||raw.id<1||typeof raw.name!=='string'||!raw.name.trim()||typeof raw.latitude!=='number'||!Number.isFinite(raw.latitude)||raw.latitude< -90||raw.latitude>90||typeof raw.longitude!=='number'||!Number.isFinite(raw.longitude)||raw.longitude< -180||raw.longitude>180||!validZone(raw.timezone))return null;
  return {id:raw.id,name:label(raw.name),latitude:raw.latitude,longitude:raw.longitude,timezone:raw.timezone,countryCode:label(raw.country_code,2).toUpperCase(),country:label(raw.country),admin1:label(raw.admin1),admin2:label(raw.admin2),coordinateSystem:'WGS84',coordinateSource:'Open-Meteo geocoding / GeoNames'};
}
function sameName(a,b){return label(a).normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().replace(/市$/,'')===label(b).normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().replace(/市$/,'');}
function ranges(rows){
  const out=[];for(const row of rows){const prior=out.at(-1);if(prior&&prior.reason===row.reason&&plus(prior.to,1)===row.date)prior.to=row.date;else out.push({from:row.date,to:row.date,reason:row.reason});}return out;
}
function coverage(request,today,available){
  const last=plus(today,FORECAST_DAYS-1),covered=new Set(available),pending=[];
  if(request.startDate<today)pending.push({from:request.startDate,to:request.endDate<today?request.endDate:plus(today,-1),reason:'past_dates_not_forecast'});
  const from=request.startDate>today?request.startDate:today,to=request.endDate<last?request.endDate:last,holes=[];
  for(let date=from;date<=to;date=plus(date,1))if(!covered.has(date))holes.push({date,reason:'forecast_not_returned'});
  pending.push(...ranges(holes));
  if(request.endDate>last)pending.push({from:request.startDate>last?request.startDate:plus(last,1),to:request.endDate,reason:'outside_forecast_window'});
  return {requestedStart:request.startDate,requestedEnd:request.endDate,requestedDayCount:Math.round((Date.parse(request.endDate)-Date.parse(request.startDate))/DAY)+1,forecastWindowStart:today,forecastWindowEnd:last,maximumForecastDays:FORECAST_DAYS,coveredDates:[...covered].sort(),pendingRanges:pending,complete:pending.length===0};
}
function forecastDays(raw,location,request,today){
  if(!validZone(raw.timezone)||zoneKey(raw.timezone)!==zoneKey(location.timezone)||!Number.isInteger(raw.utc_offset_seconds)||raw.utc_offset_seconds< -50400||raw.utc_offset_seconds>50400)throw new WeatherError('WEATHER_TIMEZONE_MISMATCH');
  if(typeof raw.latitude!=='number'||!Number.isFinite(raw.latitude)||typeof raw.longitude!=='number'||!Number.isFinite(raw.longitude))throw new WeatherError('WEATHER_GRID_MISSING');
  const lonDiff=Math.abs(raw.longitude-location.longitude),wrapped=Math.min(lonDiff,360-lonDiff);
  if(Math.abs(raw.latitude-location.latitude)>1||wrapped>1)throw new WeatherError('WEATHER_GRID_MISMATCH');
  if(!object(raw.daily)||!Array.isArray(raw.daily.time)||raw.daily.time.length>FORECAST_DAYS||!object(raw.daily_units))throw new WeatherError('WEATHER_DAILY_SCHEMA_INVALID');
  const expectedUnits={weather_code:'wmo code',temperature_2m_max:'°C',temperature_2m_min:'°C',precipitation_sum:'mm',precipitation_probability_max:'%',wind_speed_10m_max:'m/s'};
  const missingVariables=[];
  for(const key of VARIABLES){const values=raw.daily[key];if(values===undefined){missingVariables.push(key);continue;}if(!Array.isArray(values)||values.length!==raw.daily.time.length)throw new WeatherError('WEATHER_DAILY_LENGTH_MISMATCH');if(raw.daily_units[key]!==expectedUnits[key])throw new WeatherError('WEATHER_UNIT_MISMATCH');}
  const out=[],seen=new Set(),last=plus(today,FORECAST_DAYS-1);
  for(const [index,value]of raw.daily.time.entries()){
    const date=exactDate(value);if(!date||seen.has(date))throw new WeatherError('WEATHER_DAILY_DATE_INVALID');seen.add(date);
    if(date<today||date>last||date<request.startDate||date>request.endDate)continue;
    const fields={},missing=[...missingVariables];
    for(const key of VARIABLES){
      const v=raw.daily[key]?.[index];let valid=typeof v==='number'&&Number.isFinite(v);
      if(key==='weather_code')valid=valid&&Number.isInteger(v)&&Object.hasOwn(WMO,v);
      if(key==='precipitation_probability_max')valid=valid&&v>=0&&v<=100;
      if(key==='precipitation_sum'||key==='wind_speed_10m_max')valid=valid&&v>=0;
      if(key==='temperature_2m_max'||key==='temperature_2m_min')valid=valid&&v>= -100&&v<=80;
      fields[key]=valid?v:null;if(!valid&&!missing.includes(key))missing.push(key);
    }
    if(fields.temperature_2m_min!==null&&fields.temperature_2m_max!==null&&fields.temperature_2m_min>fields.temperature_2m_max)throw new WeatherError('WEATHER_TEMPERATURE_RANGE_INVALID');
    if(VARIABLES.every(k=>fields[k]===null))continue;
    out.push({date,...fields,weatherDescription:fields.weather_code!==null?WMO[fields.weather_code]:'天气类型待核实',status:missing.length?'partial_forecast':'forecast',missingVariables:missing,verification:'model_forecast_not_observation',isOfficialAlert:false});
  }
  return {days:out.sort((a,b)=>a.date.localeCompare(b.date)),grid:{latitude:raw.latitude,longitude:raw.longitude,timezone:raw.timezone,utcOffsetSeconds:raw.utc_offset_seconds,timezoneAbbreviation:label(raw.timezone_abbreviation,30),coordinateMeaning:'预报网格中心，可与所查城市坐标有数公里差异；不是具体场馆坐标。'},units:expectedUnits};
}

/**
 * queryWeather({city,countryCode?,admin1?,locationId?,startDate,endDate}, deps)
 * deps={fetchImpl?,now?,timeoutMs?,maxResponseBytes?,usage}
 * usage={mode:'noncommercial_education',licenseAcknowledged:true}, or
 *       {mode:'commercial_customer',licenseAcknowledged:true,apiKey:'server-key'}.
 * locationId must be a caller-confirmed candidate ID, never an LLM guess.
 */
async function queryWeather(input={},deps={}){
  if(!object(input))input={};if(!object(deps))deps={};
  const usage=usageConfig(deps.usage),fetchImpl=Object.hasOwn(deps,'fetchImpl')?deps.fetchImpl:globalThis.fetch;
  let now;try{now=new Date(typeof deps.now==='function'?deps.now():Date.now());if(!Number.isFinite(now.getTime()))throw Error();}catch{return {ok:false,status:'pending',pendingReason:'invalid_query_clock',days:[],officialAlerts:{status:'not_queried',items:null},documentation:DOCUMENTATION,attribution:ATTRIBUTION};}
  const request={city:label(input.city,80),countryCode:typeof input.countryCode==='string'?input.countryCode.trim().toUpperCase():'',admin1:label(input.admin1,80),startDate:input.startDate,endDate:input.endDate};
  const result={ok:false,status:'pending',provider:'Open-Meteo',sourceType:'weather_model_forecast',queriedAt:now.toISOString(),request,days:[],coverage:null,officialAlerts:{status:'not_queried',source:null,items:null,note:'未查询气象部门官方预警；不能据此判断有无官方预警，也不把雷暴等模式预报称为预警。'},sources:[],documentation:DOCUMENTATION,attribution:ATTRIBUTION};
  const pending=(reason,note,code)=>({...result,ok:false,status:'pending',pendingReason:reason,note,...(code?{errorCode:code}:{})});
  if(!usage)return pending('usage_configuration_required','尚未明确配置非商业教育演示用途或有效customer访问配置，并确认遵守来源许可；未发送天气请求。');
  result.usage={mode:usage.mode,licenseAcknowledged:true,attributionRequired:true,commercialEntitlementVerified:false};
  if(typeof fetchImpl!=='function')return pending('fetch_unavailable','未配置可用的只读请求实现。');
  if(!request.city||request.city.length<2||typeof input.city!=='string'||input.city.trim().length>80||/[<>\r\n]/.test(input.city)||input.countryCode!==undefined&&(typeof input.countryCode!=='string'||!/^[A-Z]{2}$/.test(request.countryCode))||input.admin1!==undefined&&(typeof input.admin1!=='string'||input.admin1.trim().length>80||/[<>\r\n]/.test(input.admin1)))return pending('invalid_location_request','请明确城市，必要时同时提供国家和省级地区；未自行选择同名城市。');
  if(!exactDate(request.startDate)||!exactDate(request.endDate)||request.startDate>request.endDate)return pending('travel_dates_required','需要明确且先后有序的出行年月日，不能把相对日期自行换算后查询天气。');
  const timeoutMs=Number.isInteger(deps.timeoutMs)?Math.max(1,Math.min(deps.timeoutMs,15000)):8000,maxResponseBytes=Number.isInteger(deps.maxResponseBytes)?Math.max(1024,Math.min(deps.maxResponseBytes,262144)):131072;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs),context={fetchImpl,signal:controller.signal,maxResponseBytes};
  let stage='geocoding';
  try{
    let url,rows;
    if(input.locationId!==undefined){
      if(!Number.isSafeInteger(input.locationId)||input.locationId<1)return pending('invalid_location_id','地点ID必须来自用户明确确认的地理编码候选。');
      url=urlFor(usage.geocoding+'get',{id:input.locationId,language:'zh'},usage);const raw=await readJson(url,context);rows=Array.isArray(raw.results)?raw.results:[raw];
    }else{
      url=urlFor(usage.geocoding+'search',{name:request.city+(request.admin1?', '+request.admin1:''),count:10,language:'zh',format:'json',countryCode:request.countryCode||undefined},usage);const raw=await readJson(url,context);rows=raw.results===undefined?[]:raw.results;
    }
    result.sources.push({kind:'geocoding',url:publicUrl(url),queriedAt:result.queriedAt,attribution:'GeoNames / Open-Meteo'});
    if(!Array.isArray(rows)||rows.length>100||rows.some(r=>!locationRow(r)))return pending('invalid_geocoding_response','地理编码回包缺少有效坐标或IANA时区，未继续查询天气。');
    const identities=new Map();for(const row of rows){const parsed=locationRow(row);if(identities.has(parsed.id)&&JSON.stringify(identities.get(parsed.id))!==JSON.stringify(parsed))return pending('invalid_geocoding_response','同一地点ID返回不一致的坐标或地区，未自动选择。');identities.set(parsed.id,parsed);}
    let candidates=[...identities.values()];
    if(request.countryCode)candidates=candidates.filter(r=>r.countryCode===request.countryCode);
    if(request.admin1)candidates=candidates.filter(r=>sameName(r.admin1,request.admin1));
    if(input.locationId!==undefined)candidates=candidates.filter(r=>r.id===input.locationId);
    candidates=[...new Map(candidates.map(r=>[r.id,r])).values()];
    if(!candidates.length)return pending('location_not_resolved','未找到能对应当前城市及地区的唯一有效地点；未猜测坐标。');
    if(candidates.length!==1||input.locationId===undefined&&!sameName(candidates[0].name,request.city))return {...result,status:'needs_location',pendingReason:'location_confirmation_required',candidates:candidates.slice(0,10),note:'存在多个或名称未完全对应的地点，请确认国家、省区和具体城市候选；未按第一条或人口最大者选择。'};
    const location=candidates[0];result.location={...location,resolution:input.locationId!==undefined?'explicit_confirmed_id':'single_matching_geocoding_result'};
    const today=localDate(now,location.timezone);result.coverage=coverage(request,today,[]);
    const last=plus(today,FORECAST_DAYS-1);
    if(request.endDate<today||request.startDate>last)return pending('outside_forecast_window','行程日期不在当前最多16日预报窗口内；保留待核实，不用历史、气候平均或重复值补预报。');
    stage='forecast';
    const weatherUrl=urlFor(usage.forecast,{latitude:location.latitude,longitude:location.longitude,daily:VARIABLES.join(','),timezone:location.timezone,forecast_days:FORECAST_DAYS,temperature_unit:'celsius',wind_speed_unit:'ms',precipitation_unit:'mm'},usage);
    const raw=await readJson(weatherUrl,context),parsed=forecastDays(raw,location,request,today);
    result.sources.push({kind:'forecast',url:publicUrl(weatherUrl),queriedAt:result.queriedAt,sourceType:'weather_model_forecast'});
    result.forecastGrid=parsed.grid;result.units=parsed.units;result.days=parsed.days;result.coverage=coverage(request,today,parsed.days.map(x=>x.date));result.coverage.dateCoverageComplete=result.coverage.complete;result.coverage.variablesComplete=parsed.days.every(x=>!x.missingVariables.length);result.coverage.complete=result.coverage.complete&&result.coverage.variablesComplete;
    if(!parsed.days.length)return pending('forecast_not_returned','供应方没有返回行程所需日期的有效预报，未填入默认天气。');
    result.ok=true;result.status=result.coverage.complete&&parsed.days.every(x=>!x.missingVariables.length)?'forecast_available':'partial';
    result.note='仅为Open-Meteo天气模式预报，不保证实际天气或活动可行性；超出覆盖日期及缺失变量保持未知。城市网格预报不能代替具体场馆、山地微气候和官方预警核实。API的时区偏移按查询时确定，不能据此生成跨夏令时的精确小时行程。';
    return result;
  }catch(error){const code=controller.signal.aborted||error?.name==='AbortError'||error?.name==='TimeoutError'?'WEATHER_TIMEOUT':error instanceof WeatherError?error.code:'WEATHER_NETWORK_ERROR';return pending(stage+'_unavailable','天气或地点接口暂不可用，结果保持待核实；未编造晴雨、温度或官方预警。',code);}
  finally{clearTimeout(timer);}
}
module.exports={queryWeather,DOCUMENTATION,FORECAST_DAYS,ATTRIBUTION};
