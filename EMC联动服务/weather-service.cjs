'use strict';
// Only a server-authorized scope may reach this adapter. It never opens a
// session or accepts an identity/scope derived from user/model prose. It writes
// state.weather only, in short reservation/result transactions; no await is
// held inside Store.tx and no requirements/route/awaiting field is changed.
const {createHash}=require('node:crypto');
const {journeyWindow}=require('./itinerary.cjs');
const {beginWeather,resolveLocation,executeWeather}=require('./weather-flow.cjs');
const {journeyWeatherContexts,selectWeatherContext}=require('./journey-weather.cjs');
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const copy=x=>JSON.parse(JSON.stringify(x));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const clean=(x,max=120)=>typeof x==='string'?x.replace(/[\u0000-\u001f\u007f<>]/g,' ').trim().slice(0,max):'';
const sameCity=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.trim().replace(/市$/,'')===b.trim().replace(/市$/,'');
const bindingEqual=(a,b)=>object(a)&&object(b)&&['tripId','conditionRevision','requestId','jobId','queryFingerprint'].every(k=>a[k]===b[k]);
const COVERAGE='覆盖范围：仅当前确认目的地及所列活动日期，不代表途中出发城市或多城市全程天气。';
function exactDate(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return null;const d=new Date(v+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v?v:null;}
function validId(value){return typeof value==='string'&&value.trim()&&value.length<=200&&!/[\u0000-\u001f]/.test(value);}
function packet(status,replyText,extra={}){return {ok:true,done:true,finished:false,status,awaitingUser:status==='needs_input'||status==='needs_location',modelCalls:0,replyText,...extra};}
function needs(reason,question){return packet('needs_input',question,{reason,questions:[question]});}
function stale(){return packet('stale','当前行程、活动日期或天气请求已更新，旧天气结果未写入。',{reason:'weather_task_superseded'});}
function load(store,scope){try{return store.load(scope);}catch(error){if(error.code==='TRIP_NOT_FOUND')return null;throw error;}}
function canonical(state,args={}){
  const selected=selectWeatherContext(state,args);
  if(selected.active){
    if(selected.error)return {error:needs(selected.error,'请明确查询哪一站天气，使用当前站点ID；查询全程可选择allStops。当前站点：'+selected.contexts.map(c=>`${c.stopOrder}．${c.city||'城市待明确'}（${c.stopId||'站点待明确'}）`).join('；'))};
    if(selected.context.reason)return {error:needs(selected.context.reason,`第${selected.context.stopOrder}站${selected.context.city||''}的活动日期未明确或存在冲突，请先确认本站活动日期；未借用全局出发日或交通请求日。`)};
    return selected.context;
  }
  if(args.stopId!==undefined)return {error:needs('weather_stop_not_current','当前单城行程没有这个已确认站点，未按外部站点参数查询。')};
  const r=state.requirements||{},city=typeof r.destination==='string'?r.destination.trim():'';
  if(state.confirmedDestination!==true||r.destinationUndecided===true||!city||city.length>80||/[、,，;；|/\\\r\n<>]/.test(city))return {error:needs('confirmed_single_destination_required','请先确认这次行程的一座目的地城市，再查询该城市的活动天气。')};
  const window=journeyWindow(r);
  if(window.conflicts?.length)return {error:needs('conflicting_activity_dates','当前行程日期有冲突，请先确认实际活动日期，再查询天气。')};
  const startDate=exactDate(window.activityStartDate),endDate=exactDate(window.activityEndDate);
  if(!startDate||!endDate||startDate>endDate)return {error:needs('exact_activity_dates_required',r.travelTimeIncluded===false?'这次目的地的第一研学日是哪年哪月哪日、研学多久？确认后可查询活动天气，实际返程日期可以继续待定。':'这次目的地行程从哪年哪月哪日开始、安排多久？天气查询不能自行补全相对日期。')};
  return {city,startDate,endDate};
}
function contextEqual(a,b){return a&&b&&['city','startDate','endDate','stopId','stopSignature','mode'].every(k=>a[k]===b[k]);}
function weatherFor(state,context){return context.mode==='journey'?state.weather?.mode==='journey'?state.weather.stops?.[context.stopId]:null:state.weather?.mode==='journey'?null:state.weather;}
function saveWeather(state,context,weather){if(context.mode==='journey')state.weather={version:2,mode:'journey',stops:{...(state.weather?.mode==='journey'?state.weather.stops:{}),[context.stopId]:weather}};else state.weather=weather;}
function fits(query,context){return object(query)&&sameCity(query.city,context.city)&&exactDate(query.startDate)&&exactDate(query.endDate)&&query.startDate>=context.startDate&&query.endDate<=context.endDate&&query.startDate<=query.endDate;}
function selectedName(weather){
  if(weather?.locationSelection?.source!=='user_selected_geocoding_candidate'||weather.locationSelection.locationId!==weather.selectedLocationId)return null;
  return weather.candidates?.find(x=>x.id===weather.selectedLocationId)?.name||null;
}
function publicWeather(weather){
  const out={status:weather.status,city:clean(weather.query?.city,80),startDate:weather.query?.startDate||null,endDate:weather.query?.endDate||null,selectedLocationId:Number.isSafeInteger(weather.selectedLocationId)?weather.selectedLocationId:null};
  if(weather.canonicalContext?.mode==='journey'){out.stopId=weather.canonicalContext.stopId;out.stopOrder=weather.canonicalContext.stopOrder;}
  if(weather.pendingReason)out.pendingReason=clean(weather.pendingReason,80);
  if(weather.status==='needs_location')out.candidates=(weather.candidates||[]).map(c=>({id:c.id,name:clean(c.name),country:clean(c.country),countryCode:clean(c.countryCode,2),admin1:clean(c.admin1),admin2:clean(c.admin2)}));
  if(object(weather.result)){
    out.result={};for(const key of ['provider','sourceType','queriedAt','status','pendingReason','location','forecastGrid','units','days','coverage','officialAlerts','sources','documentation','attribution'])if(weather.result[key]!==undefined)out.result[key]=copy(weather.result[key]);
  }
  return out;
}
function display(weather){
  const q=weather.query||{},r=weather.result||{};
  if(weather.status==='running')return '当前天气查询仍在进行中，请稍后重试同一请求。';
  if(weather.status==='needs_location')return '请确认天气查询对应的具体地点：\n'+(weather.candidates||[]).map((c,i)=>`${i+1}．${clean(c.name)}｜${[c.country,c.admin1,c.admin2].map(x=>clean(x)).filter(Boolean).join('·')}（地点ID ${c.id}）`).join('\n')+'\n未自动选择第一条。';
  if(['forecast_available','partial'].includes(weather.status)){
    const lines=[`${q.city}天气模式预报参考｜${q.startDate}至${q.endDate}`,`实际返回${r.days?.length||0}/${r.coverage?.requestedDayCount||'?'}天，未覆盖日期或变量保持未知。`];
    for(const d of (r.days||[]).slice(0,3))lines.push(`${d.date} ${d.weatherDescription}；${d.temperature_2m_min??'待核实'}—${d.temperature_2m_max??'待核实'}℃`);
    if(r.coverage?.pendingRanges?.length)lines.push('待核实日期：'+r.coverage.pendingRanges.map(x=>x.from===x.to?x.from:x.from+'至'+x.to).join('、'));
    lines.push('来源：Open-Meteo；查询时间：'+(r.queriedAt||'待核实')+'；气象部门官方预警尚未查询。',COVERAGE);return lines.join('\n');
  }
  return (weather.pendingReason==='usage_configuration_required'?'天气来源许可用途尚未配置，本次未发送天气请求。':'本次未取得可用天气预报，未编造晴雨或温度。')+'\n天气及气象部门官方预警仍待核实。\n'+COVERAGE;
}
function response(row,weather,status=weather.status){const c=weather.canonicalContext,coverage=c?.mode==='journey'?`覆盖范围：仅第${c.stopOrder}站${c.city}及所列活动日期，不代表其他城市、途中天气或官方预警。`:COVERAGE;return packet(status,display(weather).replace(COVERAGE,coverage),{tripId:row.trip_id,revision:row.revision,conditionRevision:row.state.conditionRevision,weather:publicWeather(weather),coverageNote:coverage,...(c?.stopId?{stopId:c.stopId}:{})});}
function queryFor(args,context,previous){
  const resolving=args.locationId!==undefined,prior=resolving?previous?.query:null;
  const startDate=args.startDate??prior?.startDate??context.startDate,endDate=args.endDate??prior?.endDate??context.endDate;
  if(args.city!==undefined&&!sameCity(args.city,context.city)&&args.city!==selectedName(previous))return {error:needs('city_not_current_destination','当前天气查询只支持已确认的目的地；如要换城市，请先修改并确认主行程目的地。')};
  if(!exactDate(startDate)||!exactDate(endDate)||startDate>endDate||startDate<context.startDate||endDate>context.endDate)return {error:needs('dates_not_current_activity_window','请使用当前已确认活动日期范围内的明确年月日；如要调整行程日期，请先修改主行程。')};
  return {city:context.city,startDate,endDate};
}
function stillCurrent(row,b,context){
  const now=canonical(row.state,context.stopId?{stopId:context.stopId}:{});
  return row.trip_id===b.tripId&&row.state.conditionRevision===b.conditionRevision&&bindingEqual(weatherFor(row.state,context)?.binding,b)&&!now.error&&contextEqual(now,context);
}

/**
 * runWeather({store, scope, requestId, tripId?, city?, startDate?, endDate?,
 *   locationId?, usage?, queryWeather?, clock?, timeoutMs?, maxResponseBytes?})
 * scope MUST be the result of the host's server-side session authorization.
 * Arbitrary user/model scope, identity, coordinates and candidate arrays are
 * not input channels. Only the current canonical destination/window is used.
 */
async function runSingleWeather(args={}){
  const {store,scope}=args;
  if(!store||!['load','save','tx'].every(k=>typeof store[k]==='function')||typeof scope!=='string'||!scope||!validId(args.requestId))return needs('weather_request_invalid','请从当前已授权行程重新发起天气查询。');
  const deps={};for(const key of ['queryWeather','clock','timeoutMs','maxResponseBytes','fetchImpl'])if(Object.hasOwn(args,key))deps[key]=args[key];deps.usage=args.usage;
  const reserved=store.tx(()=>{
    const row=load(store,scope);if(!row)return {reply:needs('current_trip_required','当前会话尚无行程，请先确认目的地与活动日期。')};
    if(args.tripId!==undefined&&args.tripId!==row.trip_id)return {reply:stale()};
    if(!Number.isSafeInteger(row.state.conditionRevision)||row.state.conditionRevision<0)return {reply:needs('weather_state_invalid','当前行程版本需重新读取，请从当前行程继续。')};
    const context=canonical(row.state,args);if(context.error)return {reply:context.error};
    const previous=weatherFor(row.state,context),previousCurrent=previous?.binding?.tripId===row.trip_id&&previous.binding.conditionRevision===row.state.conditionRevision&&contextEqual(previous.canonicalContext,context)&&fits(previous.query,context);
    const query=queryFor(args,context,previousCurrent?previous:null);if(query.error)return {reply:query.error};
    const resolving=args.locationId!==undefined,selection=resolving?args.locationId:null;
    if(resolving&&(!Number.isSafeInteger(selection)||selection<1))return {reply:needs('location_not_current_candidate','只能选择本次天气查询实际返回的地点ID，请重新选择。')};
    const requestFingerprint=hash({...query,locationId:selection});
    if(args.reuseExisting===true&&previousCurrent&&!resolving)return {reply:response(row,previous,previous.status==='running'?'in_progress':previous.status)};
    if(args.parentBatchRequestId&&previousCurrent&&!resolving&&previous.parentBatchRequestId===args.parentBatchRequestId)return {reply:response(row,previous,previous.status==='running'?'in_progress':previous.status)};
    if(previousCurrent&&previous.binding.requestId===args.requestId){
      if(previous.serviceRequestFingerprint!==requestFingerprint)return {reply:packet('conflict','同一请求编号不能用于不同天气条件或地点选择，请重新发送请求。',{reason:'weather_request_id_conflict'})};
      return {reply:response(row,previous,previous.status==='running'?'in_progress':previous.status)};
    }
    let prepared;
    if(resolving){
      if(!previousCurrent||previous.status!=='needs_location'||!fits(previous.query,context)||query.startDate!==previous.query.startDate||query.endDate!==previous.query.endDate)return {reply:needs('current_weather_candidates_required','请先查询当前活动日期的天气，再选择本次实际返回的地点候选。')};
      try{prepared=resolveLocation({weatherState:previous,locationId:selection,requestId:args.requestId},deps);}catch{return {reply:needs('location_not_current_candidate','只能选择本次天气查询实际返回的地点ID，请重新选择。')};}
      if(!bindingEqual(prepared.expectedBinding,previous.binding))return {reply:stale()};
    }else prepared=beginWeather({tripId:row.trip_id,conditionRevision:row.state.conditionRevision,requestId:args.requestId,...query},deps);
    if(prepared.binding.tripId!==row.trip_id||prepared.binding.conditionRevision!==row.state.conditionRevision)return {reply:stale()};
    const parentBatchRequestId=resolving?previous.parentBatchRequestId:args.parentBatchRequestId;
    const weather={...prepared.statePatch.weather,canonicalContext:context,serviceRequestFingerprint:requestFingerprint,...(parentBatchRequestId?{parentBatchRequestId}:{}),provenance:{kind:'weather_service',operation:'read_only',validation:'weather_flow'}};
    saveWeather(row.state,context,weather);const revision=store.save(scope,row.state,row.revision);
    return {weather,context,row:{...row,revision},ready:prepared.readyToExecute};
  });
  if(reserved.reply)return reserved.reply;
  if(!reserved.ready)return response(reserved.row,reserved.weather);
  const readCurrent=()=>{
    const row=load(store,scope);if(!row||!stillCurrent(row,reserved.weather.binding,reserved.context))return null;
    return {tripId:row.trip_id,conditionRevision:row.state.conditionRevision,weatherBinding:weatherFor(row.state,reserved.context).binding};
  };
  const completed=await executeWeather(reserved.weather,{...deps,readCurrent});
  if(!completed.statePatch)return stale();
  return store.tx(()=>{
    const row=load(store,scope);
    if(!row||!stillCurrent(row,reserved.weather.binding,reserved.context)||!bindingEqual(completed.expectedBinding,weatherFor(row.state,reserved.context)?.binding)||!bindingEqual(completed.binding,reserved.weather.binding))return stale();
    const weather={...completed.statePatch.weather,canonicalContext:reserved.context,serviceRequestFingerprint:reserved.weather.serviceRequestFingerprint,...(reserved.weather.parentBatchRequestId?{parentBatchRequestId:reserved.weather.parentBatchRequestId}:{}),provenance:{kind:'weather_service',operation:'read_only',validation:'weather_flow'}};
    saveWeather(row.state,reserved.context,weather);row.revision=store.save(scope,row.state,row.revision);return response(row,weather);
  });
}
async function runWeather(args={}){
  if(args.allStops!==true)return runSingleWeather(args);
  const {store,scope}=args;if(!store||!['load','save','tx'].every(k=>typeof store[k]==='function')||typeof scope!=='string'||!validId(args.requestId))return needs('weather_request_invalid','请从当前已授权行程重新发起天气查询。');
  const initial=load(store,scope);if(!initial)return needs('current_trip_required','当前会话尚无行程，请先确认目的地与活动日期。');if(args.tripId!==undefined&&args.tripId!==initial.trip_id)return stale();
  const journey=journeyWeatherContexts(initial.state);if(!journey.active){if(args.stopId!==undefined)return needs('weather_stop_not_current','当前单城行程没有这个已确认站点。');return runSingleWeather({...args,allStops:false});}
  if(['stopId','city','startDate','endDate','locationId'].some(k=>args[k]!==undefined))return needs('weather_batch_scope_conflict','全程天气按每站已确认城市及活动日期查询，不能同时指定其他城市、日期或地点候选；地点消歧请单独提供stopId。');
  const limit=Number.isInteger(args.batchTimeoutMs)?Math.max(1,Math.min(args.batchTimeoutMs,45000)):45000,until=Date.now()+limit,results=new Array(journey.contexts.length);let next=0;
  async function worker(){while(next<journey.contexts.length){const index=next++,context=journey.contexts[index],remaining=until-Date.now();if(remaining<=0){results[index]={stopId:context.stopId,status:'pending',reason:'weather_batch_deadline',replyText:`第${context.stopOrder}站${context.city}尚未在本次总时限内查询，天气仍待核实。`};continue;}
    if(context.reason){results[index]={stopId:context.stopId,status:'needs_input',reason:context.reason,replyText:`第${context.stopOrder}站${context.city||''}活动日期待明确，未查询。`};continue;}
    const requestId='journey-weather-'+hash({requestId:args.requestId,stopId:context.stopId}),timeoutMs=Math.max(1,Math.min(Number(args.timeoutMs)||8000,remaining));
    results[index]={stopId:context.stopId,...await runSingleWeather({...args,allStops:false,stopId:context.stopId,parentBatchRequestId:args.requestId,requestId,timeoutMs})};
  }}
  await Promise.all([worker(),worker()]);const row=load(store,scope);if(!row||row.trip_id!==initial.trip_id||row.state.conditionRevision!==initial.state.conditionRevision)return stale();
  const weather=require('./weather-evidence.cjs').projectWeather(row.state,{tripId:row.trip_id}),status=results.some(x=>x.status==='needs_location')?'needs_location':weather.evidenceStatus==='available'?'forecast_available':weather.evidenceStatus==='partial'?'partial':results.some(x=>x.status==='needs_input')?'needs_input':'pending';
  const lines=['逐站天气模式预报参考（不代表出行安全通过）',...weather.stops.map(c=>{const ranges=c.coverage?.pendingRanges||[],missing=ranges.length?ranges.map(x=>x.from===x.to?x.from:x.from+'至'+x.to).join('、'):c.evidenceStatus==='pending'?'所列日期均未取得可用预报':c.evidenceStatus==='partial'?'部分气象变量待核实':'无缺失日期；预报仍需临近出发复核';return `第${c.stopOrder}站 ${c.city||'城市待明确'}｜${c.activityStartDate||'日期待明确'}至${c.activityEndDate||'日期待明确'}｜${c.evidenceStatus==='available'?'已有模式预报参考':c.evidenceStatus==='partial'?'覆盖不全':'待核实'}，实际返回${c.days.length}天\n缺失/待办：${missing}`;}),...results.filter(x=>['needs_location','needs_input'].includes(x.status)||x.reason==='weather_batch_deadline').map(x=>`站点ID ${x.stopId}\n${x.replyText}`),'官方预警仍未查询；缺失预报或缺预警不能作为安全通过。'];
  if(weather.coverage.unallocatedDayIndexes.length)lines.push('全程第'+weather.coverage.unallocatedDayIndexes.join('、')+'天未明确活动城市/日期，天气未核实。');
  return packet(status,lines.join('\n'),{tripId:row.trip_id,revision:row.revision,conditionRevision:row.state.conditionRevision,weather,stopResults:results.map(x=>({stopId:x.stopId,status:x.status,reason:x.reason||null,...(x.weather?.candidates?{candidates:x.weather.candidates}:{})})),coverageNote:'仅覆盖各站所列城市和活动日期，不包含未列明的去返程地点及途中城市；不把首站天气复制给全程。'});
}
module.exports={runWeather};
