'use strict';
// Pure dependency analysis only. This module does not dispatch models, write
// state, upgrade source verification, or accept a late task callback.
const {createHash}=require('node:crypto');
const PERIODS=['AM','PM','EVENING'];
const copy=value=>value===undefined?null:JSON.parse(JSON.stringify(value));
const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])):value??null;
const fingerprint=value=>createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
const pick=(row,keys)=>Object.fromEntries(keys.map(key=>[key,copy(row?.[key])]));
const exactDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const minute=value=>typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)?Number(value.slice(0,2))*60+Number(value.slice(3)):null;
const unique=values=>[...new Set(values)];
const keyFor=row=>`${row.stopId}|${row.day}|${row.date||'unknown'}`;
const validPeriods=row=>PERIODS.filter(p=>row?.periods?.includes(p));
const requirementFields=['departCity','travelDate','travelDateExact','travelTimeIncluded','returnBy','studyDirection','preference','transportMode','studentStage','accessibilityNeeds','dietaryNeeds','pacePreference','allowRepeatSites','planningMode','activityStartDate','activityStartDateExact','returnDate','returnDateExact','arrivalAt','departureAt','schoolNameOrAddress'];
const venueFields=['name','location','suggestedMinutes','durationSource','source','sourceType','verificationLevel','sourceReceiptId','sourceExcerpt','sourceLinks','locationReceiptId','verification'];
const eventFields=['name','kind','period','start','end','endDate','source','sessionId','providerConfirmation','intentOnly','verification'];
function routine(state,stopId,day){
 const entry=state.journeyExecution?.stops?.[stopId],r=entry?.dailyPlan?.routine;
 return r?{...(r.value||{}),...(r.dayOverrides?.[day]||{})}:entry?.venue?.result?.data?.routine||null;
}
function routineDependencies(value,period,previousSleep){
 if(!value)return {unknown:true,...(period==='AM'?{previousSleep}:{})};
 const fields=period==='AM'?['breakfast','lunch','nap']:period==='PM'?['lunch','dinner','nap']:['dinner','sleep','nap'];
 return {...pick(value,fields),...(period==='AM'?{previousSleep}:{} )};
}
function fixedScope(session,rows,state){
 let candidates=rows.filter(row=>session.stopId?row.stopId===session.stopId:session.city?row.city===session.city:(state.journeyExecution?.stops?.[row.stopId]?.selectedSpots||[]).includes(session.venue));
 if(Number.isInteger(session.day))candidates=candidates.filter(row=>row.day===session.day);
 if(exactDate(session.date))candidates=candidates.filter(row=>row.date===session.date);
 const stopIds=unique(candidates.map(row=>row.stopId));return stopIds.length===1?stopIds[0]:null;
}
function sessionOn(row,session){
 const date=exactDate(session.date)?session.date:null,endDate=exactDate(session.endDate)?session.endDate:date,start=minute(session.start),end=minute(session.end);
 if(date){
  if(!row.date)return null;
  if(!endDate||endDate<date||start===null||end===null||endDate===date&&end<=start)return row.date===date?PERIODS:null;
  if(row.date<date||row.date>endDate)return null;
  const low=row.date===date?start:0,high=row.date===endDate?end:1440;
  const ranges={AM:[0,720],PM:[720,1080],EVENING:[1080,1440]};
  return PERIODS.filter(p=>low<ranges[p][1]&&high>ranges[p][0]);
 }
 if(Number.isInteger(session.day)&&session.day===row.day)return start===null||end===null||end<=start?PERIODS:PERIODS.filter(p=>{const ranges={AM:[0,720],PM:[720,1080],EVENING:[1080,1440]};return start<ranges[p][1]&&end>ranges[p][0];});
 return null;
}
function transportDependencies(state,id){
 return (state.journeyLegPlan?.legs||[]).filter(leg=>leg.fromNode===id||leg.toNode===id).map(leg=>{
  const entry=state.journeyExecution?.legs?.[leg.id]||{},candidate=entry.selected||entry.recommended;
  return {leg:pick(leg,['id','signature','fromNode','toNode','from','to','dateRaw','dateExact','mode']),deferred:entry.deferred===true,selected:Boolean(entry.selected),candidate:candidate?pick(candidate,['ref','legId','signature','train','from','to','depart','arrive','providerDepartureDateExact','arrivalDateExact','link','source']):null};
 });
}
function captureRouteDependencies({state={},calendar}={}){
 if(!calendar||!Array.isArray(calendar.stops))return {version:1,valid:false,issues:['controller_calendar_required'],stops:[]};
 const rows=calendar.stops.flatMap(stop=>(stop.expectedDays||[]).map(row=>({...row,stopId:stop.stopId,city:stop.city}))),sessions=(state.fixedSessions||[]).filter(s=>s?.source==='user_constraint'),unbound=[];
 const scopes=new Map(sessions.map((session,index)=>{const id=fixedScope(session,rows,state);if(!id)unbound.push(pick(session,['id','venue','description','day','date','start','end','endDate','required']));return [index,id];}));
 const stops=calendar.stops.map(stop=>{
  const entry=state.journeyExecution?.stops?.[stop.stopId]||{},p=entry.dailyPlan||{},shared={city:stop.city,requirements:pick(state.requirements,requirementFields),transport:transportDependencies(state,stop.stopId),planningPolicy:state.planningPolicy||null,unboundFixed:unbound};
  const days=(stop.expectedDays||[]).map(raw=>{
   const row={...raw,stopId:stop.stopId,city:stop.city},periods=validPeriods(row),periodFingerprints={},parts={};
   const previous=rows.filter(d=>d.day===row.day-1&&validPeriods(d).includes('EVENING')).map(d=>({stopId:d.stopId,day:d.day,date:d.date,sleep:routine(state,d.stopId,d.day)?.sleep??null}));
   for(const period of periods){
    const slot=p.days?.[row.day]?.[period],names=Array.isArray(slot?.names)?slot.names:[],target=p.targets?.overrides?.[row.day]?.[period]??p.targets?.defaults?.[period]??null;
    const fixed=sessions.flatMap((session,index)=>scopes.get(index)===stop.stopId&&sessionOn(row,session)?.includes(period)?[pick(session,['id','venue','description','day','date','start','end','endDate','required'])]:[]);
    parts[period]={allocation:pick(row,['day','date','stopDay','city','periods','allocationUnresolved']),slot:{status:slot?.status??null,names:copy(names),target},routine:routineDependencies(routine(state,stop.stopId,row.day),period,previous),venues:names.map(name=>{const venue=(p.catalog||entry.venue?.result?.data?.candidates||[]).find(v=>v?.name===name);return venue?pick(venue,venueFields):{name,source:'unknown'};}),fixed,isTripTerminal:row.day===calendar.calendarDayCount};
    periodFingerprints[period]=fingerprint({shared,period,...parts[period]});
   }
   const key=keyFor(row),dependencyFingerprint=fingerprint({shared,day:row.day,date:row.date,periods,periodFingerprints});
   return {key,day:row.day,date:row.date??null,stopDay:row.stopDay??null,stopId:stop.stopId,city:stop.city,periods,periodFingerprints,dependencyFingerprint,fixedSessionIds:unique(Object.values(parts).flatMap(part=>part.fixed.map(s=>s.id).filter(Boolean)))};
  });
  return {stopId:stop.stopId,city:stop.city,readyForNewWindows:p.confirmed===true&&p.routine?.confirmed===true&&!p.retainedDayIntents?.some(x=>x.status==='pending'),sharedFingerprint:fingerprint(shared),days};
 });
 return {version:1,valid:true,issues:(calendar.pending||[]).filter(x=>x.blocking).map(x=>x.code||'calendar_conflict'),stops};
}
function planJourneyRouteInvalidation({before,after,beforeCalendar,afterCalendar}={}){
 const previous=captureRouteDependencies({state:before,calendar:beforeCalendar}),next=captureRouteDependencies({state:after,calendar:afterCalendar});
 if(!previous.valid||!next.valid)return {version:1,valid:false,changed:true,issues:unique([...previous.issues,...next.issues]),stops:[]};
 const stopIds=unique([...previous.stops.map(s=>s.stopId),...next.stops.map(s=>s.stopId)]),stops=stopIds.map(stopId=>{
  const a=previous.stops.find(s=>s.stopId===stopId),b=next.stops.find(s=>s.stopId===stopId),changedDays=[],retainedDayKeys=[],removedDays=[];
  for(const row of b?.days||[]){const old=a?.days.find(d=>d.key===row.key),changedPeriods=old?row.periods.filter(p=>old.periodFingerprints[p]!==row.periodFingerprints[p]):row.periods;if(old?.dependencyFingerprint===row.dependencyFingerprint)retainedDayKeys.push(row.key);else changedDays.push({...copy(row),changedPeriods:old?unique([...changedPeriods,...old.periods.filter(p=>!row.periods.includes(p))]):row.periods,reason:!old?'new_or_moved_day':a.sharedFingerprint!==b.sharedFingerprint?'shared_dependency_changed':'day_period_dependency_changed',previousDependencyFingerprint:old?.dependencyFingerprint??null});}
  for(const old of a?.days||[])if(!b?.days.some(row=>row.key===old.key))removedDays.push(copy(old));
  const changed=Boolean(changedDays.length||removedDays.length||!a||!b);
  return {stopId,city:b?.city||a?.city,mode:!b?'removed':!a?'new':changed?'partial':'reuse',changed,readyForNewWindows:Boolean(b?.readyForNewWindows&&!next.issues.length),retainedDayKeys,changedDays,removedDays,previousDays:copy(a?.days||[]),nextDays:copy(b?.days||[]),nextWindows:changedDays.map(row=>({stopId,day:row.day,date:row.date,rebuildPeriods:row.changedPeriods.filter(p=>row.periods.includes(p)),preservePeriods:row.periods.filter(p=>!row.changedPeriods.includes(p)),dependencyFingerprint:row.dependencyFingerprint}))};
 });
 return {version:1,valid:true,changed:stops.some(s=>s.changed),issues:unique([...previous.issues,...next.issues]),stops,downstreamRoles:stops.some(s=>s.changed)?['06','07','08']:[],note:'依赖相同仅代表规划参考结果可候选复用，不代表实时余量、接待或报价仍有效。'};
}
function routeDayFingerprint(day){return fingerprint({...pick(day,['day','date','stopId','city','stopDay','periods','note']),events:(day?.events||[]).map(e=>pick(e,eventFields))});}
function retainValidatedJourneyDays({plan,stopId,route,acceptedBatches=[]}={}){
 const scope=plan?.valid&&plan.stops.find(s=>s.stopId===stopId);if(!scope)return {retainedDays:[],retainedPeriodRows:[],sourceTaskIds:[],nextWindows:[],issues:['invalidation_plan_unavailable']};
 const retainedDays=[],retainedPeriodRows=[],sourceTaskIds=[],issues=[],nextWindows=copy(scope.nextWindows),usedKeys=new Set();
 for(const day of route?.days||[]){
  const old=scope.previousDays.find(d=>d.day===day.day&&d.date===(day.date??null)),now=scope.nextDays.find(d=>d.day===day.day&&d.date===(day.date??null));if(!old||!now||day.stopId!==stopId||day.city!==scope.city)continue;
  const proof=acceptedBatches.find(batch=>batch?.controllerAccepted===true&&batch.status==='completed'&&batch.role==='05'&&batch.stopId===stopId&&batch.city===day.city&&typeof batch.taskId==='string'&&route.taskIds?.includes(batch.taskId)&&batch.days?.some(row=>row.day===day.day&&(row.date??null)===(day.date??null)&&row.dependencyFingerprint===old.dependencyFingerprint&&row.outputFingerprint===routeDayFingerprint(day)));
  if(!proof){issues.push(`第${day.day}天缺少可逐日对应的控制器验收来源，旧整站taskIds不足以证明本日可复用。`);if(!nextWindows.some(w=>w.day===day.day))nextWindows.push({stopId,day:day.day,date:day.date??null,rebuildPeriods:copy(now.periods),preservePeriods:[],dependencyFingerprint:now.dependencyFingerprint,reason:'missing_validated_day_provenance'});continue;}
  usedKeys.add(old.key);
  if(scope.retainedDayKeys.includes(old.key)){retainedDays.push(copy(day));sourceTaskIds.push(proof.taskId);}
  else {const periods=now.periods.filter(p=>old.periodFingerprints[p]===now.periodFingerprints[p]);if(periods.length){sourceTaskIds.push(proof.taskId);retainedPeriodRows.push({day:day.day,date:day.date??null,stopId,city:day.city,periods,events:(day.events||[]).filter(e=>periods.includes(e.period)).map(copy),sourceTaskId:proof.taskId,note:'仅显式属于未变时段的旧事件；餐休及未标时段事件须由控制器重新合并核对。'});}}
 }
 for(const row of scope.nextDays)if(!usedKeys.has(row.key)&&!nextWindows.some(w=>w.day===row.day))nextWindows.push({stopId,day:row.day,date:row.date,rebuildPeriods:copy(row.periods),preservePeriods:[],dependencyFingerprint:row.dependencyFingerprint,reason:'day_output_missing'});
 return {retainedDays:retainedDays.sort((a,b)=>a.day-b.day),retainedPeriodRows,sourceTaskIds:unique(sourceTaskIds),nextWindows:nextWindows.sort((a,b)=>a.day-b.day),issues:unique(issues),unscopedDiagnostics:{conflicts:copy(route?.conflicts||[]),corrections:copy(route?.corrections||[])},diagnosticsRequireReview:Boolean(route?.conflicts?.length||route?.corrections?.length),readyForNewWindows:scope.readyForNewWindows,signatureWasNotRewritten:true};
}
module.exports={captureRouteDependencies,planJourneyRouteInvalidation,retainValidatedJourneyDays,routeDayFingerprint};
