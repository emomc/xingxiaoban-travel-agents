'use strict';
// Controller-only scoped progress. No model can select a city, assign a venue
// to another city, complete another scope, or supply transport evidence here.
const {createHash}=require('node:crypto');
const {numberValue}=require('./requirements.cjs');
const clone=x=>JSON.parse(JSON.stringify(x));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const stops=s=>(s.journeyStops||[]).filter(x=>x?.source==='user_constraint');
const legs=s=>s.journeyLegPlan?.legs||[];
const unique=x=>[...new Set(x.filter(Boolean))];
const journeyDaily=require('./journey-daily-planning.cjs');
function cityEvidenceMismatch(row,targetCity,state){
 const base=value=>String(value||'').trim().replace(/(?:市|盟|自治州)$/,''),target=base(targetCity);
 if(!target)return true;
 for(const value of [row?.city,row?.source?.city])if(typeof value==='string'&&value.trim()&&base(value)!==target)return true;
 const texts=[row?.location,row?.address,row?.source?.quote].filter(x=>typeof x==='string');
 for(const sourceText of texts){
  const text=sourceText.replace(/\*\*|__|`/g,'');
  for(const m of text.matchAll(/(?:所在城市|城市)\s*[：:]\s*([^\s，,。；;｜|]+)/g))if(!m[1].includes(target))return true;
  for(const m of text.matchAll(/(?:所在城市|所在地|城市|地址)\s*[：:]\s*([^\s，,。；;｜|]+)/g)){
   const place=m[1];if(!place.includes(target)&&(/(?:市|盟|自治州)/.test(place)||stops(state).some(s=>s.city&&base(s.city)!==target&&place.startsWith(base(s.city)))))return true;
  }
  // A raw address explicitly starts with another confirmed stop. A search for
  // this city is not evidence that an unrelated hit belongs to it.
  if(stops(state).some(s=>s.city&&base(s.city)!==target&&new RegExp('^(?:地址[：:]\\s*)?'+base(s.city).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?:市|盟|自治州|[区县])').test(text)))return true;
 }
 return false;
}
function namedReceiptScopes(material,name){
 if(typeof material!=='string'||typeof name!=='string'||!name)return [];
 const clean=value=>String(value||'').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/\*\*|__|`/g,'').trim(),out=[];let current=null,headers=null;
 const finish=()=>{if(current?.matched)out.push(current.lines.join('\n'));current=null;};
 for(const line of material.split(/\r?\n/)){
  const text=line.trim();
  if(/^\|.*\|$/.test(text)){
   finish();const cells=text.slice(1,-1).split('|').map(clean);if(cells.some(c=>/^(?:城市|所在城市|地址|位置|地点)$/.test(c))){headers=cells;continue;}if(cells.every(c=>/^:?-+:?$/.test(c)))continue;
   if(cells.some(c=>c===name||c.startsWith(name+' '))){const city=headers?.findIndex(c=>/^(?:城市|所在城市)$/.test(c)),address=headers?.findIndex(c=>/^(?:地址|位置|地点)$/.test(c));out.push([line,city>=0?'城市：'+cells[city]:'',address>=0?'地址：'+cells[address]:''].filter(Boolean).join('\n'));}continue;
  }
  if(text)headers=null;
  const heading=/^\s*#{1,6}\s+(.+)/.exec(line),bold=/^\s*(?:\d+[.．、)）]\s*)?\*\*([^*]+)\*\*/.exec(line),linked=/^\s*(?:\d+[.．、)）]\s*)?\[([^\]]+)\]\(https?:\/\/[^)]+\)/.exec(line),numbered=/^\s*\d+[.．、)）]\s*([^：:\n]{2,100})(?:[：:]|$)/.exec(line);
  let title=clean(heading?.[1]||bold?.[1]||linked?.[1]||numbered?.[1]||'');
  if(/^(?:城市|所在城市|所在地|地址|位置|地点|详细地址|开放时间|营业时间|门票|票价|费用|价格|交通)(?:\s*[：:]|$)/.test(title))title='';
  if(!title&&clean(line)===name)title=name;
  if(title){finish();current={matched:title===name||title.includes(name),lines:[line]};}
  else if(current)current.lines.push(line);
  else if(line.includes(name))out.push(line);
 }
 finish();return out;
}
function receiptCityConflict(row,targetCity,state,receipts){
 if(typeof targetCity!=='string'||!targetCity.trim())return false;
 const ids=new Set([row?.source?.receiptId,row?.sourceReceiptId,row?.locationReceiptId].filter(Boolean)),matched=(Array.isArray(receipts)?receipts:[]).filter(receipt=>!ids.size||ids.has(receipt.receiptId));
 return matched.some(receipt=>{const payload=receipt.payload||receipt;if(payload.ok!==true)return false;return [payload.markdown,payload.summary].flatMap(raw=>namedReceiptScopes(raw,row?.name)).some(raw=>cityEvidenceMismatch({source:{quote:raw}},targetCity,state));});
}
function reviewLegHardTiming(state,{stopId=null}={}){
 const {parseBoundary}=require('./event-windows.cjs'),conflicts=[],pendingChecks=[],stamp=(date,time)=>{if(!require('./travel-dates.cjs').exactDate(date)||typeof time!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))return null;return Date.parse(date+'T'+time+':00Z');};
 for(const leg of legs(state)){
  if(stopId&&leg.fromNode!==stopId&&leg.toNode!==stopId)continue;
  const entry=state.journeyExecution?.legs?.[leg.id],saved=entry?.selected||entry?.recommended,o=saved?.legId===leg.id&&saved.signature===leg.signature&&saved.source?.receiptId&&entry.signature===leg.signature?saved:null;
  for(const[kind,field]of [['arrival','leg_arrivalAt'],['departure','leg_departureAt']]){
   const raw=leg.hardConditions?.[field];if(typeof raw!=='string'||!raw.trim())continue;
   // The field is already bound to this leg by explicit user evidence. Reword
   // departure actions only for the existing boundary parser; preserve raw.
   const parsed=parseBoundary(kind==='departure'?raw.replace(/出发|发车|启程|动身|起飞/g,'离开'):raw,{kind}),label=`第${leg.order}段${leg.from}→${leg.to}${kind==='arrival'?'抵达':'出发'}`;
   if(parsed.status!=='resolved'){pendingChecks.push(label+'要求已保留，完整年月日或唯一钟点待明确：'+parsed.reason);continue;}
   const actual=stamp(kind==='arrival'?o?.arrivalDateExact:o?.providerDepartureDateExact,kind==='arrival'?o?.arrive:o?.depart),expected=stamp(parsed.date,parsed.time),before=/之前|以前|不晚于|最晚|截至|截止|(?:点|时|:\d{2})(?:\d{1,2}分?|半|一刻|三刻)?\s*前/.test(raw),after=/之后|以后|不早于|最早|(?:点|时|:\d{2})(?:\d{1,2}分?|半|一刻|三刻)?\s*后/.test(raw);
   if(before&&after){pendingChecks.push(label+'原话含不同方向的时刻界限，请明确；未自动选取一个。');continue;}
   if(actual===null){pendingChecks.push(label+'要求已记录，但本段供应方实际'+(kind==='arrival'?'到达':'出发')+'日期时刻未知，未借查询日期或其他腿补齐。');continue;}
   if(before?actual>expected:after?actual<expected:actual!==expected)conflicts.push(label+'参考时刻不符合用户明确的'+parsed.date+' '+parsed.time+(before?'之前':after?'之后':'')+'要求，不能套用其他城市或交通腿。');
   pendingChecks.push(label+'参考到站与实际场馆或最终地点抵达不同，进出站和接驳仍待核实。');
  }
 }
 return {conflicts:unique(conflicts),pendingChecks:unique(pendingChecks)};
}
function reviewTiming(state,options={}){
 const base=require('./journey-itinerary.cjs').reviewJourneyTiming(state,options),scoped=reviewLegHardTiming(state,options),conflicts=unique([...base.conflicts,...scoped.conflicts]);return {...base,conflicts,pendingChecks:unique([...base.pendingChecks,...scoped.pendingChecks]),verification:conflicts.length?'conflict':'pending'};
}
function ensure(state){
 const execution=state.journeyExecution??={version:1,stops:{},legs:{}};execution.stops??={};execution.legs??={};
 for(const stop of stops(state)){
  const prior=execution.stops[stop.id];if(!prior||prior.city!==stop.city){execution.stops[stop.id]={city:stop.city,selectedSpots:[],selectionConfirmed:false,selectionSource:null,venue:null,route:null,budget:null,...(prior?{previousCityIntent:{city:prior.city,selectedSpots:prior.selectedSpots||[]}}:{})};}
  const e=execution.stops[stop.id];e.selectedSpots??=[];
  const signature=entitySignature(state,'city_venues',stop.id);if(e.venue&&e.venue.signature!==signature)e.venue.stale=true;
  const budgetSignature=entitySignature(state,'city_budget',stop.id);if(e.budget&&e.budget.signature!==budgetSignature)e.budget.stale=true;
 }
 for(const leg of legs(state)){
  let e=execution.legs[leg.id];if(!e||e.signature!==leg.signature){execution.legs[leg.id]={signature:leg.signature,artifact:null,options:[],selected:null,recommended:null,deferred:false,...(e?.selected?{previousSelection:{ref:e.selected.ref,from:e.selected.from,to:e.selected.to,status:'stale_user_intent'}}:{})};}
 }
 for(const id of Object.keys(execution.stops))if(!stops(state).some(s=>s.id===id))delete execution.stops[id];
 for(const id of Object.keys(execution.legs))if(!legs(state).some(s=>s.id===id))delete execution.legs[id];
 state.selectedSpots=unique([...Object.values(execution.stops).flatMap(e=>e.selectedSpots||[]),...(state.fixedSessions||[]).filter(s=>s.source==='user_constraint'&&s.required).map(s=>s.venue),...(state.journeyUnscopedSelections||[])]);
 return execution;
}
function entitySignature(state,kind,id){
 const r=state.requirements||{},stop=stops(state).find(s=>s.id===id),entry=state.journeyExecution?.stops?.[id]||{};
 if(kind==='transport_leg')return require('./journey-legs.cjs').buildJourneyLegs(state).legs.find(l=>l.id===id)?.signature||null;
 if(kind==='city_route')return require('./journey-itinerary.cjs').nextJourneyRouteWindow(state,id)?.signature||entry.route?.signature||null;
 const relevant={city:stop?.city,studyDirection:r.studyDirection,studentStage:r.studentStage,accessibilityNeeds:r.accessibilityNeeds,dietaryNeeds:r.dietaryNeeds,pacePreference:r.pacePreference,preference:r.preference};
 return hash(kind==='city_venues'?{kind,id,...relevant,refresh:entry.venueRefresh||0}:{kind,id,...relevant,dates:[stop?.startDateExact,stop?.endDateExact],groupSize:r.groupSize,selectedSpots:entry.selectedSpots,dailyChoices:entry.dailyPlan?.days||null,dailyConfirmed:entry.dailyPlan?.confirmed||false,quantities:entry.costQuantities,selections:entry.costSelections,budget:r.budget,budgetLimit:r.budgetLimit,budgetBasis:r.budgetBasis,budgetScope:(state.budgetScope?.decisions||[]).filter(d=>d.source==='user_text'&&d.status==='confirmed'&&(d.stopId===null||d.stopId===id))});
}
function descriptor(state,{tripId,conditionRevision=state.conditionRevision}={}){
 const execution=ensure(state),draft=state.requirements?.planningMode==='draft',make=(role,kind,row,target,extras={})=>({role,journeyTask:{kind,...(kind==='transport_leg'?{legId:row.id}:{stopId:row.id}),signature:entitySignature(state,kind,row.id),target,tripId,conditionRevision,...extras}});
 for(const stop of stops(state)){
  if(!stop.city)return {pause:{kind:'journey',status:'needs_input',question:`第${stop.order}站去哪座城市？请按站序明确。`}};
  const entry=execution.stops[stop.id];if(!entry.venue?.complete||entry.venue.stale)return make('03','city_venues',stop,{city:stop.city,selectedSpots:entry.selectedSpots,excludeNames:entry.excludeNames||[]});
  if(!draft&&!journeyDaily.complete(state,stop.id)){const next=journeyDaily.gate(state,stop.id);if(next)return {pause:{kind:next.kind,stopId:stop.id,status:'needs_input',question:next.reply,awaiting:next.awaiting}};}
 }
 for(const leg of legs(state)){
  const entry=execution.legs[leg.id];if(!leg.from||!leg.to)return {pause:{kind:'journey',status:'needs_input',question:`第${leg.order}段起终点尚未明确，请先确认各站及返回城市。`}};
  if(!leg.dateExact&&!draft)return {pause:{kind:'journey',legId:leg.id,status:'needs_input',question:`第${leg.order}段${leg.from}→${leg.to}实际哪年哪月哪日出发？`}};
  if(!entry.artifact?.complete)return make('04','transport_leg',leg,{fromCity:leg.from,toCity:leg.to,departureDateExact:leg.dateExact,transportMode:leg.mode},{leg:clone(leg)});
  if(!draft&&!entry.selected&&!entry.deferred)return {pause:{kind:'journey_transport',legId:leg.id,status:'needs_input',question:require('./journey-transport.cjs').legChoicePrompt(entry)}};
 }
 const routes=require('./journey-itinerary.cjs'),calendar=routes.buildJourneyCalendar(state);
 if(!calendar.readyForRoute)return {pause:{kind:'journey',status:'needs_input',question:calendar.pending.filter(x=>x.blocking).map(x=>x.question).slice(0,2).join('\n')}};
 for(const stop of stops(state)){const window=routes.nextJourneyRouteWindow(state,stop.id);if(window)return {...make('05','city_route',stop,{city:stop.city,selectedSpots:execution.stops[stop.id].selectedSpots},{routeRequest:window}),routeRequest:window};}
 for(const stop of stops(state)){const entry=execution.stops[stop.id];if(!entry.budget?.complete||entry.budget.stale)return make('06','city_budget',stop,{city:stop.city,selectedSpots:entry.selectedSpots,startDateExact:stop.startDateExact||null,endDateExact:stop.endDateExact||null});}
 if(!state.artifacts?.['07']?.complete||state.artifacts['07'].stale)return {role:'07'};
 if(!state.artifacts?.['08']?.complete||state.artifacts['08'].stale)return {role:'08'};
 return {done:true};
}
function validateTask(state,jt,{tripId,conditionRevision=state.conditionRevision}={}){
 if(!jt||jt.tripId!==tripId||jt.conditionRevision!==conditionRevision)return false;
 const id=jt.legId||jt.stopId;if(!id||jt.signature!==entitySignature(state,jt.kind,id))return false;
 if(jt.kind==='transport_leg'){const l=require('./journey-legs.cjs').buildJourneyLegs(state).legs.find(x=>x.id===id);return Boolean(l&&jt.target?.fromCity===l.from&&jt.target?.toCity===l.to&&jt.target?.departureDateExact===l.dateExact);}
 return stops(state).some(x=>x.id===id&&x.city===jt.target?.city);
}
function aggregate(state,role,taskId,roleName){
 const execution=ensure(state),active=stops(state),entries=active.map(s=>execution.stops[s.id]);let data={},artifacts=[];
 if(role==='03'){artifacts=entries.map(e=>e.venue).filter(Boolean);data={candidates:active.flatMap(s=>(execution.stops[s.id].venue?.result.data.candidates||[]).map(c=>({...c,stopId:s.id,city:s.city}))),stops:active.map(s=>({stopId:s.id,city:s.city,selectedSpots:execution.stops[s.id].selectedSpots})),routine:artifacts.find(a=>a.result.data.routine)?.result.data.routine,pendingChecks:unique(artifacts.flatMap(a=>a.result.data.pendingChecks||[]))};}
 if(role==='04'){artifacts=legs(state).map(l=>execution.legs[l.id].artifact).filter(Boolean);data={legs:legs(state).map(l=>({legId:l.id,from:l.from,to:l.to,dateExact:l.dateExact,options:execution.legs[l.id].options,selected:execution.legs[l.id].selected,recommended:execution.legs[l.id].recommended,deferred:execution.legs[l.id].deferred})),missing:unique(artifacts.flatMap(a=>a.result.data.missing||[])),options:[]};}
 if(role==='05'){artifacts=entries.flatMap(e=>e.route?.taskIds||[]).map(id=>({taskId:id}));data={days:require('./journey-itinerary.cjs').journeyRouteDays(state),conflicts:unique(entries.flatMap(e=>e.route?.conflicts||[])),coverage:{totalDays:Math.ceil(state.requirements.tripDays),actualDurationDays:state.requirements.tripDays,complete:active.every(s=>!require('./journey-itinerary.cjs').nextJourneyRouteWindow(state,s.id))}};}
 if(role==='06'){artifacts=entries.map(e=>e.budget).filter(Boolean);data={items:active.flatMap(s=>(execution.stops[s.id].budget?.result.data.items||[]).map(c=>({...c,stopId:s.id,city:s.city}))),missing:unique(artifacts.flatMap(a=>a.result.data.missing||[]))};}
 const complete=role==='03'?entries.every(e=>e.venue?.complete&&!e.venue.stale):role==='04'?legs(state).every(l=>execution.legs[l.id].artifact?.complete):role==='05'?data.coverage.complete:entries.every(e=>e.budget?.complete&&!e.budget.stale);
 data.journey=true;data.journeySignature=require('./journey-itinerary.cjs').buildJourneyCalendar(state).signature;
 return {taskId,roleName,result:{role,status:'draft',questions:[],reply:'',data},complete,stale:false,executionSource:'platform_model_scoped_results',generationTaskIds:unique(artifacts.flatMap(a=>a.generationTaskIds||[a.taskId])),resourceReceipts:[...new Map(artifacts.flatMap(a=>a.resourceReceipts||[]).map(r=>[r.receiptId,r])).values()]};
}
function venuePrompt(state,id){
 const stop=stops(state).find(s=>s.id===id),entry=state.journeyExecution.stops[id],candidates=entry.venue?.result.data.candidates||[];
 return [`第${stop.order}站 · ${stop.city}：选择研学场馆`,...candidates.map((c,i)=>`${i+1}．${c.name}${c.studyActivity?'｜'+c.studyActivity:''}${c.location?'\n位置：'+c.location:''}\n${c.verification||'开放、预约和团体接待待核实'}`),!candidates.length?'这批没有可新增的场馆候选，已有选择保留；可自己填写。':'',entry.selectedSpots.length?'当前选择：'+entry.selectedSpots.join('、'):'当前尚未选择场馆。','可多选序号、自己填写或明确“留白”；选好后回复“确认本城景点”。'].filter(Boolean).join('\n\n');
}
function handleTurn(state,message){
 const parts=[...String(message||'').matchAll(/[^，,。；;\n]+/g)];
 if(parts.length>1&&!/^[\d\s、,，和及与]+$/.test(String(message).trim())){
  let handled=false,changed=false,resume=false;const replies=[],spans=[];
  for(const part of parts){const out=handleTurn(state,part[0]);if(!out.handled)continue;handled=true;changed||=out.changed;resume=out.resume;replies.push(out.reply);for(const span of out.consumedSpans)spans.push({...span,start:part.index+span.start,end:part.index+span.end});}
  return {handled,changed,resume,reply:replies.filter(Boolean).join('\n'),consumedSpans:spans};
 }
 const raw=String(message||'').trim();
 if(/照旧|都不变|均不变|不变|保持原样|保持原(?:有|来|先)/.test(raw)&&!/改为|改成|改到|换为|换成|更换|变更|由.{0,30}(?:改|换)|(?<!已)选择|(?<!已)选定|重新选择|重选|追加|新增|移除|删除|取消|清空/.test(raw)){
  const start=String(message).indexOf(raw);return {handled:true,changed:false,resume:true,preserved:true,reply:'已保留该句所指的原条件与选择。',consumedSpans:[{start,end:start+raw.length,raw}]};
 }
 ensure(state);const consumedSpans=[],before=hash(state.journeyExecution),pending=state.awaiting;let handled=false,reply='',resume=false;
 const match=/第\s*([0-9一二两三四五六七八九十百]+)\s*站/.exec(raw),explicit=match&&/选(?:择|定)?|场馆|景点|留白/.test(raw),stop=explicit?stops(state).find(s=>s.order===numberValue(match[1])):pending?.kind==='journey_venues'?stops(state).find(s=>s.id===pending.stopId):null;
 if(stop){
  const entry=state.journeyExecution.stops[stop.id],options=entry.venue?.result.data.candidates||[],body=explicit?raw.slice(match.index+match[0].length).replace(/^(?:的)?\s*(?:景点|场馆)?\s*(?:选择|选定|选|为|是|：|:)?\s*[：:]?\s*/,''):raw;
  if(/^(?:自己填写|手动填写|手填)$/.test(body)){state.awaiting={kind:'journey_venues',stopId:stop.id,manual:true,questionSpecs:[]};reply=`第${stop.order}站${stop.city}想去哪些场馆？可填写多个原名，开放和接待仍待核实。`;handled=true;}
  else if(/^(?:换一批|再推荐几处)$/.test(body)){entry.excludeNames=unique([...(entry.excludeNames||[]),...options.map(c=>c.name),...entry.selectedSpots]);entry.venueRefresh=(entry.venueRefresh||0)+1;entry.venue=null;entry.selectionConfirmed=false;handled=true;resume=true;}
  else if(/^(?:留白|0个?|不安排景点|本城留白)$/.test(body)){entry.selectedSpots=[];entry.selectionConfirmed=true;entry.selectionSource='user_input';entry.explicitBlank=true;handled=true;resume=true;}
  else if(/^(?:确认本城景点|确认这站景点|确认|就这些|选好了)$/.test(body)){handled=true;if(entry.selectedSpots.length||entry.explicitBlank){entry.selectionConfirmed=true;entry.selectionSource='user_input';resume=true;}else reply='尚未选择场馆。可多选、自己填写，或明确回复“留白”。';}
  else if(/^(?:取消|移除|删除|不要|不去|不选)/.test(body)&&(explicit||entry.selectedSpots.some(n=>body.includes(n))||options.some(o=>body.includes(o.name))||/^(?:取消|移除|删除)(?:本城)?(?:全部|所有)(?:景点|场馆)?$/.test(body))){
   const all=/^(?:取消|移除|删除)(?:本城)?(?:全部|所有)(?:景点|场馆)?$/.test(body),requested=all?entry.selectedSpots:entry.selectedSpots.filter(n=>body.includes(n)),locked=new Set((require('./journey-itinerary.cjs').journeyStopContext(state,stop.id)?.fixedSessions||[]).filter(s=>s.required).map(s=>s.venue)),removed=requested.filter(n=>!locked.has(n));
   entry.selectedSpots=entry.selectedSpots.filter(n=>!removed.includes(n));entry.selectionConfirmed=false;entry.route=null;if(all&&!entry.selectedSpots.length)entry.explicitBlank=true;handled=true;reply=removed.length?'已移除本城普通场馆意向：'+removed.join('、')+'。其余选择保留，完成后回复“确认本城景点”。':'没有移除场馆；请明确要取消的场馆原名。';if(requested.some(n=>locked.has(n)))reply+='固定课程仍保留；如要取消，请明确课程名称或场次。';
  }
  else{
   const numeric=/^[\d\s、,，和及与]+$/.test(body),selected=numeric?unique((body.match(/\d+/g)||[]).map(n=>options[Number(n)-1]?.name)):pending?.manual||explicit?body.replace(/^(?:手填|自己填写|场馆|景点)(?:[：:]\s*|\s+)/,'').split(/[、,，]/).map(x=>x.trim()).filter(n=>n.length>=2&&n.length<=100&&!/[<>]|人数|预算|出发|第.+站|改为\d/.test(n)):options.filter(c=>body===c.name||body.includes(c.name)).map(c=>c.name);
   if(numeric&&(body.match(/\d+/g)||[]).some(n=>!options[Number(n)-1])){handled=true;reply='序号不在这批候选范围内，已有选择保留。\n'+venuePrompt(state,stop.id);}
   else if(selected.length){entry.selectedSpots=unique([...entry.selectedSpots,...selected]);entry.selectionConfirmed=false;entry.explicitBlank=false;entry.selectionSource='user_input';entry.route=null;handled=true;reply='已记录本城场馆意向：'+entry.selectedSpots.join('、')+'。可继续选择，完成后回复“确认本城景点”。';}
  }
  if(handled&&!resume&&!state.awaiting?.manual)state.awaiting={kind:'journey_venues',stopId:stop.id,options,questionSpecs:[]};
 }
 if(!handled&&pending?.kind==='journey_transport'){
  const entry=state.journeyExecution.legs[pending.legId],choice=entry&&require('./journey-transport.cjs').handleLegChoice(entry,raw);if(choice?.handled){handled=true;reply=choice.reply||'';if(choice.selected){entry.selected=choice.selected;entry.deferred=false;resume=true;}if(choice.deferred){entry.deferred=true;entry.selected=null;resume=true;}}
 }
 if(handled){const start=String(message).indexOf(raw);consumedSpans.push({start,end:start+raw.length,raw});if(resume)state.awaiting=null;ensure(state);}
 return {handled,changed:before!==hash(state.journeyExecution),reply,resume,consumedSpans};
}
function summary(state){
 ensure(state);return require('./journey-presentation.cjs').renderJourneySummary(state);
}
module.exports={ensure,entitySignature,descriptor,validateTask,aggregate,venuePrompt,handleTurn,summary,cityEvidenceMismatch,receiptCityConflict,reviewLegHardTiming,reviewTiming};
