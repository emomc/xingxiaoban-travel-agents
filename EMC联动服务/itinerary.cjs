'use strict';
const {createHash}=require('node:crypto');
const {numberValue}=require('./requirements.cjs');
const {validateTravelWindow}=require('./travel-dates.cjs');
const {dayCount,periodsFor}=require('./duration-calendar.cjs');
const clone=v=>JSON.parse(JSON.stringify(v));
const DAY_MS=86400000;
const ROUTE_BATCH_DAYS=1;
function calendar(r,from=1,to=dayCount(r)){
  const days=dayCount(r);
  // A per-stop controller context may supply only explicitly anchored activity
  // dates. Never replace missing stop dates with the trip departure date.
  if(r.journeyActivityCalendar?.source==='controller_projection'&&Array.isArray(r.journeyActivityCalendar.days))return r.journeyActivityCalendar.days.filter(x=>Number.isInteger(x.day)&&x.day>=Math.max(1,from)&&x.day<=Math.min(to,days)&&/^\d{4}-\d{2}-\d{2}$/.test(x.date||'')).flatMap(x=>{const date=new Date(x.date+'T00:00:00Z');return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===x.date?[{dayIndex:x.day,date:x.date,month:date.getUTCMonth()+1,day:date.getUTCDate(),weekday:'日一二三四五六'[date.getUTCDay()]}]:[];});
  // With travel excluded, the departure date is not necessarily activity day 1.
  const raw=r.travelTimeIncluded===false?r.activityStartDateExact:r.travelDateExact;
  if(!days||!/^\d{4}-\d{2}-\d{2}$/.test(raw||''))return [];
  const start=new Date(raw+'T00:00:00Z');
  if(!Number.isFinite(start.getTime())||start.toISOString().slice(0,10)!==raw)return [];
  const out=[];
  for(let i=Math.max(1,from);i<=Math.min(to,days);i++){
    const d=new Date(start.getTime()+(i-1)*DAY_MS);
    out.push({dayIndex:i,date:d.toISOString().slice(0,10),month:d.getUTCMonth()+1,day:d.getUTCDate(),weekday:'日一二三四五六'[d.getUTCDay()]});
  }
  return out;
}
function journeyWindow(r){
  const checked=validateTravelWindow(r),activity=calendar(r),from=checked.window.from,to=checked.window.to;
  const activityFrom=activity[0]?.date||null,activityTo=activity.at(-1)?.date||null;
  const travelEdges=[];
  if(r.travelTimeIncluded===false){
    if(from&&(!activityFrom||from!==activityFrom))travelEdges.push({kind:'outbound',date:from,activityDay:null,verification:'用户明确的去程日期；班次和实际抵达窗口仍待核实'});
    if(to&&(!activityTo||to!==activityTo))travelEdges.push({kind:'return',date:to,activityDay:null,verification:'用户明确的返程出发日期；到校时刻仍待核实'});
  }
  const calendarDayCount=dayCount(r);
  return {travelTimeIncluded:r.travelTimeIncluded??null,outboundDate:from,returnDepartureDate:to,activityStartDate:activityFrom,activityEndDate:activityTo,activityDayCount:calendarDayCount?r.tripDays:null,actualDurationDays:calendarDayCount?r.tripDays:null,calendarDayCount,activityCalendarDayCount:calendarDayCount,arrivalAt:r.arrivalAt||null,departureAt:r.departureAt||null,travelEdges,conflicts:checked.conflicts,datesResolved:Boolean(checked.ok&&from&&to&&(r.travelTimeIncluded!==false||activityFrom))};
}
function journeyDates(r){
  const window=journeyWindow(r),from=window.outboundDate,to=window.returnDepartureDate;
  if(!from||!to||to<from)return calendar(r);
  const count=Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/DAY_MS)+1;
  if(count>10000)return calendar(r);
  return Array.from({length:count},(_,i)=>{const d=new Date(Date.parse(from+'T00:00:00Z')+i*DAY_MS),date=d.toISOString().slice(0,10);return {date,month:d.getUTCMonth()+1,day:d.getUTCDate(),weekday:'日一二三四五六'[d.getUTCDay()],dayIndex:dayIndex(date,r)};});
}
function planningSignature(state){
  return createHash('sha256').update(JSON.stringify({requirements:state.requirements,durationSpec:state.durationSpec||null,fixedSessions:state.fixedSessions||[],journeyStops:state.journeyStops||null,journeyLegIntents:state.journeyLegIntents||null,selectedSpots:state.selectedSpots,routine:state.dailyPlan?.routine||state.artifacts?.['03']?.result?.data?.routine||null,dailyChoices:state.dailyPlan?.days||null,transport:state.recommendedTransport?.ref||null,transportDays:state.planningPolicy?.transportDays||'whole_day'})).digest('hex');
}
function ensureProgress(state){
  const totalDays=dayCount(state.requirements),signature=planningSignature(state);
  if(!state.routeProgress||state.routeProgress.signature!==signature)state.routeProgress={signature,totalDays,calendarDayCount:totalDays,actualDurationDays:totalDays?state.requirements.tripDays:null,days:[],conflicts:[],taskIds:[],complete:false};
  return state.routeProgress;
}
function nextWindow(state){
  const plan=ensureProgress(state),covered=new Set(plan.days.map(x=>x.day));
  let fromDay=1;while(covered.has(fromDay)&&fromDay<=plan.totalDays)fromDay++;
  if(fromDay>plan.totalDays)return null;
  const simple=state.routeBatchPolicy==='adaptive_v1'&&state.dailyPlan?.confirmed===true&&Number.isInteger(state.requirements.tripDays)&&!(state.fixedSessions||[]).length&&Object.values(state.dailyPlan.days||{}).every(slots=>Object.values(slots).reduce((n,x)=>n+(x.names?.length||0),0)<=3);
  const width=plan.totalDays<=2?plan.totalDays:simple?3:ROUTE_BATCH_DAYS;
  const toDay=Math.min(plan.totalDays,fromDay+width-1);
  const dates=calendar(state.requirements,fromDay,toDay),byIndex=new Map(dates.map(x=>[x.dayIndex,x]));
  const usedSpots=state.selectedSpots.filter(name=>plan.days.some(d=>d.events.some(e=>e.name?.includes(name))));
  const travel=require('./transport-activity.cjs');
  return {fromDay,toDay,totalDays:plan.totalDays,calendarDayCount:plan.totalDays,actualDurationDays:state.requirements.tripDays,expectedDays:Array.from({length:toDay-fromDay+1},(_,i)=>({day:fromDay+i,date:byIndex.get(fromDay+i)?.date||null,weekday:byIndex.get(fromDay+i)?.weekday||null,periods:travel.isTravelDay(state,fromDay+i)?[]:periodsFor(state,fromDay+i),...(travel.isTravelDay(state,fromDay+i)?{transportDay:true,note:'交通日全天留空，不安排景点，保留用餐休息和必要交通'}:{})})),alreadyPlanned:plan.days.length,priorDay:clone(plan.days.at(-1)||null),usedSpots,remainingSelectedSpots:state.selectedSpots.filter(x=>!usedSpots.includes(x))};
}
function minute(value){const m=/^(\d{2}):(\d{2})$/.exec(value||'');return m&&Number(m[1])<24&&Number(m[2])<60?Number(m[1])*60+Number(m[2]):null;}
function dayIndex(value,r){
  if(Number.isInteger(value))return value;
  const text=String(value||'');
  const n=/^(?:第|Day\s*)?\s*([0-9一二两三四五六七八九十百]+)\s*(?:天|日)?(?:[（(]\d{4}[-年]\d{1,2}[-月]\d{1,2}日?[）)])?$/i.exec(text);if(n)return numberValue(n[1]);
  const cn=/^(\d{4})年(\d{1,2})月(\d{1,2})日?$/.exec(text);
  const exact=/^\d{4}-\d{2}-\d{2}$/.test(text)?text:cn?`${cn[1]}-${cn[2].padStart(2,'0')}-${cn[3].padStart(2,'0')}`:null;
  if(exact&&r.journeyActivityCalendar?.source==='controller_projection'){const rows=calendar(r).filter(d=>d.date===exact);return rows.length===1?rows[0].dayIndex:null;}
  const start=calendar(r,1,1)[0]?.date;
  if(exact&&start){const parsed=new Date(exact+'T00:00:00Z');if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==exact)return null;const diff=(parsed.getTime()-Date.parse(start+'T00:00:00Z'))/DAY_MS;return Number.isInteger(diff)?diff+1:null;}
  return null;
}
function validateBatch(data,window,r){
  const invalid=message=>{const e=new Error(message);e.code='MODEL_SCHEMA_INVALID';e.http=422;throw e;};
  if(!window||!Array.isArray(data.days))invalid('路线必须返回本次指定日期范围的days数组，不能遗漏天数。');
  const expected=new Set(window.expectedDays.map(d=>d.day)),seen=new Set(),out=[];
  for(const raw of data.days){
    const day=dayIndex(raw?.day,r);
    if(!expected.has(day)||seen.has(day))invalid(`本次只规划第${window.fromDay}至${window.toDay}天，每天恰好一项；收到重复或越界日期。`);
    if(!Array.isArray(raw.events)||raw.events.length>12)invalid('每天events必须为数组且不超过12项。');
    if(!raw.events.length&&!(typeof raw.note==='string'&&raw.note.trim()))invalid('留白的日期须在note说明待安排或用户明确休息，不能省略。');
    const events=raw.events.map(e=>{
      if(!e||typeof e.name!=='string'||!e.name.trim()||e.name.length>120)invalid('每个事件必须有简短的真实活动说明。');
      for(const k of ['start','end'])if(e[k]!=null&&minute(e[k])===null)invalid('事件时间只能使用合法HH:mm或null，不能编写非法时刻。');
      return {start:e.start??null,end:e.end??null,name:e.name,kind:typeof e.kind==='string'?e.kind:'activity',verification:typeof e.verification==='string'?e.verification:'建议安排，具体条件待核实'};
    });
    const date=window.expectedDays.find(d=>d.day===day).date;
    if(date&&raw.date&&raw.date!==date)invalid('返回的日期与本轮指定日序号不对应，请按expectedDays的date填写。');
    out.push({day,date,events,...(typeof raw.note==='string'?{note:raw.note.slice(0,300)}:{})});seen.add(day);
  }
  if([...expected].some(d=>!seen.has(d)))invalid(`第${window.fromDay}至${window.toDay}天必须全部返回，不足信息可注明待安排，不能漏天。`);
  return out.sort((a,b)=>a.day-b.day);
}
function acceptBatch(state,taskId,days,conflicts=[],corrections=[]){
  const plan=ensureProgress(state),byDay=new Map(plan.days.map(d=>[d.day,d]));
  for(const d of days)byDay.set(d.day,clone(d));
  plan.days=[...byDay.values()].sort((a,b)=>a.day-b.day);
  plan.taskIds=[...new Set([...plan.taskIds,taskId])];
  plan.conflicts=[...new Set([...plan.conflicts,...(Array.isArray(conflicts)?conflicts:[]).filter(x=>typeof x==='string')])];
  plan.corrections=[...new Set([...(plan.corrections||[]),...(Array.isArray(corrections)?corrections:[]).filter(x=>typeof x==='string')])];
  plan.complete=plan.totalDays>0&&plan.days.length===plan.totalDays&&plan.days.every((d,i)=>d.day===i+1);
  return plan;
}
function coverage(state){
  const multi=(state.journeyStops||[]).filter(x=>x?.source==='user_constraint').length>1;
  const total=dayCount(state.requirements),days=multi?require('./journey-itinerary.cjs').journeyRouteDays(state):state.artifacts?.['05']?.result?.data?.days||[];
  const indexes=new Set(days.filter(d=>!multi||d.parts?.length).map(d=>dayIndex(d.day,state.requirements)).filter(x=>x>0&&x<=total));
  const missing=[];for(let i=1;i<=total;i++)if(!indexes.has(i)||multi&&days.find(d=>d.day===i)?.routeComplete!==true)missing.push(i);
  const activityDays=days.filter(d=>d.events?.some(e=>!['meal','rest','sleep','transport','traffic'].includes(e.kind))).length;
  const unallocatedDays=days.filter(d=>/待补充|待安排/.test(d.note||'')||d.events?.some(e=>!['meal','rest','sleep'].includes(e.kind)&&(minute(e.start)===null||minute(e.end)===null))).map(d=>dayIndex(d.day,state.requirements));
  return {totalDays:total,calendarDayCount:total,actualDurationDays:total?state.requirements.tripDays:null,plannedDays:indexes.size,complete:total>0&&!missing.length,missingDays:missing,activityDays,unallocatedDays};
}
module.exports={calendar,journeyWindow,journeyDates,planningSignature,ensureProgress,nextWindow,validateBatch,acceptBatch,coverage,dayIndex,minute,ROUTE_BATCH_DAYS};
