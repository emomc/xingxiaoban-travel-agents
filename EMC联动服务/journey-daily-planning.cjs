'use strict';
// Reuse the single-city dialog in an isolated, compact stop calendar. Stored
// plans use global day keys so the route controller never borrows another stop.
const daily=require('./daily-planning.cjs');
const routes=require('./journey-itinerary.cjs');
const {numberValue}=require('./requirements.cjs');
const {createHash}=require('node:crypto');
const clone=x=>JSON.parse(JSON.stringify(x));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const NUM='[0-9零〇一二两三四五六七八九十百]+';
const DAY=new RegExp('第\\s*('+NUM+')\\s*天','g');
const pendingRetained=p=>(p.retainedDayIntents||[]).filter(r=>r.status==='pending'&&r.names?.length);
function clearRetainedSource(p,row,names){
 const slot=p.days?.[row.originalLocalDay]?.[row.period];if(slot&&(slot.durationConflict||slot.status==='duration_conflict')){slot.names=(slot.names||[]).filter(name=>!names.includes(name));if(!slot.names.length){slot.status='confirmed';delete slot.durationConflict;delete slot.previousDurationStatus;}}
 p.durationConflicts=(p.durationConflicts||[]).map(c=>c.day===row.originalLocalDay&&c.period===row.period?{...c,names:(c.names||[]).filter(name=>!names.includes(name))}:c).filter(c=>c.names?.length);
}
function refreshRetained(p){
 const visits={};for(const slots of Object.values(p.days||{}))for(const slot of Object.values(slots))if(slot.status==='confirmed')for(const name of slot.names||[])visits[name]=(visits[name]||0)+1;
 for(const row of pendingRetained(p))if(row.names.every(name=>(visits[name]||0)>=(row.minimumVisits?.[name]||1))){row.status='reassigned';clearRetainedSource(p,row,row.names);}
 const retained=pendingRetained(p).flatMap(r=>r.names);if(retained.length){p.requiredSpots=[...new Set([...(p.requiredSpots||[]),...retained])];p.confirmed=false;}
}
function calendarFor(state,id){return routes.buildJourneyCalendar(state).stops.find(s=>s.stopId===id)||null;}
function mapFor(state,id){return (calendarFor(state,id)?.expectedDays||[]).map((d,i)=>({localDay:i+1,globalDay:d.day,date:d.date||null,periods:clone(d.periods),stopDay:d.stopDay}));}
function remap(plan,from,to,requirements,spec){
 const p=clone(plan),translate=day=>{const i=from.findIndex(row=>row===Number(day));return i<0?null:to[i];},keys=object=>Object.fromEntries(Object.entries(object||{}).flatMap(([day,value])=>{const d=translate(day);return d===null?[]:[[d,value]];}));
 p.days=keys(p.days);p.targets??={defaults:{AM:null,PM:null,EVENING:null},overrides:{}};p.targets.overrides=keys(p.targets.overrides);if(p.routine)p.routine.dayOverrides=keys(p.routine.dayOverrides);
 for(const key of ['current','pendingSelection'])if(p[key]?.day){const d=translate(p[key].day);if(d===null)delete p[key];else p[key].day=d;}
 if(p.refreshReturnState?.current?.day)p.refreshReturnState.current.day=translate(p.refreshReturnState.current.day);
 p.tripDays=requirements.tripDays;p.calendarDayCount=Math.ceil(requirements.tripDays);p.durationSignature=JSON.stringify({value:requirements.tripDays,specValue:spec?.value??null,days:spec?.days||null});return p;
}
function context(state,id){
 const scope=routes.journeyStopContext(state,id),entry=state.journeyExecution?.stops?.[id];if(!scope||!entry)return null;
 const map=mapFor(state,id),old=entry.dailyProgress?.map||map,days=map.map(d=>({day:d.localDay,portion:d.periods.length===3?'FULL':d.periods.length===1?d.periods[0]:'unknown'})),value=map.reduce((n,d)=>n+(d.periods.length===1?0.5:d.periods.length?1:0),0)||calendarFor(state,id)?.stayDays||map.length;
 const requirements={...scope.requirements,tripDays:value},spec={value,days};scope.requirements=requirements;scope.durationSpec=spec;
 scope.dailyPlan=entry.dailyPlan?remap(entry.dailyPlan,old.map(d=>d.globalDay),old.map(d=>d.localDay),requirements,spec):null;
 if(scope.dailyPlan&&hash(old)!==hash(map)){
  const p=scope.dailyPlan,prior=entry.dailyPlan;p.confirmed=false;p.current=null;p.allowShortfall=false;p.retainedDayIntents??=[];
  const totals={};for(const slots of Object.values(prior.days||{}))for(const slot of Object.values(slots))for(const name of slot.names||[])totals[name]=(totals[name]||0)+1;
  for(const priorDay of old){const next=map.find(d=>d.localDay===priorDay.localDay);for(const[period,slot]of Object.entries(prior.days?.[priorDay.globalDay]||{})){
   if(next?.periods.includes(period)||!slot.names?.length)continue;const key=hash([id,priorDay.globalDay,priorDay.date,period,slot.names]);if(p.retainedDayIntents.some(r=>r.id===key))continue;
   p.retainedDayIntents.push({id:key,stopId:id,source:'retained_user_daily_intent',originalGlobalDay:priorDay.globalDay,originalLocalDay:priorDay.localDay,date:priorDay.date,period,names:clone(slot.names),originalNames:clone(slot.names),minimumVisits:Object.fromEntries(slot.names.map(name=>[name,totals[name]||1])),status:'pending'});
  }}
 }
 scope.selectedSpots=clone(entry.selectedSpots||[]);scope.fixedSessions=(scope.fixedSessions||[]).map(s=>({...s,...(s.day?{day:map.find(d=>d.globalDay===Number(s.day))?.localDay??s.day}:{})}));
 scope.journeyScope.localDays=clone(map);
 scope.selectedSpots=[...new Set([...scope.selectedSpots,...scope.fixedSessions.filter(s=>s.required===true).map(s=>s.venue).filter(Boolean)])];
 scope.awaiting=entry.dailyProgress?.awaiting?clone(entry.dailyProgress.awaiting):null;
 scope.candidateRefresh=entry.dailyProgress?.candidateRefresh?clone(entry.dailyProgress.candidateRefresh):null;
 if(scope.awaiting?.day)scope.awaiting.day=map.find(d=>d.globalDay===Number(scope.awaiting.day))?.localDay??scope.awaiting.day;
 return {scope,entry,map};
}
function persist(state,id,c){
 const entry=c.entry,global=routes.journeyStopContext(state,id),before=hash([entry.dailyPlan,entry.selectedSpots,entry.dailyProgress?.map,entry.transportDayPolicy]);
 if(c.scope.planningPolicy?.transportDaysSource==='explicit_user_choice')entry.transportDayPolicy=c.scope.planningPolicy.transportDays;
 refreshRetained(c.scope.dailyPlan);
 entry.dailyPlan=remap(c.scope.dailyPlan,c.map.map(d=>d.localDay),c.map.map(d=>d.globalDay),global.requirements,global.durationSpec);
 const awaiting=clone(c.scope.awaiting||{kind:'daily_review',questionSpecs:[]});if(awaiting.day)awaiting.day=c.map.find(d=>d.localDay===Number(awaiting.day))?.globalDay??awaiting.day;
 entry.dailyProgress={version:1,map:clone(c.map),awaiting,calendarSignature:hash(c.map),...(c.scope.candidateRefresh?{candidateRefresh:clone(c.scope.candidateRefresh)}:{})};
 const names=daily.selectedNames(c.scope),required=c.scope.dailyPlan.requiredSpots||[];entry.selectedSpots=c.scope.dailyPlan.confirmed?clone(c.scope.selectedSpots):[...new Set([...required,...names])];entry.selectionConfirmed=Boolean(c.scope.dailyPlan.confirmed);entry.selectionSource='user_input';
 return before!==hash([entry.dailyPlan,entry.selectedSpots,entry.dailyProgress.map,entry.transportDayPolicy]);
}
function textFor(state,id,text){
 const stop=state.journeyStops.find(s=>s.id===id),map=mapFor(state,id);return `第${stop.order}站 · ${stop.city}\n\n`+String(text||'').replace(DAY,(_,raw)=>{const d=map.find(x=>x.localDay===numberValue(raw));return d?`全程第${d.globalDay}天（本站第${d.localDay}天）`:`本站第${raw}天`;});
}
function waiting(state,id,c,out){
 const changed=persist(state,id,c),retained=pendingRetained(c.scope.dailyPlan),notice=retained.length?['停留或时段已改变，以下原选择保留为待分配，尚未取消：',...retained.map(r=>`原全程第${r.originalGlobalDay}天／本站第${r.originalLocalDay}天${daily.PERIOD_LABEL[r.period]}：${r.names.join('、')}`),'请指定当前日期时段重新分配；或明确回复“移除待分配意向＋场馆原名”。处理后再确认每日景点。'].join('\n'):'';
 const reply=(notice?'第'+state.journeyStops.find(s=>s.id===id).order+'站：'+notice+'\n\n':'')+textFor(state,id,out.reply);state.awaiting={kind:'journey_daily',stopId:id,questionSpecs:[],questions:[reply]};return {...out,kind:'journey_daily',changed:out.changed||changed,reply,awaiting:state.awaiting,stopId:id};
}
function complete(state,id){const e=state.journeyExecution?.stops?.[id];return Boolean(e?.dailyPlan?.confirmed&&e.dailyPlan.routine?.confirmed&&!pendingRetained(e.dailyPlan).length&&e.dailyProgress?.calendarSignature===hash(mapFor(state,id)));}
function gate(state,id){
 const checked=routes.buildJourneyCalendar(state),blocking=checked.pending.filter(p=>p.blocking);if(blocking.length){const questions=blocking.slice(0,2).map(p=>p.question),awaiting={kind:'journey',stopId:id,questionSpecs:blocking.slice(0,2).map(p=>({field:p.stopId?'journeyStop:'+p.stopId:'journey',stopId:p.stopId||null,kind:'open',question:p.question}))};state.awaiting=awaiting;return {kind:'journey',reply:questions.join('\n'),awaiting};}
 const map=mapFor(state,id),stop=state.journeyStops?.find(s=>s.id===id);if(!stop||!map.length)return {kind:'journey',reply:'本站活动日期或日序尚未分配，请先确认停留时长。',awaiting:{kind:'journey',stopId:id,questionSpecs:[]}};
 if(map.some(d=>!d.periods.length)){const question=`第${stop.order}站${stop.city}的半天安排在本站第几天、上午还是下午？未明确前不自动扩展为全天。`;state.awaiting={kind:'journey',stopId:id,questionSpecs:[{field:'journeyStop:'+id,stopId:id,kind:'open',question}]};return {kind:'journey',reply:question,awaiting:state.awaiting};}
 const c=context(state,id),out=daily.gate(c.scope,c.entry.venue?.result?.data||{});if(!out){persist(state,id,c);return null;}return waiting(state,id,c,out);
}
const barrier=/(?:人数|预算|出发地|目的地|出发日期|研学方向)\s*(?:改|为|是|[:：])|人均(?:不超过|预算)|房间数|住宿晚数|每餐\d+桌|交通方式/;
function resolve(state,raw){
 const ordinal=new RegExp('第\\s*('+NUM+')\\s*站').exec(raw),day=new RegExp('第\\s*('+NUM+')\\s*天').exec(raw),active=state.awaiting?.kind==='journey_daily'?state.awaiting.stopId:null;
 if(ordinal){const stop=state.journeyStops.find(s=>s.order===numberValue(ordinal[1]));return {id:stop?.id||null,ordinal};}
 if(/本站|站内/.test(raw))return {id:active,local:true};
 if(day){const index=numberValue(day[1]),periods=[['AM',/上午|早上/],['PM',/下午/],['EVENING',/晚间|晚上|夜间/]].filter(([,pattern])=>pattern.test(raw)).map(([key])=>key),period=periods.length===1?periods[0]:null,stops=state.journeyStops.filter(s=>mapFor(state,s.id).some(d=>d.globalDay===index&&(!period||d.periods.includes(period))));if(stops.length===1)return {id:stops[0].id};if(active&&stops.some(s=>s.id===active))return {id:active};return {id:null};}
 return {id:active};
}
function handleTurn(state,message){
 const none={handled:false,changed:false,resume:false,consumedSpans:[]},input=String(message||''),start=input.search(/\S/);if(start<0||!state.journeyStops?.length)return none;
 // Each explicit station/day clause keeps its own ordinal vocabulary. In
 // particular, a later “本站第1天” cannot turn an earlier global day into a
 // local day or make both clauses write the first station's plan.
 const anchors=[...input.matchAll(new RegExp('第\\s*'+NUM+'\\s*(?:站|天)','g'))],pieces=[];
 if(anchors.length>1){
  for(const sentence of input.matchAll(/[^；;。\n]+/g)){
   const cuts=[0,...[...sentence[0].matchAll(new RegExp('[，,]\\s*(?=第\\s*'+NUM+'\\s*站)','g'))].map(m=>m.index+m[0].length),sentence[0].length];
   for(let n=0;n<cuts.length-1;n++)if(cuts[n+1]>cuts[n])pieces.push({index:sentence.index+cuts[n],raw:sentence[0].slice(cuts[n],cuts[n+1])});
  }
 }
 if(pieces.length>1){
  const handled=[];for(const part of pieces){const out=handleTurn(state,part.raw);if(out.handled)handled.push({...out,consumedSpans:out.consumedSpans.map(span=>({...span,start:span.start+part.index,end:span.end+part.index}))});}
  if(!handled.length)return none;const last=handled.at(-1);return {...last,handled:true,changed:handled.some(x=>x.changed),reply:handled.map(x=>x.reply).filter(Boolean).join('\n\n'),consumedSpans:handled.flatMap(x=>x.consumedSpans)};
 }
 let raw=input.trim(),end=start+raw.length;const cut=raw.search(/[，,；;。\n]\s*(?=(?:人数|预算|出发地|目的地|出发日期|研学方向)\s*(?:改|为|是|[:：])|人均(?:不超过|预算)|交通方式)/);if(cut>=0){raw=raw.slice(0,cut).trimEnd();end=start+raw.length;}
 const active=state.awaiting?.kind==='journey_daily',explicit=new RegExp('(?:第\\s*'+NUM+'\\s*天.*(?:上午|早上|下午|晚间|晚上|夜间)|(?:早餐|午餐|晚餐|睡眠|午休).{0,15}\\d{1,2}:\\d{2})').test(raw);
 if(!active&&!explicit)return none;
 const target=resolve(state,raw),c=target.id&&context(state,target.id),consume=()=>[{start,end,raw:input.slice(start,end)}];
 if(!c){if(!explicit)return none;return {handled:true,changed:false,resume:false,invalidation:'journey_daily',reply:'这一天对应多个城市或尚未分配，请明确“第几站”，再指定全程第几天或本站第几天。',consumedSpans:consume()};}
 if(barrier.test(raw)&&!c.scope.dailyPlan?.manualEntry)return none;
 let local=raw;if(target.ordinal)local=local.slice(target.ordinal.index+target.ordinal[0].length).replace(/^[：:\s]+/,'');const localDay=/本站|站内/.test(local);local=local.replace(/本站|站内|全程|全局/g,'');
 if(!localDay)local=local.replace(DAY,(_,n)=>{const mapped=c.map.find(d=>d.globalDay===numberValue(n));return mapped?'第'+mapped.localDay+'天':'第0天';});
 if(!c.scope.dailyPlan?.routine||!c.scope.awaiting?.kind?.startsWith('daily_'))daily.gate(c.scope,c.entry.venue?.result?.data||{});
 if(!c.scope.dailyPlan.routine?.confirmed)c.scope.awaiting={kind:'daily_routine',questionSpecs:[]};
 else if(daily.missingTarget(c.scope)&&!c.scope.dailyPlan.targetProposal)c.scope.awaiting={kind:'daily_targets',questionSpecs:[]};
 else if(!active||c.scope.dailyPlan.confirmed)c.scope.awaiting={kind:'daily_review',questionSpecs:[]};
 if(/取消必选|不再必选/.test(local)&&c.scope.fixedSessions.some(s=>s.required&&local.includes(s.venue))){return {handled:true,changed:false,resume:false,invalidation:'journey_daily',reply:'该场馆有保留中的必选固定课程。若要取消，请明确课程名称或场次；原固定课程未改动。',consumedSpans:consume()};}
 const removal=/^(?:移除|删除|取消)(?:全部)?(?:待分配意向|移出日景点|待分配景点)\s*[：:]?\s*(.*)$/.exec(local);
 if(removal){
  const rows=pendingRetained(c.scope.dailyPlan),names=[...new Set(rows.flatMap(r=>r.names).filter(name=>removal[1].includes(name)||/全部/.test(local)&&!removal[1]))],locked=names.filter(name=>c.scope.fixedSessions.some(s=>s.required&&s.venue===name));
  if(!names.length||locked.length)return {handled:true,changed:false,resume:false,invalidation:'journey_daily',reply:locked.length?'该名称有保留中的固定课程，请明确修改课程场次；原意向未删除。':'请填写待分配意向中的场馆原名，其他选择保留。',consumedSpans:consume()};
  for(const row of rows){clearRetainedSource(c.scope.dailyPlan,row,names);row.names=row.names.filter(name=>!names.includes(name));if(!row.names.length){row.status='removed_by_user';row.resolutionRaw=raw;}}
  const stillUsed=new Set(daily.selectedNames(c.scope));c.scope.dailyPlan.requiredSpots=(c.scope.dailyPlan.requiredSpots||[]).filter(name=>!names.includes(name)||stillUsed.has(name));c.scope.dailyPlan.confirmed=false;c.scope.awaiting={kind:'daily_review',questionSpecs:[]};const next=daily.gate(c.scope)||{reply:'请确认更新后的每日景点。'};return {...waiting(state,target.id,c,{...next,changed:true,reply:'已按原话移除待分配意向：'+names.join('、')+'。\n'+next.reply}),handled:true,resume:false,invalidation:'journey_daily',consumedSpans:consume()};
 }
 if(c.scope.dailyPlan.manualEntry&&!new RegExp('^第\\s*'+NUM+'\\s*天').test(local)&&!/^(?:自己填写|手动填写|手填|确认|确认本时段|确认每日景点|确认数量|保留原选择|继续规划|结束)[。！!\s]*$/.test(local)&&!/^(?:取消|删除|移除|清空|不要|不去|重新选择)/.test(local)){
  const names=local.split(/[、，,]/).map(n=>n.trim()).filter(Boolean);if(names.length&&names.every(n=>n.length>=2&&n.length<=100&&!/[<>]/.test(n))){daily.mergeCatalog(c.scope,names.map(name=>({name,source:'user_input',verificationLevel:'user_input',verification:'用户手填原名；存在性、开放和团体接待待核实'})));c.scope.dailyPlan.optionIds=[...new Set([...(c.scope.dailyPlan.optionIds||[]),...names.map(name=>c.scope.dailyPlan.catalog.find(x=>x.name===name).id)])];c.scope.dailyPlan.manualEntry=false;local=names.map(name=>c.scope.dailyPlan.optionIds.indexOf(c.scope.dailyPlan.catalog.find(x=>x.name===name).id)+1).join('、');}
 }
 const out=daily.handle(c.scope,local);if(!out.handled)return none;refreshRetained(c.scope.dailyPlan);if(out.resumeRole==='04'&&pendingRetained(c.scope.dailyPlan).length){delete out.resumeRole;c.scope.dailyPlan.confirmed=false;out.reply='原移出日期的选择仍待分配或明确移除，不能确认整套每日景点。';}const wrapped=waiting(state,target.id,c,out);let resume=out.resumeRole==='04';
 if(out.resumeRole==='03'){c.entry.excludeNames=[...new Set([...(c.entry.excludeNames||[]),...(c.scope.candidateRefresh?.excludeNames||[])])];c.entry.venueRefresh=(c.entry.venueRefresh||0)+1;c.entry.venue=null;c.entry.selectionConfirmed=false;resume=true;}
 if(resume)state.awaiting=null;
 return {...wrapped,handled:true,resume,invalidation:'journey_daily',consumedSpans:consume()};
}
function project(state,id){
 const entry=state.journeyExecution?.stops?.[id],map=mapFor(state,id);if(!entry?.dailyPlan)return null;
 return {confirmed:entry.dailyPlan.confirmed,city:entry.city,routine:clone(entry.dailyPlan.routine),targets:clone(entry.dailyPlan.targets),days:clone(entry.dailyPlan.days),allowedDays:clone(map),note:'仅本站每日选择；作息是团队建议或用户确认意向，不是当地开放承诺。'};
}
function applyChoices(state,id,days){
 const p=state.journeyExecution?.stops?.[id]?.dailyPlan;if(!p)return {days,issues:[]};const issues=[],scope=routes.journeyStopContext(state,id),known=[...new Set([...(p.catalog||[]).map(x=>x.name),...(state.journeyExecution.stops[id].selectedSpots||[])])];
 const out=days.map(day=>{const slots=p.days?.[day.day]||{},choices=daily.PERIODS.flatMap(period=>slots[period]?.status==='confirmed'?(slots[period].names||[]).map(name=>({name,period})):[]),used=new Set(),windows=daily.activityWindows(scope,day.day),events=[];
  for(const event of day.events||[]){
   const matches=known.filter(name=>event.name?.includes(name)),basic=/^(?:早餐|午餐|晚餐|早饭|午饭|晚饭|睡眠|睡觉|休息|午休)(?:$|[（(])/.test(event.name||'')&&/^(?:meal|rest|sleep)$/.test(event.kind||''),transport=/^(?:transport|traffic)$/.test(event.kind||'')&&!matches.length;
   if(basic||transport){events.push(event);continue;}
   const approved=choices.find(c=>!used.has(c.period+'\0'+c.name)&&matches.includes(c.name));if(!approved){issues.push(`第${day.day}天“${event.name}”不属于本站本日已确认选择，已撤出，未用其他日期的场馆填补。`);continue;}
   const key=approved.period+'\0'+approved.name;used.add(key);const clock=v=>typeof v==='string'&&/^\d{2}:\d{2}$/.test(v)?Number(v.slice(0,2))*60+Number(v.slice(3)):null,start=clock(event.start),end=clock(event.end),window=windows[approved.period],outside=start!==null&&end!==null&&window&&(start<window.start||end>window.end||end<=start);
   events.push({...event,period:approved.period,...(outside?{start:null,end:null,verification:'用户已选本时段意向；模型钟点不符所选时段，实际钟点待核实'}:{})});
  }
  for(const choice of choices){const key=choice.period+'\0'+choice.name;if(used.has(key))continue;events.push({name:choice.name,period:choice.period,kind:'activity',start:null,end:null,source:'user_selected_daily_intent',verification:'用户已选本站本日时段；实际开放、交通和预约待核实'});issues.push(`第${day.day}天${daily.PERIOD_LABEL[choice.period]}“${choice.name}”已按用户确认意向补回，未补具体钟点或接待事实。`);}
  return {...day,events};});return {days:out,issues};
}
module.exports={gate,handleTurn,complete,project,applyChoices};
