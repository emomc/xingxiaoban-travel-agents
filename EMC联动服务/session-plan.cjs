'use strict';
// Controller-owned projection of genuine user constraints. This module never
// changes the constraints, books a session, or adopts model booking metadata.
const {checkFixedSessions}=require('./fixed-sessions.cjs');
const daily=require('./daily-planning.cjs');
const {minute}=require('./itinerary.cjs');
const plain=value=>value&&typeof value==='object'&&!Array.isArray(value);
const unique=items=>[...new Set(items.filter(x=>typeof x==='string'&&x))];
function routineProfile(state){
  const routine=state?.dailyPlan?.routine;
  if(routine?.confirmed===true)return {value:plain(routine.value)?{...routine.value}:{},dayOverrides:plain(routine.dayOverrides)?routine.dayOverrides:{},confirmed:true};
  if(state?.requirements?.planningMode!=='draft')return null;
  const proposal=state.artifacts?.['03'],checked=daily.validateRoutine(proposal?.stale?null:proposal?.result?.data?.routine);
  return {value:checked.ok?checked.value:{...daily.DEFAULT_ROUTINE},confirmed:false};
}
function fixedReview(state={},days=[]){
  return checkFixedSessions(Array.isArray(state.fixedSessions)?state.fixedSessions:[],state.requirements||{},Array.isArray(days)?days:[],{durationSpec:state.durationSpec||null,routine:routineProfile(state)});
}
function sameDay(day,session){
  if(!plain(day))return false;
  if(day.date&&day.date!==session.resolvedDate)return false;
  if(day.day!=null&&Number(day.day)!==session.resolvedDay)return false;
  return Boolean(day.date&&day.date===session.resolvedDate||day.day!=null&&session.resolvedDay&&Number(day.day)===session.resolvedDay);
}
function complete(session){
  return Boolean(session?.interval&&session.venueKey&&session.resolvedDate&&session.start&&session.end&&!session.issues.some(i=>i.code!=='date_unresolved'||!session.resolvedDate));
}
function exactEvent(day,event,session){
  if(!plain(event)||!complete(session)||event.sessionId!==session.id||event.venue!==session.venue||!sameDay(day,session))return false;
  if(event.date!=null&&event.date!==session.resolvedDate||event.day!=null&&Number(event.day)!==session.resolvedDay)return false;
  return event.start===session.start&&event.end===session.end&&(event.endDate||null)===(session.endDate||null);
}
function trustedFixedEvent(state={},day,event){
  const check=fixedReview(state,plain(day)?[{...day,events:[]}]:[]);
  return check.sessions.some(s=>exactEvent(day,event,s));
}
const OMIT=new Set(['required_session_missing','required_session_not_covered','scheduled_venue_mismatch','scheduled_date_mismatch','scheduled_time_mismatch']);
function blockedSessions(review){
  const ids=new Set();let global=false;
  for(const issue of review.violations||[]){if(OMIT.has(issue.code))continue;if(!issue.sessionId)global=true;else ids.add(issue.sessionId);if(issue.otherSessionId)ids.add(issue.otherSessionId);}
  return {ids,global};
}
function canonicalEvent(s){
  return {name:s.venue+(s.description?'｜'+s.description:'｜固定场次'),venue:s.venue,date:s.resolvedDate,day:s.resolvedDay,start:s.start,end:s.end,...(s.endDate?{endDate:s.endDate}:{}),kind:'activity',sessionId:s.id,source:'user_constraint',providerConfirmation:'unknown',intentOnly:true,required:s.required,...(s.bookingClaim?{bookingClaim:s.bookingClaim}:{}),verification:'用户明确的固定场次意向；开放、名额与实际预约接待仍待核实'};
}
function scrubModelMetadata(raw){
  const out={...raw};for(const key of ['sessionId','fixedSessionId','sessionIds','providerConfirmation','intentOnly','isBooked','bookingConfirmed','bookingClaim'])delete out[key];
  if(out.source==='user_constraint')delete out.source;return out;
}
function isRoutineOrTransport(e){return /^(?:meal|rest|sleep|transport|traffic)$/.test(e.kind||'')||/^(?:早餐|午餐|晚餐|早饭|午饭|晚饭|睡眠|睡觉|休息|午休)$/.test(e.name||'');}
function matchesVenue(event,session){return typeof event.venue==='string'?event.venue.trim()===session.venueKey:typeof event.name==='string'&&event.name.includes(session.venueKey);}
function replacesVisit(event,session){
  // A shared venue does not make lunch, a transfer or another named activity
  // the same event. Keep those rows and let the overlap checks below handle
  // genuine timing conflicts without silently cancelling the user's intent.
  if(isRoutineOrTransport(event))return false;
  if(event.sessionId===session.id||event.fixedSessionId===session.id)return true;
  if(!matchesVenue(event,session)||typeof event.name!=='string')return false;
  const name=event.name.trim(),description=typeof session.description==='string'?session.description.trim():'';
  if(description&&name.includes(description))return true;
  const remainder=name.replace(session.venueKey,'').replace(/[\s｜|·：:，,、（）()\-—]/g,'');
  return remainder===''||/^(?:参观|补参观|补充参观|再次参观|继续参观|游览|探访|走访|考察|访馆|观察|参观学习|参观体验|参观活动)$/.test(remainder);
}
function eventInterval(day,event){
  const date=event.date||day.date,start=minute(event.start),end=minute(event.end);if(!/^\d{4}-\d{2}-\d{2}$/.test(date||'')||start===null||end===null||end<start&&!event.endDate)return null;
  const a=Date.parse(date+'T00:00:00Z')+start*60000,b=Date.parse((event.endDate||date)+'T00:00:00Z')+end*60000;return Number.isFinite(a)&&Number.isFinite(b)&&b>a?{start:a,end:b}:null;
}
function overlaySessions(state={},days=[]){
  const input=Array.isArray(days)?days:[],calendarOnly=input.filter(plain).map(day=>({...day,events:[]})),review=fixedReview(state,calendarOnly),blocked=blockedSessions(review),issues=[];
  // Missing model rows and incorrect model binding are what this projection
  // repairs; genuine time/routine/calendar conflicts remain unresolved.
  issues.push(...review.violations.filter(x=>!OMIT.has(x.code)).map(x=>x.message),...review.pendingChecks);
  const eligible=review.sessions.filter(s=>s.required&&complete(s)&&!blocked.global&&!blocked.ids.has(s.id));
  const out=input.filter(plain).map(day=>{
    const locked=eligible.filter(s=>sameDay(day,s)),events=[];
    for(const raw of Array.isArray(day.events)?day.events:[]){
      if(!plain(raw))continue;
      if(locked.some(s=>replacesVisit(raw,s)))continue; // Replace only the same session or a generic model visit.
      const actual=review.sessions.find(s=>exactEvent(day,raw,s)),isBlocked=actual&&(blocked.global||blocked.ids.has(actual.id));
      const event=actual&&!isBlocked?canonicalEvent(actual):scrubModelMetadata(raw);
      const bound=review.sessions.find(s=>raw.sessionId===s.id||raw.fixedSessionId===s.id),invalidBinding=bound&&!exactEvent(day,raw,bound);
      if(isBlocked||invalidBinding){
        events.push({...event,start:null,end:null,verification:'原建议未与用户固定场次约束对齐，已撤回钟点并保留场馆意向，待核对重排'});issues.push(`第${day.day||'?'}天“${event.name||event.venue||'活动'}”的固定场次关联不符或存在冲突，已保留意向并撤回原建议钟点。`);continue;
      }
      const interval=eventInterval(day,event),overlap=interval&&eligible.find(s=>Math.max(interval.start,s.interval.start)<Math.min(interval.end,s.interval.end));
      if(overlap&&!actual){
        if(isRoutineOrTransport(event)){events.push(event);issues.push(`第${day.day||'?'}天“${event.name||'餐休或交通'}”与固定场次“${overlap.venue}”重叠，需由用户确认调整，未自行改动餐休或交通。`);}
        else {events.push({...event,start:null,end:null,verification:'原建议时刻与用户固定场次冲突，已撤回钟点并保留场馆意向，待重排'});issues.push(`第${day.day||'?'}天“${event.name||event.venue||'活动'}”与固定场次“${overlap.venue}”冲突，已撤回原建议钟点，场馆意向保留待重排。`);}
      }else events.push(event);
    }
    for(const s of locked)events.push(canonicalEvent(s));
    events.sort((a,b)=>(minute(a.start)??1440)-(minute(b.start)??1440));return {...day,events};
  });
  return {days:out,issues:unique(issues)};
}
module.exports={fixedReview,trustedFixedEvent,overlaySessions};
