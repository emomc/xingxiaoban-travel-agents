'use strict';
// User-owned stop intent and controller-owned per-stop execution. Calendar
// allocation is an activity intention, never proof of arrival, travel or booking.
const {createHash}=require('node:crypto');
const {dayCount,periodsFor}=require('./duration-calendar.cjs');
const DAY=86400000,FULL=['AM','PM','EVENING'];
const clone=x=>JSON.parse(JSON.stringify(x));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const validDate=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
const plus=(date,n)=>validDate(date)?new Date(Date.parse(date+'T00:00:00Z')+n*DAY).toISOString().slice(0,10):null;
const stopRows=state=>(Array.isArray(state?.journeyStops)?state.journeyStops:[]).filter(x=>x?.source==='user_constraint');
const entryFor=(state,id)=>{const entry=state?.journeyExecution?.stops?.[id]||{},stop=stopRows(state).find(s=>s.id===id);return entry.city&&stop?.city!==entry.city?{}:entry;};
const names=entry=>(Array.isArray(entry.selectedSpots)?entry.selectedSpots:[]).map(x=>typeof x==='string'?x:x?.name).filter(x=>typeof x==='string'&&x);
function localParts(stop,pending){
 let value=stop.stayDays;
 const start=validDate(stop.startDateExact)?stop.startDateExact:null,end=validDate(stop.endDateExact)?stop.endDateExact:null;
 if(start&&end&&end<start){pending.push({code:'stop_date_order',stopId:stop.id,question:`第${stop.order}站${stop.city||''}的结束日期早于开始日期，请确认。`,blocking:true});return [];}
 const span=start&&end?Math.round((Date.parse(end)-Date.parse(start))/DAY)+1:null;
 if(!(typeof value==='number'&&value>0&&value<=10000&&Number.isSafeInteger(value*2)))value=span;
 if(!value){pending.push({code:'stay_days_unknown',stopId:stop.id,question:`第${stop.order}站${stop.city||''}停留几天或安排在哪些明确日期？`,blocking:true});return [];}
 const count=Math.ceil(value),fractional=value%1!==0;
 if(span&&span!==count)pending.push({code:'stay_date_span_conflict',stopId:stop.id,question:`第${stop.order}站明确日期跨${span}个日历日，与${value}天的停留分配不一致，请确认。`,blocking:true});
 let halfIndex=fractional?(value===0.5?1:stop.stayPartialDayIndex):null;
 const portion=['AM','PM'].includes(stop.stayPortion)?stop.stayPortion:null;
 if(fractional&&(!Number.isInteger(halfIndex)||halfIndex<1||halfIndex>count||!portion)){
  pending.push({code:'stay_partial_allocation_unknown',stopId:stop.id,question:`第${stop.order}站${value}天中的半天安排在${value===0.5?'上午还是下午':'第几天的上午或下午'}？`,blocking:false});
  return Array.from({length:count},(_,i)=>({stopDay:i+1,date:start?plus(start,i):null,periods:[],dayFraction:null,allocationUnresolved:true}));
 }
 return Array.from({length:count},(_,i)=>({stopDay:i+1,date:start?plus(start,i):null,periods:fractional&&halfIndex===i+1?[portion]:[...FULL],dayFraction:fractional&&halfIndex===i+1?0.5:1,allocationUnresolved:false}));
}
function buildJourneyCalendar(state={}){
 const stops=stopRows(state),total=dayCount(state.requirements||{}),pending=[],days=[],rows=[],usedIds=new Set(),base=state.requirements?.travelTimeIncluded===true&&validDate(state.requirements.travelDateExact)?state.requirements.travelDateExact:null;
 let cursor=1,openHalf=null;
 for(const stop of stops){
  if(!stop.id||usedIds.has(stop.id)){pending.push({code:'stop_id_conflict',question:'站点标识重复或缺失，请重新确认站序。',blocking:true});continue;}usedIds.add(stop.id);
  if(!stop.city)pending.push({code:'city_selection',stopId:stop.id,question:`第${stop.order}站目的地仍待选择。`,blocking:true});
  const expectedDays=[];
  for(const part of localParts(stop,pending)){
   let day=cursor;
   // Only an explicit AM followed by PM can share a date. A half day with an
   // unknown portion never silently packs against another city's half day.
   if(base&&part.date){day=Math.round((Date.parse(part.date)-Date.parse(base))/DAY)+1;openHalf=null;}
   else if(part.periods.length===1&&part.periods[0]==='PM'&&openHalf?.portion==='AM'&&(!part.date||!openHalf.date||part.date===openHalf.date))day=openHalf.day;
   else if(openHalf){cursor=openHalf.day+1;day=cursor;openHalf=null;}
   const globalPeriods=periodsFor(state,day),periods=part.periods.filter(x=>globalPeriods.includes(x));
   if(total&&day>total)pending.push({code:'total_duration_conflict',stopId:stop.id,question:`第${stop.order}站的停留分配超过全程${state.requirements.tripDays}天，请调整总时长或站点。`,blocking:true});
   else if(part.periods.length&&globalPeriods.length&&periods.length!==part.periods.length)pending.push({code:'stop_period_conflict',stopId:stop.id,question:`第${day}天${stop.city||''}的时段与全程已确认半天不一致，请确认。`,blocking:true});
   const row={day,date:part.date,weekday:part.date?'日一二三四五六'[new Date(part.date+'T00:00:00Z').getUTCDay()]:null,stopDay:part.stopDay,stopId:stop.id,city:stop.city||null,stopOrder:stop.order,periods,dayFraction:part.dayFraction,allocationUnresolved:part.allocationUnresolved,intentOnly:true,dateSource:part.date?'user_stop_calendar_intent':'unknown'};
   expectedDays.push(row);
   if(part.periods.length===1&&part.periods[0]==='AM'){openHalf={day,portion:'AM',date:part.date};cursor=day;}
   else {cursor=day+1;openHalf=null;}
  }
  rows.push({stopId:stop.id,city:stop.city,stopOrder:stop.order,stayDays:stop.stayDays??null,expectedDays});
 }
 if(!total&&stops.length)pending.push({code:'total_duration_unknown',question:'全程实际安排几天？不会由各站停留反推修改总天数。',blocking:true});
 // An explicit but out-of-range activity date is a conflict, not permission
 // to allocate thousands of blank dates before asking the user to correct it.
 const max=base&&total?total:Math.min(10000,Math.max(total,...rows.flatMap(s=>s.expectedDays.map(d=>d.day)),0));
 for(let day=1;day<=max;day++){
  const allocations=rows.flatMap(s=>s.expectedDays.filter(d=>d.day===day)),dates=[...new Set(allocations.map(x=>x.date).filter(Boolean))];
  if(dates.length>1)pending.push({code:'shared_day_date_conflict',question:`第${day}天分配到不同城市的明确日期不一致，请确认站序或日期。`,blocking:true});
  days.push({day,date:dates.length===1?dates[0]:!dates.length&&base?plus(base,day-1):null,allocations,unallocated:!allocations.length});
 }
 // Explicit dates cannot overlap full-day allocations in separate cities.
 const byDate=new Map();for(const row of rows.flatMap(s=>s.expectedDays))if(row.date){const old=byDate.get(row.date)||[];for(const other of old)if(row.stopId!==other.stopId&&row.periods.some(x=>other.periods.includes(x)))pending.push({code:'stop_date_collision',stopId:row.stopId,question:`${row.date}同时分配了${other.city}与${row.city}的重叠活动时段，请确认；未自动删掉任一城市。`,blocking:true});old.push(row);byDate.set(row.date,old);}
 for(let i=1;i<rows.length;i++){const a=rows[i-1].expectedDays.at(-1),b=rows[i].expectedDays[0];if(a?.date&&b?.date&&b.date<a.date)pending.push({code:'stop_chronology_conflict',stopId:b.stopId,question:`${b.city}的明确活动日期早于前一站，请确认日期或站序。`,blocking:true});}
 const r=state.requirements||{},explicitDates=rows.flatMap(s=>s.expectedDays.map(d=>d.date).filter(Boolean)).sort();
 if(r.travelTimeIncluded===true&&total&&explicitDates.length){
  if(Math.round((Date.parse(explicitDates.at(-1))-Date.parse(explicitDates[0]))/DAY)+1>total)pending.push({code:'dated_duration_conflict',question:`各站明确活动日期跨越的日历范围超过含往返${r.tripDays}天，请确认；未自动压缩或挪动城市。`,blocking:true});
  const from=validDate(r.travelDateExact)?r.travelDateExact:null,to=from?plus(from,total-1):null;
  if(from&&explicitDates.some(d=>d<from||d>to))pending.push({code:'stop_outside_trip_dates',question:`有站点活动日期不在${from}至${to}的含往返行程内，请确认出发日、总天数或站点日期。`,blocking:true});
 }
 const unique=[...new Map(pending.map(p=>[[p.code,p.stopId,p.question].join('|'),p])).values()];
 return {days,stops:rows,pending:unique,questions:unique.map(x=>x.question).slice(0,2),readyForRoute:stops.length>0&&!unique.some(x=>x.blocking),actualDurationDays:state.requirements?.tripDays??null,calendarDayCount:total,signature:hash({requirements:state.requirements,durationSpec:state.durationSpec,stops})};
}
function stopSignature(state,id,calendar=buildJourneyCalendar(state)){
 const stop=calendar.stops.find(s=>s.stopId===id),entry=entryFor(state,id),r={...(state.requirements||{})};
 // Other cities' local edits do not invalidate a completed city's selections.
 for(const key of ['destination','budget','budgetLimit','budgetBasis','groupSize','studentCount','teacherCount'])delete r[key];
 const legs=(state.journeyLegPlan?.legs||[]).filter(l=>l.fromNode===id||l.toNode===id).map(l=>{const saved=state.journeyExecution?.legs?.[l.id]||{};return {id:l.id,signature:l.signature,selected:saved.selected?.ref||null,recommended:saved.recommended?.ref||null,deferred:saved.deferred===true};});
 return hash({requirements:r,durationSpec:state.durationSpec,stop,selectedSpots:names(entry),dailyPlan:entry.dailyPlan||null,sharedRoutine:entry.dailyPlan?.routine||state.dailyPlan?.routine||null,venue:entry.venue?.taskId||null,fixedSessions:(state.fixedSessions||[]).filter(s=>!s.stopId||s.stopId===id),legs});
}
function nextJourneyRouteWindow(state,id){
 const calendar=buildJourneyCalendar(state),stop=calendar.stops.find(s=>s.stopId===id);if(!stop||!calendar.readyForRoute)return null;
 const signature=stopSignature(state,id,calendar),saved=entryFor(state,id).route,route=saved?.signature===signature?saved:{days:[]},covered=new Set((route.days||[]).map(x=>x.day)),expected=stop.expectedDays.filter(x=>!covered.has(x.day));if(!expected.length)return null;
 const expectedDays=expected.slice(0,1),selected=names(entryFor(state,id)),usedSpots=selected.filter(n=>(route.days||[]).some(d=>(d.events||[]).some(e=>e.name?.includes(n))));
 return {stopId:id,city:stop.city,signature,fromDay:expectedDays[0].day,toDay:expectedDays.at(-1).day,totalDays:calendar.calendarDayCount,calendarDayCount:calendar.calendarDayCount,actualDurationDays:calendar.actualDurationDays,expectedDays:clone(expectedDays),alreadyPlanned:route.days.length,priorDay:clone(route.days.at(-1)||null),usedSpots,remainingSelectedSpots:selected.filter(n=>!usedSpots.includes(n)),datePolicy:'活动日日期仅依据本城明确日期；不会推导逐腿交通出发日。'};
}
function validateJourneyBatch(state,id,data,window=nextJourneyRouteWindow(state,id)){
 const invalid=message=>{const e=new Error(message);e.code='MODEL_SCHEMA_INVALID';e.http=422;throw e;};
 if(!window||window.stopId!==id)invalid('该站路线批次已失效或尚有待确认的日期冲突。');
 for(const raw of Array.isArray(data?.days)?data.days:[])if(raw?.stopId&&raw.stopId!==id||raw?.city&&raw.city!==window.city)invalid('路线包含其他城市或站点，未接受跨城场馆混排。');
 const rows=require('./itinerary.cjs').validateBatch(data,window,journeyStopContext(state,id)?.requirements||state.requirements||{});
 return rows.map(day=>{const expected=window.expectedDays.find(d=>d.day===day.day);if(!expected.periods.length&&day.events.length)invalid('半天时段尚未确认，本日只能留白，不得自动扩展为全天。');return {...day,stopId:id,city:window.city,stopDay:expected.stopDay,periods:clone(expected.periods),events:day.events.map(e=>({...e,stopId:id,city:window.city}))};});
}
function acceptJourneyBatch(state,id,taskId,days,conflicts=[],corrections=[]){
 const calendar=buildJourneyCalendar(state),stop=calendar.stops.find(s=>s.stopId===id);if(!stop)throw new Error('UNKNOWN_JOURNEY_STOP');
 state.journeyExecution??={};state.journeyExecution.stops??={};const entry=state.journeyExecution.stops[id]??={},signature=stopSignature(state,id,calendar),previous=entry.route?.signature===signature?entry.route:{days:[],taskIds:[],conflicts:[],corrections:[]};
 const allowed=new Set(stop.expectedDays.map(d=>d.day)),byDay=new Map((previous.days||[]).filter(d=>allowed.has(d.day)).map(d=>[d.day,d]));
 for(const d of days||[]){if(d.stopId!==id||d.city!==stop.city||!allowed.has(d.day))throw new Error('JOURNEY_ROUTE_SCOPE_INVALID');byDay.set(d.day,clone(d));}
 const route={signature,days:[...byDay.values()].sort((a,b)=>a.day-b.day),taskIds:[...new Set([...(previous.taskIds||[]),taskId].filter(Boolean))],conflicts:[...new Set([...(previous.conflicts||[]),...conflicts].filter(x=>typeof x==='string'))],corrections:[...new Set([...(previous.corrections||[]),...corrections].filter(x=>typeof x==='string'))]};
 route.complete=allowed.size>0&&[...allowed].every(day=>byDay.has(day));entry.route=route;return route;
}
function journeyRouteDays(state){
 const calendar=buildJourneyCalendar(state),parts=[];
 for(const stop of calendar.stops){const route=entryFor(state,stop.stopId).route;if(route?.signature!==stopSignature(state,stop.stopId,calendar))continue;for(const d of route.days||[])if(stop.expectedDays.some(x=>x.day===d.day))parts.push({...clone(d),stopId:stop.stopId,city:stop.city});}
 return calendar.days.map(day=>{const rows=parts.filter(p=>p.day===day.day),cities=[...new Set(day.allocations.map(a=>a.city).filter(Boolean))];return {day:day.day,date:day.date,city:cities.length===1?cities[0]:null,cities,stopIds:day.allocations.map(a=>a.stopId),parts:rows,events:rows.flatMap(p=>(p.events||[]).map(e=>({...e,stopId:p.stopId,city:p.city}))),note:rows.length?[...new Set(rows.map(p=>p.note).filter(Boolean))].join('\n'):day.unallocated?'本日尚未分配城市或交通安排，留白待确认。':'本日所属城市已记录，活动留白待安排。',routeComplete:day.allocations.length>0&&day.allocations.every(a=>rows.some(p=>p.stopId===a.stopId))};});
}
function journeyStopContext(state,id){
 const calendar=buildJourneyCalendar(state),stop=calendar.stops.find(s=>s.stopId===id);if(!stop)return null;
 const entry=entryFor(state,id),selected=names(entry),pending=[],fixedSessions=[];
 for(const s of state.fixedSessions||[]){if(s?.source!=='user_constraint')continue;if(s.stopId){if(s.stopId===id)fixedSessions.push(clone(s));else if(!calendar.stops.some(st=>st.stopId===s.stopId)&&s.required!==false)pending.push({code:'fixed_session_stop_unknown',question:`固定场次“${s.venue||s.description||''}”原所属站已变化，请重新明确所属城市；场次记录保留。`});continue;}
  let matches=calendar.stops.filter(st=>s.city?st.city===s.city:typeof s.venue==='string'&&names(entryFor(state,st.stopId)).includes(s.venue));
  const candidates=matches;
  if(s.date&&validDate(s.date))matches=matches.filter(st=>st.expectedDays.some(d=>d.date===s.date)||st.expectedDays.every(d=>!d.date));if(s.day)matches=matches.filter(st=>st.expectedDays.some(d=>d.day===Number(s.day)));
  if(matches.length===1&&matches[0].stopId===id)fixedSessions.push(clone(s));else if(matches.length>1&&matches.some(st=>st.stopId===id))pending.push({code:'fixed_session_stop_ambiguous',question:`固定场次“${s.venue||s.description||''}”属于哪一站？同名场馆未跨城复制。`});
  else if(!matches.length&&candidates.some(st=>st.stopId===id))pending.push({code:'fixed_session_stop_date_conflict',question:`固定场次“${s.venue||s.description||''}”的明确日期或日序不在该站分配中，请确认；原场次记录保留。`});
  else if(!candidates.length&&s.required!==false)pending.push({code:'fixed_session_stop_unknown',question:`固定场次“${s.venue||s.description||''}”属于哪一站城市？请明确所属站，原场次未取消。`});
 }
 const contextual=clone(state);contextual.requirements={...(state.requirements||{}),destination:stop.city,journeyActivityCalendar:{source:'controller_projection',days:stop.expectedDays.map(d=>({day:d.day,date:d.date}))}};contextual.selectedSpots=selected;contextual.fixedSessions=fixedSessions;
 if(entry.transportDayPolicy)contextual.planningPolicy={...contextual.planningPolicy,transportDays:entry.transportDayPolicy};
 contextual.artifacts={'03':entry.venue?{taskId:entry.venue.taskId,result:entry.venue.result,resourceReceipts:entry.venue.resourceReceipts}:undefined};
 contextual.dailyPlan=entry.dailyPlan?clone(entry.dailyPlan):{routine:state.dailyPlan?.routine?clone(state.dailyPlan.routine):undefined,days:{},catalog:[],confirmed:false};
 contextual.routeProgress=entry.route?.signature===stopSignature(state,id,calendar)?clone(entry.route):{days:[]};
 // The old single-city outbound/return pair is never proof for every leg.
 delete contextual.recommendedTransport;delete contextual.confirmedTransport;
 contextual.durationSpec={value:state.requirements?.tripDays,days:Array.from({length:calendar.calendarDayCount},(_,i)=>{const d=stop.expectedDays.find(x=>x.day===i+1),p=d?.periods||[];return {day:i+1,portion:p.length===3?'FULL':p.length===1?p[0]:'unknown'};})};
 const transport=(state.journeyLegPlan?.legs||[]).filter(leg=>leg.fromNode===id||leg.toNode===id).map(leg=>{const execution=state.journeyExecution?.legs?.[leg.id]||{},candidate=execution.selected||execution.recommended,current=Boolean(leg.signature&&candidate?.signature===leg.signature);return {legId:leg.id,direction:leg.toNode===id?'inbound':'outbound',from:leg.from,to:leg.to,dateRaw:leg.dateRaw||null,dateExact:leg.dateExact||null,deferred:execution.deferred===true,selected:Boolean(current&&execution.selected),candidate:current?clone(candidate):null};});
 contextual.journeyScope={stopId:id,city:stop.city,expectedDays:clone(stop.expectedDays),globalTripDays:calendar.calendarDayCount,transport,pending};
 return contextual;
}
const clockMinute=value=>typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)?Number(value.slice(0,2))*60+Number(value.slice(3)):null;
const stamp=(date,time)=>validDate(date)&&clockMinute(time)!==null?Date.parse(date+'T00:00:00Z')+clockMinute(time)*60000:null;
function currentLegs(state){
 return (state.journeyLegPlan?.legs||[]).map(leg=>{const entry=state.journeyExecution?.legs?.[leg.id]||{},candidate=entry.selected||entry.recommended,current=Boolean(candidate&&candidate.signature===leg.signature&&candidate.legId===leg.id&&candidate.source?.receiptId&&(!entry.signature||entry.signature===leg.signature));return {leg,entry,candidate:current?candidate:null};});
}
function reviewJourneyTiming(state,{stopId=null,days=null}={}){
 const conflicts=[],pendingChecks=[],legs=currentLegs(state),calendar=buildJourneyCalendar(state);
 for(const {leg,candidate:o} of legs){
  if(stopId&&leg.fromNode!==stopId&&leg.toNode!==stopId)continue;
  if(!o){pendingChecks.push(`第${leg.order}段尚无对应当前条件的交通意向，实际抵离窗口未知。`);continue;}
  // departureDateExact is the requested query date. Only the explicit provider
  // date can establish an actual reference interval, including overnight trips.
  const departure=stamp(o.providerDepartureDateExact,o.depart),arrival=stamp(o.arrivalDateExact,o.arrive);
  if(departure===null)pendingChecks.push(`第${leg.order}段供应方实际出发日期或时刻未明确，查询日期不能当作已确认适用日。`);
  if(arrival===null)pendingChecks.push(`第${leg.order}段供应方实际到达日期或时刻未明确，未推断为查询当天或次日。`);
  if(departure!==null&&arrival!==null&&arrival<departure)conflicts.push(`第${leg.order}段供应方参考到达早于出发，不能作为可执行交通。`);
 }
 for(let i=0;i<legs.length-1;i++){
  const a=legs[i],b=legs[i+1];if(stopId&&a.leg.toNode!==stopId&&b.leg.fromNode!==stopId)continue;
  const arrival=stamp(a.candidate?.arrivalDateExact,a.candidate?.arrive),departure=stamp(b.candidate?.providerDepartureDateExact,b.candidate?.depart);
  if(arrival===null||departure===null)pendingChecks.push(`第${a.leg.order}与第${b.leg.order}段真实日期或衔接窗口未知，不能仅按查询日期认定衔接。`);
  else if(arrival>=departure)conflicts.push(`第${a.leg.order}段实际参考到达不早于第${b.leg.order}段出发，无法保留必要转场，不能同时采用。`);
  else pendingChecks.push(`第${a.leg.order}与第${b.leg.order}段仍缺进出站及实际接驳核实，不填默认缓冲。`);
 }
 const r=state.requirements||{},first=calendar.stops[0],last=calendar.stops.at(-1),boundaries=require('./event-windows.cjs');
 for(const [field,kind,scopeId,node] of [['arrivalAt','arrival',first?.stopId,'toNode'],['departureAt','departure',last?.stopId,'fromNode']]){
  if(!r[field]||stopId&&stopId!==scopeId)continue;const named=calendar.stops.filter(s=>s.city&&String(r[field]).includes(s.city));if(named.length&&!named.some(s=>s.stopId===scopeId)){pendingChecks.push(`全程${kind==='arrival'?'抵达':'离开'}边界原话指向其他城市，请明确属于哪一站；未套到${kind==='arrival'?'首':'末'}站交通。`);continue;}const boundary=boundaries.parseBoundary(r[field],{kind}),leg=legs.find(x=>x.leg[node]===scopeId);
  if(boundary.status!=='resolved'){pendingChecks.push(`全程${kind==='arrival'?'首站抵达':'末站离开'}边界尚不能按完整日期时刻核对：${boundary.reason}`);continue;}
  const o=leg?.candidate,actual=kind==='arrival'?stamp(o?.arrivalDateExact,o?.arrive):stamp(o?.providerDepartureDateExact,o?.depart),expected=stamp(boundary.date,boundary.time);
  if(actual===null){pendingChecks.push(`全程${kind==='arrival'?'首站抵达':'末站离开'}要求已记录，但对应交通供应方实际日期未知，未借查询日期比较。`);continue;}
  const before=/之前|以前|不晚于|最晚|(?:点|时|:\d{2})(?:\d{1,2}分?|半|一刻|三刻)?\s*前/.test(boundary.raw),after=/之后|以后|不早于|最早|(?:点|时|:\d{2})(?:\d{1,2}分?|半|一刻|三刻)?\s*后/.test(boundary.raw);
  const mismatch=before?actual>expected:after?actual<expected:kind==='arrival'?actual>expected:actual!==expected;
  if(mismatch)conflicts.push(`全程${kind==='arrival'?'首站参考到达':'末站参考离开'}不符合用户明确的${boundary.date} ${boundary.time}要求，不能把该边界套到其他城市或交通腿。`);
  pendingChecks.push(`全程${kind==='arrival'?'首站到站不等于抵达场馆':'末站离场与进站手续'}仍需实际接驳核实，参考钟点不是完整地点边界。`);
 }
 if(r.returnBy&&(!stopId||stopId===last?.stopId)){
  const raw=String(r.returnBy),matches=[...raw.matchAll(/(?<!\d)(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})(?:日|号)?/g)],times=boundaries.clocksIn(raw),uniqueDates=[...new Set(matches.map(m=>m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0')))],uniqueTimes=[...new Set(times.filter(t=>t.status==='resolved').map(t=>t.time))];
  if(uniqueDates.length!==1||!validDate(uniqueDates[0])||!times.length||times.some(t=>t.status!=='resolved')||uniqueTimes.length!==1||/左右|大约|不确定|或者|还是|不是|取消|撤回/.test(raw))pendingChecks.push('全程返校截止的完整日期与唯一钟点尚未明确，未借查询日期推断返校日。');
  else {const final=legs.find(x=>x.leg.fromNode===last?.stopId&&x.leg.toNode==='return')||legs.at(-1),arrival=stamp(final?.candidate?.arrivalDateExact,final?.candidate?.arrive),deadline=stamp(uniqueDates[0],uniqueTimes[0]);if(arrival===null)pendingChecks.push('最后回程实际到达日期时刻未知，尚不能核对完整返校截止。');else if(arrival>deadline)conflicts.push(`最后回程参考到达已晚于${uniqueDates[0]} ${uniqueTimes[0]}返校截止，尚未加到校接驳，不能采用该交通。`);else pendingChecks.push('最后回程到站仍不等于返校，校门接驳和实际返校时刻待核实。');}
 }
 for(const stop of calendar.stops){
  if(stopId&&stop.stopId!==stopId)continue;const ctx=journeyStopContext(state,stop.stopId),inbound=legs.find(x=>x.leg.toNode===stop.stopId),outbound=legs.find(x=>x.leg.fromNode===stop.stopId);
  pendingChecks.push(...ctx.journeyScope.pending.map(x=>x.question));
  const fixed=require('./session-plan.cjs').fixedReview(ctx,[]);
  for(const session of fixed.sessions.filter(s=>s.required&&s.interval)){
   const arrive=stamp(inbound?.candidate?.arrivalDateExact,inbound?.candidate?.arrive),depart=stamp(outbound?.candidate?.providerDepartureDateExact,outbound?.candidate?.depart);
   if(arrive!==null&&arrive>=session.interval.start)conflicts.push(`${stop.city}“${session.venue}”固定场次${session.resolvedDate} ${session.start}开始前不能完成本段到达和转场；原课程意向保留。`);
   if(depart!==null&&depart<=session.interval.end)conflicts.push(`${stop.city}“${session.venue}”固定场次${session.end}结束前或同刻已需离城，不能同时采用该交通；原课程意向保留。`);
   if(arrive===null||depart===null)pendingChecks.push(`${stop.city}“${session.venue}”固定场次与实际抵离日期仍待核对，原场次不是已完成预约。`);
  }
  if(days){const scopedDays=days.filter(d=>d.stopId===stop.stopId||d.stopIds?.includes(stop.stopId)||stop.expectedDays.some(x=>x.day===d.day)&&(!d.city||d.city===stop.city)).map(d=>({...d,events:(d.events||[]).filter(e=>!e.stopId||e.stopId===stop.stopId)})),reviewed=sanitizeJourneyTiming(state,stop.stopId,scopedDays,{review:false});conflicts.push(...reviewed.conflicts);pendingChecks.push(...reviewed.pendingChecks);}
 }
 pendingChecks.push('逐腿时刻均为供应方参考，团体余量、接驳和场馆接待仍待核实，不能保证整程可行。');
 return {conflicts:[...new Set(conflicts)],pendingChecks:[...new Set(pendingChecks)],verification:conflicts.length?'conflict':'pending'};
}
function sanitizeJourneyTiming(state,stopId,days,{review=true}={}){
 const context=journeyStopContext(state,stopId),legs=currentLegs(state),inbound=legs.find(x=>x.leg.toNode===stopId),outbound=legs.find(x=>x.leg.fromNode===stopId),issues=[],conflicts=[],pendingChecks=[];
 if(!context)return {days:[],issues:['站点已失效，未保留旧城日程。'],conflicts:['站点已失效。'],pendingChecks:[]};
 const arrival=stamp(inbound?.candidate?.arrivalDateExact,inbound?.candidate?.arrive),departure=stamp(outbound?.candidate?.providerDepartureDateExact,outbound?.candidate?.depart);
 const sessions=require('./session-plan.cjs');
 const out=(Array.isArray(days)?days:[]).map(day=>({...clone(day),events:(day.events||[]).map(event=>{
  const e=clone(event),start=stamp(day.date,e.start),end=stamp(e.endDate||day.date,e.end),timed=e.start!=null||e.end!=null,routine=/^(?:meal|rest|sleep)$/.test(e.kind||'')&&/^(?:早餐|午餐|晚餐|早饭|午饭|晚饭|午休|休息|睡眠)(?:时间|时段)?$/.test(e.name||'');
  if(!timed||routine||sessions.trustedFixedEvent(context,day,e))return e;
  let reason=null;
  if(/^(?:transport|traffic)$/.test(e.kind||'')){
   const candidates=legs.filter(x=>x.leg.fromNode===stopId||x.leg.toNode===stopId).map(x=>x.candidate).filter(Boolean),supported=candidates.some(o=>e.name?.includes(o.train||o.name)&&start!==null&&end!==null&&start===stamp(o.providerDepartureDateExact,o.depart)&&end===stamp(o.arrivalDateExact,o.arrive));
   if(!supported)reason='交通原文没有与本日精确日期及起止时刻一致的本段证据';
  }else if(start!==null&&end!==null&&end<=start)reason='活动结束日期未能支持该跨日或倒序时段';
  else if(arrival===null||departure===null||start===null||end===null)reason='本城实际抵离日期或活动日期尚未明确';
  else if(start<=arrival||end>=departure){reason='本活动建议钟点未给实际到达或离城保留可核实转场';conflicts.push(`第${day.day}天${context.journeyScope.city}“${e.name}”的建议时段不在明确抵离窗口内，原选择保留待重排。`);}
  if(reason){issues.push(`第${day.day}天${context.journeyScope.city}“${e.name}”${reason}，撤回精确钟点并保留意向。`);pendingChecks.push(`${context.journeyScope.city}的活动时段仍须按实际抵离和接驳核实。`);return {...e,start:null,end:null,verification:reason+'；仅保留意向，时段待安排'};}
  return e;
 })}));
 if(review){const r=reviewJourneyTiming(state,{stopId});conflicts.push(...r.conflicts);pendingChecks.push(...r.pendingChecks);}
 return {days:out,issues:[...new Set(issues)],conflicts:[...new Set(conflicts)],pendingChecks:[...new Set(pendingChecks)]};
}
module.exports={buildJourneyCalendar,nextJourneyRouteWindow,validateJourneyBatch,acceptJourneyBatch,journeyRouteDays,journeyStopContext,reviewJourneyTiming,sanitizeJourneyTiming};
