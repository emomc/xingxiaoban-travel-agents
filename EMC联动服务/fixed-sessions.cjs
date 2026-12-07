'use strict';
// Structured user constraints only. No booking API, natural-language parser,
// automatic rescheduling, venue substitution or transfer-time invention.
const {calendar}=require('./itinerary.cjs');
const {protectedWindows}=require('./daily-planning.cjs');
const {checkEventWindows}=require('./event-windows.cjs');
const {dayCount}=require('./duration-calendar.cjs');
const {clockAllowed}=require('./duration-scope.cjs');
const BOOKING_NOTE='固定场次仅为用户明确的参加意向；实际开放、名额、预约和接待确认仍未知。';
const dateInfo=value=>{
  if(value===undefined||value===null||value==='')return {status:'pending',date:null};
  if(typeof value!=='string')return {status:'pending',date:null};
  const m=/^(\d{4})(?:年(\d{1,2})月(\d{1,2})(?:日|号)?|[-/](\d{1,2})[-/](\d{1,2}))$/.exec(value.trim());
  if(!m)return {status:'pending',date:null};
  const date=`${m[1]}-${(m[2]||m[4]).padStart(2,'0')}-${(m[3]||m[5]).padStart(2,'0')}`,d=new Date(date+'T00:00:00Z');
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===date?{status:'resolved',date}:{status:'invalid',date:null};
};
function timeInfo(value){
  if(typeof value!=='string'||!value.trim())return {status:'pending',time:null,minutes:null};
  const m=/^(\d{1,2}):(\d{2})$/.exec(value.trim());if(!m)return {status:'pending',time:null,minutes:null};
  if(Number(m[1])>=24||Number(m[2])>=60)return {status:'invalid',time:null,minutes:null};
  return {status:'resolved',time:m[1].padStart(2,'0')+':'+m[2],minutes:Number(m[1])*60+Number(m[2])};
}
function dayNumber(value){
  if(Number.isSafeInteger(value))return value;
  const m=typeof value==='string'&&/^(?:第)?(\d+)(?:天)?$/.exec(value.trim());return m?Number(m[1]):null;
}
const stamp=(date,minutes)=>Date.parse(date+'T00:00:00Z')+minutes*60000;
const plain=value=>value&&typeof value==='object'&&!Array.isArray(value);
const rawValue=value=>['string','number','boolean'].includes(typeof value)?value:null;
const status=issues=>issues.some(x=>x.kind==='conflict')?'invalid':issues.length?'pending':'resolved';
function normalizeSessions(input){
  const sessions=[],rejected=[],byId=new Map();
  const rows=Array.isArray(input)?input:[];
  for(const[index,row]of rows.entries()){
    if(!plain(row)||row.source!=='user_constraint'){rejected.push({index,code:'untrusted_source',raw:typeof row?.raw==='string'?row.raw:null,message:'未收到用户约束来源的场次，未作为固定安排。'});continue;}
    const id=typeof row.id==='string'&&row.id.trim()?row.id.trim():`session-${index+1}`,date=dateInfo(row.date),endDate=dateInfo(row.endDate),start=timeInfo(row.start),end=timeInfo(row.end),day=dayNumber(row.day),issues=[];
    const s={id,venue:typeof row.venue==='string'?row.venue:'',venueKey:typeof row.venue==='string'?row.venue.trim():'',date:date.date,dateRaw:rawValue(row.date),day,dayRaw:rawValue(row.day),start:start.time,startRaw:rawValue(row.start),end:end.time,endRaw:rawValue(row.end),endDate:endDate.date,endDateRaw:rawValue(row.endDate),startMinutes:start.minutes,endMinutes:end.minutes,source:'user_constraint',required:row.required===true,raw:typeof row.raw==='string'?row.raw:null,bookingClaim:typeof row.bookingClaim==='string'?row.bookingClaim:null,providerConfirmation:'unknown',intentOnly:true,issues};
    const issue=(kind,code,field,message)=>issues.push({kind,code,field,sessionId:id,message});
    if(!s.venueKey||s.venueKey.length>200||/[<>\r\n]/.test(s.venueKey))issue('pending','venue_unresolved','venue','请确认固定场次的完整场馆原名，未替换为其他场馆。');
    if(row.day!==undefined&&row.day!==null&&row.day!==''&&(day===null||day<1||day>10000))issue(day!==null?'conflict':'pending','invalid_day','day','固定场次的日序需要是本行程内的正整数。');
    if(date.status==='invalid')issue('conflict','invalid_date','date','固定场次的年月日不是有效日历日期。');
    else if(!date.date)issue('pending','date_unresolved','date',day>0?'固定场次日期需与已有行程日历对应。':'固定场次的完整日期或明确日序仍待确认。');
    for(const[field,t]of [['start',start],['end',end]])if(t.status==='invalid')issue('conflict','invalid_time',field,'固定场次的起止时刻无效，请确认24小时制HH:mm。');else if(t.status!=='resolved')issue('pending','time_unresolved',field,'固定场次的起止时刻尚未明确，不把上午、下午等猜成钟点。');
    if(row.endDate!==undefined&&row.endDate!==null&&row.endDate!==''&&endDate.status!=='resolved')issue(endDate.status==='invalid'?'conflict':'pending','end_date_unresolved','endDate','跨日场次的结束年月日尚未明确或无效。');
    if(start.status==='resolved'&&end.status==='resolved'){
      if(!s.endDate&&end.minutes<start.minutes)issue('pending','overnight_end_date_required','endDate','场次跨午夜时必须明确结束年月日，未擅自推到次日。');
      else if(!s.endDate&&end.minutes===start.minutes)issue('conflict','zero_length_session','end','场次起止时刻相同，请明确实际结束日期和时刻。');
      else if(s.date&&s.endDate&&stamp(s.endDate,end.minutes)<=stamp(s.date,start.minutes))issue('conflict','end_before_start','endDate','明确的场次结束时间不晚于开始时间。');
    }
    s.description=typeof row.description==='string'?row.description.slice(0,200):null;
    const signature=JSON.stringify([s.venue,s.dateRaw,s.dayRaw,s.startRaw,s.endRaw,s.endDateRaw,s.required]);
    if(byId.has(id)){
      const prior=byId.get(id);if(prior.signature===signature)continue;
      const conflict={kind:'conflict',code:'duplicate_session_id',field:'id',sessionId:id,message:'同一个固定场次编号对应不同条件，请先确认哪一组有效。'};prior.session.issues.push(conflict);prior.session.status='invalid';rejected.push({index,code:conflict.code,raw:s.raw,venue:s.venue,message:conflict.message});continue;
    }
    s.status=status(issues);sessions.push(s);byId.set(id,{signature,session:s});
  }
  const all=sessions.flatMap(s=>s.issues);
  return {sessions,conflicts:[...new Set(all.filter(x=>x.kind==='conflict').map(x=>x.message))],pendingChecks:[...new Set([...all.filter(x=>x.kind==='pending').map(x=>x.message),...rejected.map(x=>x.message),...(sessions.length?[BOOKING_NOTE]:[])])],rejected};
}
function tripCalendar(requirements,days,emit){
  const byDay=new Map(),tripDays=dayCount(requirements)||null;
  const knownBasis=requirements.travelTimeIncluded===true||requirements.travelTimeIncluded===false;
  const computed=knownBasis?calendar(requirements):[];
  for(const row of computed)byDay.set(row.dayIndex,row.date);
  for(const row of Array.isArray(days)?days:[]){const day=dayNumber(row?.day),date=dateInfo(row?.date).date;if(!day||!date)continue;if(byDay.has(day)&&byDay.get(day)!==date)emit('trip_calendar_mismatch',null,'当前日程日期与已有行程日历不一致，需先核对日序和日期。');else byDay.set(day,date);}
  const complete=Boolean(tripDays&&byDay.size>=tripDays&&Array.from({length:tripDays},(_,i)=>i+1).every(day=>byDay.has(day)));
  return {byDay,tripDays,complete};
}
function venueMatches(event,s){
  if(typeof event?.venue==='string')return event.venue.trim()===s.venueKey;
  return typeof event?.name==='string'&&Boolean(s.venueKey)&&event.name.includes(s.venueKey);
}
function checkFixedSessions(input,requirements={},days=[],{routine=null,durationSpec=null}={}){
  requirements=plain(requirements)?requirements:{};
  const normalized=normalizeSessions(input),sessions=normalized.sessions,violations=[],conflicts=[],pending=[...normalized.rejected.map(x=>x.message)],attendance=[];
  const emit=(code,s,message,extra={})=>{const item={code,sessionId:s?.id||null,venue:s?.venue||null,message,...extra};violations.push(item);conflicts.push(message);};
  const cal=tripCalendar(requirements,days,emit),planned=(Array.isArray(days)?days:[]).filter(plain),events=planned.flatMap(day=>(Array.isArray(day.events)?day.events:[]).filter(plain).map((event,index)=>({day,dayIndex:dayNumber(day.day),date:dateInfo(day.date).date,event,index})));
  for(const s of sessions){
    s.resolvedDay=s.day;s.resolvedDate=s.date;
    if(s.day&&cal.byDay.has(s.day)){
      if(s.date&&s.date!==cal.byDay.get(s.day))emit('date_day_mismatch',s,`“${s.venue}”的明确日期与第${s.day}天不一致，未自动改期。`);
      else if(!s.resolvedDate)s.resolvedDate=cal.byDay.get(s.day);
    }
    if(!s.resolvedDay&&s.resolvedDate){const found=[...cal.byDay].filter(([,date])=>date===s.resolvedDate);if(found.length===1)s.resolvedDay=found[0][0];}
    if(s.day&&cal.tripDays&&s.day>cal.tripDays)emit('session_outside_trip',s,`“${s.venue}”的第${s.day}天超出当前${cal.tripDays}天行程。`);
    if(s.resolvedDate&&cal.complete&&![...cal.byDay.values()].includes(s.resolvedDate))emit('session_outside_trip',s,`“${s.venue}”的明确日期不在当前行程日历内。`);
    for(const issue of s.issues){if(issue.code==='date_unresolved'&&s.resolvedDate)continue;if(issue.kind==='conflict')emit(issue.code,s,issue.message,{field:issue.field});else pending.push(`“${s.venue||'未命名场馆'}”：${issue.message}`);}
    if(s.resolvedDate&&!cal.complete)pending.push('行程日历尚未完整，固定场次是否全部在行程范围内仍待核实。');
    s.interval=null;
    if(s.resolvedDate&&s.startMinutes!==null&&s.endMinutes!==null&&!s.issues.some(x=>x.kind==='conflict'||x.code==='overnight_end_date_required'||x.code==='end_date_unresolved')){
      const endDate=s.endDate||s.resolvedDate,startAt=stamp(s.resolvedDate,s.startMinutes),endAt=stamp(endDate,s.endMinutes);
      if(endAt<=startAt)emit('end_before_start',s,'固定场次的结束时间不晚于开始时间。');else s.interval={start:startAt,end:endAt,startDate:s.resolvedDate,endDate};
    }
    if(!s.interval)continue;
    if(s.resolvedDay&&clockAllowed({requirements,durationSpec},s.resolvedDay,s.startMinutes,s.endMinutes)===false)emit('session_outside_duration',s,`“${s.venue}”固定场次不在当前明确的研学时段内，需确认时长或场次，未擅自扩为全天。`);
    const windows=checkEventWindows(requirements,[{day:s.resolvedDay,date:s.resolvedDate,events:[{name:s.venue+'固定场次',start:s.start,end:s.end,endDate:s.endDate||undefined,kind:'activity'}]}]);
    for(const v of windows.violations)emit(v.code==='activity_before_arrival'?'session_before_arrival':v.code==='activity_after_departure'?'session_after_departure':v.code,s,v.message);
    pending.push(...windows.pendingChecks);
    if(routine){
      const base=plain(routine.value)?routine.value:routine,override=routine.dayOverrides?.[s.resolvedDay]||{},protectedTimes=protectedWindows({...base,...override});
      if(!protectedTimes.length)pending.push('餐饮和睡眠时段尚未明确，固定场次与餐休的关系待核实。');
      const from=Date.parse(s.interval.startDate+'T00:00:00Z'),to=Date.parse(s.interval.endDate+'T00:00:00Z');let overlap=false;
      if((to-from)/86400000>366)pending.push('跨越较多日期的场次需要进一步逐日核对餐休，未简化为单日场次。');
      else for(let dayStart=from;dayStart<=to&&!overlap;dayStart+=86400000){const date=new Date(dayStart).toISOString().slice(0,10),dayIndex=[...cal.byDay].find(([,d])=>d===date)?.[0],dailyWindows=protectedWindows({...base,...(routine.dayOverrides?.[dayIndex]||{})});for(const w of dailyWindows)if(Math.max(s.interval.start,dayStart+w.start*60000)<Math.min(s.interval.end,dayStart+w.end*60000)){overlap=true;break;}}
      if(overlap){const message=`“${s.venue}”固定场次与${routine.confirmed===true?'已确认':'尚待确认的'}用餐或睡眠时段重叠，需由用户决定如何调整。`;if(routine.confirmed===true)emit('session_routine_overlap',s,message);else pending.push(message);}
    }else pending.push('餐饮和睡眠时段尚未提供，未擅自确定当地作息。');
    const bound=events.filter(x=>x.event.sessionId===s.id||x.event.fixedSessionId===s.id||Array.isArray(x.event.sessionIds)&&x.event.sessionIds.includes(s.id));
    const possible=bound.length?bound:events.filter(x=>venueMatches(x.event,s));let covered=false,unknown=false;
    for(const row of possible){
      const isBound=bound.includes(row),date=row.date||cal.byDay.get(row.dayIndex),venueOk=venueMatches(row.event,s),start=timeInfo(row.event.start),end=timeInfo(row.event.end),endDate=dateInfo(row.event.endDate).date||date;
      if(isBound&&typeof row.event.venue==='string'&&!venueOk)emit('scheduled_venue_mismatch',s,'固定场次被安排到不同场馆，未替换用户给定的场馆原名。',{day:row.dayIndex,eventIndex:row.index});
      else if(isBound&&!venueOk){unknown=true;pending.push(`“${s.venue}”所绑定活动的场馆名称未能对齐，需明确原名。`);}
      if(isBound&&date&&date!==s.resolvedDate)emit('scheduled_date_mismatch',s,'所绑定活动日期与固定场次日期不同，未自行移动场次。',{day:row.dayIndex,eventIndex:row.index});
      if(!date||start.status!=='resolved'||end.status!=='resolved'||end.minutes<start.minutes&&!row.event.endDate){unknown=true;pending.push(`“${s.venue}”的拟参加活动日期或起止时刻尚未明确。`);continue;}
      const starts=stamp(date,start.minutes),ends=stamp(endDate,end.minutes),covers=venueOk&&starts<=s.interval.start&&ends>=s.interval.end;
      if(covers)covered=true;
      else if(isBound)emit('scheduled_time_mismatch',s,'所绑定活动没有覆盖固定场次的完整时段，未自行改钟点。',{day:row.dayIndex,eventIndex:row.index});
    }
    const datePlanned=planned.some(day=>dateInfo(day.date).date===s.resolvedDate||s.resolvedDay&&dayNumber(day.day)===s.resolvedDay);
    if(s.required&&!covered){if(!datePlanned||unknown||!s.venueKey)pending.push(`必选场次“${s.venue}”尚未明确排入对应日程，不能视为已落实。`);else emit(possible.length?'required_session_not_covered':'required_session_missing',s,`对应日期的日程遗漏或未覆盖必选场次“${s.venue}”，不能默默取消。`);}
    attendance.push({sessionId:s.id,venue:s.venue,status:covered?'planned_intent':unknown||!datePlanned?'pending':'not_scheduled',providerConfirmation:'unknown'});
  }
  const resolved=sessions.filter(s=>s.interval);
  for(let i=0;i<resolved.length;i++)for(let j=i+1;j<resolved.length;j++){const a=resolved[i],b=resolved[j];if(Math.max(a.interval.start,b.interval.start)<Math.min(a.interval.end,b.interval.end))emit('sessions_overlap',a,`固定场次“${a.venue}”与“${b.venue}”时间重叠，不能同时参加。`,{otherSessionId:b.id});else if(a.venueKey!==b.venueKey&&(a.interval.end===b.interval.start||b.interval.end===a.interval.start))pending.push('两个不同场馆的固定场次首尾相接，转场耗时尚未核实，未补入假定分钟数。');}
  if(sessions.length)pending.push(BOOKING_NOTE);
  return {sessions,conflicts:[...new Set(conflicts)],pendingChecks:[...new Set(pending)],rejected:normalized.rejected,violations,attendance};
}
module.exports={normalizeSessions,checkFixedSessions};
