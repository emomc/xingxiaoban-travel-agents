'use strict';
// Explicit user journey intent only. No city list, date inference, transport
// search, model provenance promotion, booking claim or in-place state mutation.
const {createHash}=require('node:crypto');
const {numberValue}=require('./requirements.cjs');
const NUM='(?:[0-9]+(?:\\.[0-9]+)?|[零〇一二两三四五六七八九十百]+)';
const CHANGE=/改为|改成|改到|更正为|调整为|调整到|换成|换为/;
const DATE=/(?<!\d)(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})(?:日|号)?/g;
const UNKNOWN=/^(?:目的地)?(?:还)?(?:没定|未定|待定|未确定|还没定|还未确定|待选|待选择|不知道)$/;
const ROUTE_INSTRUCTION=/^\s*(?:出草案|生成|确定|推荐|做(?:个|一份)?(?:草案|方案)|确认|询问|问一下|梳理|查看|看看|查询|比较|介绍|核实|帮我|帮我们|逐(?:日|天|站|个)|按(?:天|日|时段|步骤)|每(?:一|个)?站|各(?:个)?站|每天|每日)/;
const clone=value=>JSON.parse(JSON.stringify(value));
const plain=value=>value&&typeof value==='object'&&!Array.isArray(value);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,16);
const source='user_constraint';
const validDate=value=>{const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;};
function cityValue(raw){
 const value=typeof raw==='string'?raw.trim().replace(/^[「“"]|[」”"]$/g,''):'';
 if(UNKNOWN.test(value))return {city:null,unknown:true};
 if(value.length<2||value.length>60||!/^\p{L}[\p{L}\p{M} .·・\-]*\p{L}$/u.test(value)||/\s{2,}/.test(value))return {city:null,invalid:true};
 if(/或者|还是|或|未定|待定|待选|哪里|哪个|什么|随便|不去|不要|不是|取消|改为|改成|更正|经停|途经|中转|路过|火车|高铁|航班|飞机|车站|机场|酒店|饭店|餐馆|餐厅|食堂|博物馆|展览馆|科技馆|纪念馆|场馆|景区|学校|大学|学院|研学|课程|讲座|实践|综合比较|预算|人数|交通|往返|出发|返校|玩几天|价格|报价|上午|下午|半天|全程|每(?:一|个)?站|各(?:个)?站|团队作息|分时段|逐日|逐站|景点|数量|节奏|选项/.test(value)||/^(?:家|老家|学校|原地|出发地|起点|终点|是的|好的|可以|确认)$/.test(value))return {city:null,invalid:true};
 return {city:value};
}
function storedStop(row,index){
 const out={};for(const key of ['id','city','stayDays','stayPortion','stayPartialDayIndex','dateText','startDateExact','endDateExact','travelTimeIncluded','raw','revisitExplicit'])if(['string','number','boolean'].includes(typeof row?.[key])||row?.[key]===null)out[key]=row[key];
 out.id=typeof out.id==='string'&&out.id?out.id:'stop-'+hash([index,row?.city,row?.raw]);out.order=index+1;out.city??=null;out.stayDays??=null;out.stayPortion??=null;out.dateText??=null;out.startDateExact??=null;out.endDateExact??=null;out.travelTimeIncluded??=null;
 out.source=source;out.intentOnly=true;out.cityVerification='unknown';out.transportVerification='unknown';out.rawHistory=Array.isArray(row?.rawHistory)?row.rawHistory.filter(x=>typeof x==='string'):typeof row?.raw==='string'?[row.raw]:[];return out;
}
function basis(raw){
 const negative=/不(?:包[括含]|含)(?:往返|交通)|(?:往返|交通)(?:时间)?(?:不计入|另计|另算)|净(?:研学|游玩|停留)/g;
 const no=negative.test(raw),positive=raw.replace(negative,' '),yes=/(?:包括|包含|含)(?:往返|交通)|(?:往返|交通)(?:时间)?(?:计入|算在)/.test(positive);
 return no&&yes?'ambiguous':no?false:yes?true:null;
}
function durations(raw,occupied=[]){
 const out=[],re=new RegExp(`半(?:天|日)|(?:${NUM})\\s*(?:天|日)(?:半)?|一(?:个)?(?:上午|下午)`,'g');
 for(const m of raw.matchAll(re)){
  if(occupied.some(s=>m.index>=s.start&&m.index<s.end)||/第\s*$/.test(raw.slice(0,m.index)))continue;
  if(/^\s*(?:的)?(?:车程|路程|住宿|课程)/.test(raw.slice(m.index+m[0].length)))continue;
  let value;if(/^半/.test(m[0])||/上午|下午/.test(m[0]))value=0.5;else{const n=new RegExp(`^(${NUM})`).exec(m[0]);value=numberValue(n?.[1]);if(/半$/.test(m[0]))value=Number.isInteger(value)?value+0.5:null;}
  out.push({raw:m[0],value:Number.isFinite(value)&&value>0&&value<=10000&&Number.isSafeInteger(value*2)?value:null,index:m.index,end:m.index+m[0].length});
 }
 return out;
}
function parseStop(raw,{partial=false}={}){
 const fields={},problems=[],evidence={},provided=new Set();let body=raw.trim();
 const ordinal=/^(?:第\s*([0-9零〇一二两三四五六七八九十百]+)\s*站|先|再|然后|接着|下一站)\s*/.exec(body);
 if(ordinal)body=body.slice(ordinal[0].length);body=body.replace(/^(?:去|前往|到|在|回到|回|返回|是|为|选|选择|定为|定|：|:)\s*/,'');
 const full=[...body.matchAll(DATE)].map(m=>({raw:m[0],value:`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`,start:m.index,end:m.index+m[0].length}));
 const partialDates=[...body.matchAll(/(?<!\d)(?:\d{1,2}月\d{1,2}(?:日|号)?|\d{1,2}(?:日|号)(?!游))|第\s*[0-9零〇一二两三四五六七八九十百]+\s*天|(?:本|下)?(?:周|星期)[一二三四五六日天末]|明天|后天/g)].filter(m=>!full.some(d=>m.index>=d.start&&m.index<d.end)&&!(/^第/.test(m[0])&&/^\s*(?:的)?(?:上午|下午)/.test(body.slice(m.index+m[0].length))&&/(?:\d+\.5\s*天|[0-9一二两三四五六七八九十]+天半)/.test(body))).map(m=>({raw:m[0],start:m.index,end:m.index+m[0].length}));
 // An unqualified “2日” adjacent to a city can be a date, not two days.
 const occupied=[...full,...partialDates],duration=durations(body,occupied),values=[...new Set(duration.map(x=>x.value))];
 if(duration.length){provided.add('stayDays');provided.add('stayPortion');fields.stayPortion=null;evidence.stayDays=duration.map(x=>x.raw);if(values.length!==1||values[0]===null)problems.push({code:'stay_days_ambiguous',question:'这一站实际停留几天？半天可以写0.5天，不会取整或自动选时长。'});else fields.stayDays=values[0];}
 if(fields.stayDays!==undefined){fields.stayPartialDayIndex=null;provided.add('stayPartialDayIndex');}
 if(fields.stayDays!==undefined&&fields.stayDays%1!==0){const portions=[...new Set((body.match(/上午|下午/g)||[]))];fields.stayPortion=portions.length===1?portions[0]==='上午'?'AM':'PM':null;provided.add('stayPortion');const index=/第\s*([0-9零〇一二两三四五六七八九十百]+)\s*天\s*(?:的)?(?:上午|下午)/.exec(body);fields.stayPartialDayIndex=fields.stayDays===0.5?1:index?numberValue(index[1]):null;if(!fields.stayPortion||fields.stayDays>1&&!fields.stayPartialDayIndex)problems.push({code:'stay_portion_unknown',question:fields.stayDays>1?'这一站的半天安排在第几天的上午或下午？实际钟点仍待核实。':'这一站的半天安排在上午还是下午？实际钟点仍待核实。'});}
 const dates=[...full,...partialDates].sort((a,b)=>a.start-b.start);
 if(dates.length){
  provided.add('dateText');provided.add('startDateExact');provided.add('endDateExact');fields.startDateExact=null;fields.endDateExact=null;fields.dateText=body.slice(dates[0].start,dates.at(-1).end);evidence.dateText=fields.dateText;
  const invalid=full.some(d=>!validDate(d.value)),alternatives=/或|或者|还是/.test(fields.dateText);
  if(invalid)problems.push({code:'invalid_stop_date',question:'这一站的日期无效，请填写实际年月日或先保留日期待定。'});
  else if(alternatives)problems.push({code:'stop_date_ambiguous',question:'这一站出现多个备选日期，请明确采用哪一组。'});
  else if(full.length===1&&!partialDates.length){fields.startDateExact=full[0].value;fields.endDateExact=null;provided.add('startDateExact');provided.add('endDateExact');}
  else if(full.length===2&&!partialDates.length&&/^(?:\s*[-—~～至到]\s*)$/.test(body.slice(full[0].end,full[1].start))){
   fields.startDateExact=full[0].value;fields.endDateExact=full[1].value;provided.add('startDateExact');provided.add('endDateExact');if(fields.endDateExact<fields.startDateExact)problems.push({code:'stop_date_order',question:'这一站的结束日期早于开始日期，请确认原日期，未自动换序。'});
  }else if(full.length||partialDates.length)problems.push({code:'stop_date_incomplete',question:'这一站的日期尚未明确到完整年月日；不会借当前年月或前一站日期补齐。'});
 }
 const localBasis=basis(body);if(localBasis!==null){provided.add('travelTimeIncluded');if(localBasis==='ambiguous')problems.push({code:'stop_basis_ambiguous',question:'这一站的天数是否包含交通时间？出现了互斥口径。'});else fields.travelTimeIncluded=localBasis;}
 // City boundaries must be supplied by an ordinal/order marker plus explicit
 // duration/date or a terminal city name. Never cut “北京博物馆” into “北京”.
 const firstField=Math.min(...[...duration.map(d=>d.index),...dates.map(d=>d.start)].filter(Number.isInteger),body.length);
 let cityRaw=body.slice(0,firstField).trim().replace(/(?:停留|游玩|研学|旅游|玩|待|住|住上|时间|日期|安排在|安排|从|于|的)\s*$/,'').trim();
 if(!cityRaw&&dates.length){const located=/(?:在|前往|去|到)\s*([^，,。；;\d]{2,60}?)(?=停留|游玩|研学|玩|半天|[0-9零〇一二两三四五六七八九十百]+天|$)/.exec(body.slice(dates.at(-1).end));if(located)cityRaw=located[1].trim();}
 if(!cityRaw&&firstField===body.length)cityRaw=body.trim();
 if(cityRaw){
  // Pure field edits do not replace a known city with “停留/日期/天数”.
  if(!partial||!/^(?:停留|时长|天数|日期|时间|安排|安排在|净研学|净停留)$/.test(cityRaw)){
   const parts=cityRaw.split(/或者|还是|或/).map(x=>x.trim()).filter(Boolean);
   provided.add('city');evidence.city=cityRaw;
   if(parts.length>1){fields.city=null;problems.push({code:'city_choice',options:parts.filter(x=>cityValue(x).city),question:'这一站的城市仍是备选，请选择一座，不会把“或”两边当作两站。'});}
   else{const checked=cityValue(cityRaw);fields.city=checked.city;if(checked.unknown)problems.push({code:'city_selection',question:'这一站目的地还没定，想先比较哪些城市，或直接填写一座城市？'});else if(checked.invalid)problems.push({code:'invalid_city_boundary',question:'请明确这一站的完整城市名；场馆、餐馆和经停点不会自动拆成城市。'});}
  }
 }
 if(!partial&&!provided.has('city'))problems.push({code:'city_selection',question:'这一站去哪座城市？可以填写候选列表以外的城市原名。'});
 return {fields,provided:[...provided],problems,evidence,ordinal:ordinal?.[1]?numberValue(ordinal[1]):null};
}
function clauses(message){
 const out=[];for(const m of message.matchAll(/[^，,。；;\n]+/g)){const lead=m[0].length-m[0].trimStart().length,raw=m[0].trim();if(!raw)continue;const part={raw,start:m.index+lead,end:m.index+lead+raw.length},previous=out.at(-1);
  // Only an immediately adjacent comma-separated date fragment can belong to
  // the explicitly named preceding stop. Trip origins, transport actions,
  // courses, party sizes and budgets are hard barriers, never date context.
  const dateRest=raw.replace(DATE,'').replace(/(?:\d{1,2}月\d{1,2}(?:日|号)?|\d{1,2}(?:日|号)|第\s*[0-9零〇一二两三四五六七八九十百]+\s*天|(?:本|下)?(?:周|星期)[一二三四五六日天末]|明天|后天)/g,'').replace(/^(?:日期|活动日期|停留日期|安排日期|时间)?\s*(?:是|为|在|[:：])?\s*/,'').replace(/[-—~～至到\s]/g,'');
  const dateOnly=!dateRest&&/[0-9零〇一二两三四五六七八九十]|明天|后天|周|星期/.test(raw)&&!/出发|返程|回程|离开|抵达|到达|预约|课程|讲座|人均|预算|人数|餐|住宿/.test(raw);
  if(previous&&dateOnly&&/^[，,\s]+$/.test(message.slice(previous.end,part.start))&&/^(?:第\s*[0-9零〇一二两三四五六七八九十百]+\s*站|先|再|然后|接着)/.test(previous.raw)){previous.end=part.end;previous.raw=message.slice(previous.start,part.end);}
  else out.push(part);
 }return out;
}
function returnFragment(clause){
 const re=/(?:最后|最终)(?:再)?(?:返回|回到|回)|(?:然后|结束后)(?:返回|回到|回)|返程(?:目的地|终点)(?:改为|改成|是|为|：|:)?|返程(?:改去|改为|改成|去|到|返回)/,m=re.exec(clause.raw);if(!m)return null;
 const raw=clause.raw.slice(m.index),cityRaw=clause.raw.slice(m.index+m[0].length).trim().replace(/(?:吧|即可|就好|结束行程)$/,'').trim();return {raw,cityRaw,start:clause.start+m.index,end:clause.end};
}
function evaluate(stops,requirements,total,globalBasis){
 const pending=[],push=(code,question,extra={})=>pending.push({source,code,question,...extra});
 for(const stop of stops){if(!stop.city)push('city_selection',`第${stop.order}站目的地仍待选择。`,{stopId:stop.id});if(stop.stayDays===null&&!stop.dateText)push('stay_days_unknown',`第${stop.order}站${stop.city||''}想停留几天，或安排在哪些日期？`,{stopId:stop.id});if(stop.stayDays%1!==0&&(!stop.stayPortion||stop.stayDays>1&&!(Number.isInteger(stop.stayPartialDayIndex)&&stop.stayPartialDayIndex>=1&&stop.stayPartialDayIndex<=Math.ceil(stop.stayDays))))push('stay_portion_unknown',stop.stayDays>1?`第${stop.order}站的半天放在第几天的上午或下午？`:`第${stop.order}站的半天放在上午还是下午？`,{stopId:stop.id});}
 const known=stops.reduce((sum,s)=>sum+(typeof s.stayDays==='number'?s.stayDays:0),0),allKnown=stops.length>0&&stops.every(s=>typeof s.stayDays==='number'),explicitTransport=stops.some(s=>s.travelTimeIncluded===true),comparable=!explicitTransport;
 const explicitNet=stops.some(s=>s.travelTimeIncluded===false);
 if(explicitTransport&&globalBasis===false)push('duration_basis_mismatch','有站点天数包含交通，但全程采用净研学口径。请明确各站净停留时长，未自动换算。');
 if(total!==null&&comparable&&known>total)push('total_duration_conflict',`各站已明确停留合计${known}天，超过全程${total}天。请修改总时长或具体站点，不会自动压缩。`);
 else if(total!==null&&allKnown&&comparable&&known<total&&globalBasis===false)push('unallocated_stay_days',`净研学全程${total}天，各站合计${known}天，剩余${total-known}天如何安排或留白？`);
 // Station day allocations are intentions, not promises of full-day activity.
 // Keep real transport timing unverified without re-asking a confirmed basis.
 // An explicitly net station allocation still needs reconciliation when the
 // station days already exhaust the transport-inclusive whole trip.
 if(total!==null&&allKnown&&known===total&&globalBasis===true&&stops.length>1){
  if(explicitNet)push('duration_basis_mismatch','有站点天数明确不含交通，而各站分配已占满包含往返的全程。请明确净研学与交通如何分配，未自动压缩站点或增加天数。');
  else push('transport_timing_unverified',undefined,{blocking:false,note:'全程已明确包含往返交通；各站天数仅为日分配意向，实际班次、抵离与可用活动窗口仍须由交通、路线和可行性环节核实。'});
 }
 if(stops.length&&globalBasis===null)push('journey_basis_unknown','全程天数是否包含城际往返交通？未明确前不会替你加减交通天数。');
 for(let i=1;i<stops.length;i++){const a=stops[i-1],b=stops[i];if((a.endDateExact||a.startDateExact)&&b.startDateExact&&(a.endDateExact||a.startDateExact)>b.startDateExact)push('stop_chronology_conflict',`第${a.order}站与第${b.order}站的明确日期先后冲突，请确认日期或站序。`);}
 return {pending,summary:{knownStayDays:known,allStayDaysKnown:allKnown,totalTripDays:total,travelTimeIncluded:globalBasis,comparableStayBasis:comparable,unallocatedDays:total!==null&&comparable&&known<=total?total-known:null,actualTransportDatesKnown:false,actualTransportTimesKnown:false,actualPricesKnown:false}};
}
function interpretJourneyTurn(state={},message){
 const oldStops=(Array.isArray(state.journeyStops)?state.journeyStops:[]).filter(s=>s?.source===source).map(storedStop),stops=oldStops.map(clone),oldPending=(Array.isArray(state.pendingJourneyStops)?state.pendingJourneyStops:[]).filter(x=>x?.source===source).map(clone);
 let returnDestination=typeof state.requirements?.returnDestination==='string'?state.requirements.returnDestination:null,returnIntent=state.journeyReturnIntent?.source===source?clone(state.journeyReturnIntent):null,pending=oldPending.map(clone),summary=null,handled=false;
 const evidence=[],consumedSpans=[],before=JSON.stringify([oldStops,returnDestination,returnIntent,oldPending]),updatedFields=new Map();let replacedAll=false,returnTouched=false;
 const finish=()=>({handled,changed:handled&&JSON.stringify([stops,returnDestination,returnIntent,pending])!==before,stops,returnDestination,returnIntent,pending,questions:handled?[...new Set(pending.map(p=>p.question).filter(Boolean))].slice(0,2):[],evidence,consumedSpans,summary});
 if(typeof message!=='string'||!message.trim()||/^[\[{]/.test(message.trim()))return finish();
 if(/(?:模型|AI|系统)(?:输出|建议|data)\s*[：:]/i.test(message)&&!/确认采用|就按|决定采用/.test(message))return finish();
 if(/上次|去年|以前/.test(message)&&!/这次|本次|现在|改为|改成/.test(message))return finish();
 const parts=clauses(message),problems=[],claimed=new Set(),consume=(part,action,fields={})=>{handled=true;if(!claimed.has(part.start+':'+part.end)){claimed.add(part.start+':'+part.end);consumedSpans.push({start:part.start,end:part.end,raw:message.slice(part.start,part.end)});}evidence.push({source:'user_message',action,raw:message.slice(part.start,part.end),fields});};
 const addProblems=(rows,part,stopId)=>{for(const row of rows)problems.push({...row,source,raw:part.raw,...(stopId?{stopId}:{})});};
 // Return destination is an independent endpoint, never an additional stop or
 // an assumed copy of the origin. Ignore negative and physical transit clauses.
 for(const part of parts){const ret=returnFragment(part);if(!ret)continue;const prefix=part.raw.slice(0,ret.start-part.start);if(/不|不要|取消/.test(prefix))continue;const checked=cityValue(ret.cityRaw);consume(ret,'return_destination',{city:ret.cityRaw});returnTouched=true;if(checked.city||checked.unknown){returnDestination=checked.city;returnIntent={city:checked.city,source,raw:ret.raw,intentOnly:true,providerConfirmation:'unknown'};if(checked.unknown)addProblems([{code:'return_city_unknown',question:'最后希望返回哪座城市？不会默认返回出发地。'}],ret);}else addProblems([{code:'invalid_return_city',question:'请明确最后返回的完整城市名，不把返校时刻或经停点当返程目的地。'}],ret);}
 // A targeted edit may change one station only. Repeated city names cannot
 // select an arbitrary occurrence; an ordinal or unique station ID is needed.
 let edited=false;
 for(const whole of parts){
  const ret=returnFragment(whole);if(ret&&ret.start===whole.start)continue;const editRaw=ret?whole.raw.slice(0,ret.start-whole.start).trimEnd():whole.raw,part={raw:editRaw,start:whole.start,end:whole.start+editRaw.length};
  const change=CHANGE.exec(part.raw);if(!change)continue;const selector=part.raw.slice(0,change.index),ordinal=/第\s*([0-9零〇一二两三四五六七八九十百]+)\s*站/.exec(selector),ids=stops.filter(s=>selector.includes(s.id)),cityMatches=stops.filter(s=>s.city&&selector.includes(s.city));
  let targets=ordinal?stops.filter(s=>s.order===numberValue(ordinal[1])):ids.length?ids:cityMatches;
  if(!ordinal&&!ids.length&&!cityMatches.length)continue;
  const payload=part.raw.slice(change.index+change[0].length),parsed=parseStop(payload,{partial:true});consume(part,'update_stop',parsed.evidence);edited=true;
  if(targets.length!==1){addProblems([{code:targets.length?'ambiguous_stop_target':'missing_stop_target',question:targets.length?'这座城市安排了多次，请说明要修改第几站；其他站点保留。':'没有找到这一站，请确认要修改的站序。'}],part);continue;}
  const target=targets[0];if(parsed.problems.some(p=>!['stay_portion_unknown','stop_date_incomplete','city_selection'].includes(p.code))){addProblems(parsed.problems,part,target.id);continue;}
  for(const key of parsed.provided)target[key]=parsed.fields[key]??null;target.raw=part.raw;target.rawHistory=[...(target.rawHistory||[]),part.raw];updatedFields.set(target.id,new Set(parsed.provided));addProblems(parsed.problems,part,target.id);
 }
 if(!edited&&state.awaiting?.kind==='journey'){
  const context=[...new Set((state.awaiting.questionSpecs||[]).map(q=>q.stopId).filter(Boolean))],target=context.length===1?stops.find(s=>s.id===context[0]):null;
  if(target){const part=parts.length===1?parts[0]:null;if(part){const parsed=parseStop(part.raw,{partial:true}),place=cityValue(part.raw),fields={};
   if(!target.city&&place.city)fields.city=place.city;
   else if(target.stayDays%1!==0&&/^(?:第\s*[0-9零〇一二两三四五六七八九十百]+\s*天\s*(?:的)?)?(?:上午|下午)$/.test(part.raw)){fields.stayPortion=/上午$/.test(part.raw)?'AM':'PM';const index=/第\s*([0-9零〇一二两三四五六七八九十百]+)\s*天/.exec(part.raw);if(index)fields.stayPartialDayIndex=numberValue(index[1]);else if(target.stayDays===0.5)fields.stayPartialDayIndex=1;}
   else if(target.stayDays===null&&typeof parsed.fields.stayDays==='number'){fields.stayDays=parsed.fields.stayDays;fields.stayPortion=parsed.fields.stayPortion;}
   if(Object.keys(fields).length){Object.assign(target,fields);target.raw=part.raw;target.rawHistory=[...(target.rawHistory||[]),part.raw];updatedFields.set(target.id,new Set(Object.keys(fields)));consume(part,'answer_stop',{...fields});edited=true;addProblems(parsed.problems.filter(p=>p.code!=='invalid_city_boundary'),part,target.id);}
  }}
 }
 const routeRows=[];
 if(!edited){
  for(const part of parts){
   const ret=returnFragment(part),limit=ret?ret.start-part.start:part.raw.length,body=part.raw.slice(0,limit),marks=[...body.matchAll(/第\s*([0-9零〇一二两三四五六七八九十百]+)\s*站|先|然后|接着|再/g)].filter(m=>!ROUTE_INSTRUCTION.test(body.slice(m.index+m[0].length)));
   if(/经停|途经|中转|路过/.test(body)&&!/停留|研学|游玩|玩\s*[0-9一二两三四五六七八九十半]/.test(body))continue;
   if(/(?:不去|不要|不是|取消)\s*(?:先|第)/.test(body)){consume(part,'negated_route');addProblems([{code:'negated_route',question:'已忽略被否定的路线，请明确本次城市先后，原有站点暂保留。'}],part);continue;}
   for(let i=0;i<marks.length;i++){
    const start=marks[i].index,end=marks[i+1]?.index??body.length,fragment=body.slice(start,end).trim();if(!fragment)continue;const first=part.start+start,segment={raw:fragment,start:first,end:first+fragment.length};routeRows.push({segment,parsed:parseStop(fragment),marker:marks[i][0]});
   }
  }
  const explicitOrder=routeRows.some(x=>/^先$|^第/.test(x.marker))&&(routeRows.length>=2||routeRows.some(x=>/^第/.test(x.marker)));
  if(explicitOrder){
   const ordinals=routeRows.filter(x=>x.parsed.ordinal!==null).map(x=>x.parsed.ordinal),invalidOrder=ordinals.length&&(!ordinals.every((value,index)=>value===index+1)||ordinals.length!==routeRows.length);
   const single=routeRows.length===1&&oldStops.length&&routeRows[0].parsed.ordinal?routeRows[0]:null;
   if(single){const target=stops.find(s=>s.order===single.parsed.ordinal);consume(single.segment,'update_stop',single.parsed.evidence);edited=true;
    if(!target)addProblems([{code:'missing_stop_target',question:'没有找到这一站，请确认要补充的站序；原有站点保留。'}],single.segment);
    else if(single.parsed.problems.some(p=>!['stay_portion_unknown','stop_date_incomplete','city_selection'].includes(p.code)))addProblems(single.parsed.problems,single.segment,target.id);
    else{for(const key of single.parsed.provided)target[key]=single.parsed.fields[key]??null;target.raw=single.segment.raw;target.rawHistory=[...(target.rawHistory||[]),single.segment.raw];updatedFields.set(target.id,new Set(single.parsed.provided));addProblems(single.parsed.problems,single.segment,target.id);}
   }
   else if(invalidOrder){for(const row of routeRows)consume(row.segment,'ambiguous_order');addProblems([{code:'invalid_stop_order',question:'站序出现重复、缺号或混用，请明确从第1站开始的完整顺序；原路线保留。'}],routeRows[0].segment);}
   else{
    replacedAll=true;stops.splice(0,stops.length);for(const[index,row]of routeRows.entries()){
     const stop=storedStop({...row.parsed.fields,id:'stop-'+hash([row.segment.raw,index]),raw:row.segment.raw,rawHistory:[row.segment.raw],source},index);stop.revisitExplicit=Boolean(stop.city&&stops.some(s=>s.city===stop.city));stops.push(stop);consume(row.segment,'set_stop',row.parsed.evidence);addProblems(row.parsed.problems,row.segment,stop.id);
    }
   }
  }
 }
 if(!handled&&(/(?:目的地|城市).{0,8}(?:没定|未定|待定|待选)|(?:去|选|目的地|城市).{1,30}(?:或|或者).{1,30}/.test(message)||/^[\p{L} .·\-]{2,30}(?:或者|或)[\p{L} .·\-]{2,30}[。！!\s]*$/u.test(message))){
  const part=parts.find(p=>/没定|未定|待定|待选|或|或者/.test(p.raw));if(part){consume(part,'city_selection');addProblems([{code:'city_selection',question:'目的地仍待选择。请先选定各站城市和先后，不会把备选城市自动组成多城路线。'}],part);}
 }
 if(!handled&&stops.length&&(/全程|总共|一共|总计|总时长|整个行程|净研学/.test(message)&&durations(message).length||basis(message)!==null)){handled=true;evidence.push({source:'user_message',action:'review_journey_duration',raw:message});}
 if(handled){
  const outside=consumedSpans.slice().sort((a,b)=>b.start-a.start).reduce((s,p)=>s.slice(0,p.start)+' '.repeat(p.end-p.start)+s.slice(p.end),message),totals=[];
  for(const part of clauses(outside)){const marker=/全程|总共|一共|总计|总时长|整个行程|净研学/.exec(part.raw);if(marker){const rows=durations(part.raw.slice(marker.index+marker[0].length));for(const row of rows)if(row.value!==null)totals.push(row.value);}}
  const declared=[...new Set(totals)],current=state.requirements?.tripDays,total=declared.length===1?declared[0]:typeof current==='number'&&current>0?current:null,b=basis(outside),globalBasis=typeof b==='boolean'?b:typeof state.requirements?.travelTimeIncluded==='boolean'?state.requirements.travelTimeIncluded:null;
  if(declared.length>1)problems.push({source,code:'total_duration_ambiguous',raw:outside,question:'全程出现了多个总时长，请明确本次采用哪一个。'});
  if(b==='ambiguous')problems.push({source,code:'journey_basis_ambiguous',raw:outside,question:'全程交通计入与另计的口径互相冲突，请明确采用哪一个。'});
  const dynamic=new Set(['city_selection','stay_days_unknown','stay_portion_unknown','duration_basis_mismatch','total_duration_conflict','unallocated_stay_days','transport_allocation_unknown','transport_timing_unverified','journey_basis_unknown','stop_chronology_conflict','total_duration_ambiguous','journey_basis_ambiguous']);
  const resolvedIssue=p=>{const fields=updatedFields.get(p.stopId);if(!fields)return false;if(/stop_date/.test(p.code))return fields.has('dateText');if(/city_choice|invalid_city_boundary/.test(p.code))return fields.has('city');if(p.code==='stay_days_ambiguous')return fields.has('stayDays');if(p.code==='stop_basis_ambiguous')return fields.has('travelTimeIncluded');return false;};
  const retained=oldPending.filter(p=>!dynamic.has(p.code)&&!resolvedIssue(p)&&!(replacedAll&&!/^return_|^invalid_return/.test(p.code))&&!(returnTouched&&/^return_|^invalid_return/.test(p.code))&&!(edited&&/ambiguous_stop_target|missing_stop_target/.test(p.code)));
  const evaluated=evaluate(stops,state.requirements||{},total,globalBasis);summary=evaluated.summary;pending=[...retained,...problems,...evaluated.pending].filter((p,index,all)=>all.findIndex(x=>x.code===p.code&&x.stopId===p.stopId)===index);
 }
 consumedSpans.sort((a,b)=>a.start-b.start);return finish();
}
function applyJourneyTurn(state={},message){
 const result=interpretJourneyTurn(state,message);if(!result.handled)return {...result,nextState:state};
 const requirements={...(state.requirements||{})};if(result.returnDestination===null)delete requirements.returnDestination;else requirements.returnDestination=result.returnDestination;
 return {...result,nextState:{...state,requirements,journeyStops:result.stops,journeyReturnIntent:result.returnIntent,pendingJourneyStops:result.pending}};
}
function reviewJourneyStops(state={}){
 const stops=(Array.isArray(state.journeyStops)?state.journeyStops:[]).filter(x=>x?.source===source).map(storedStop),r=state.requirements||{},total=typeof r.tripDays==='number'&&r.tripDays>0?r.tripDays:null,b=typeof r.travelTimeIncluded==='boolean'?r.travelTimeIncluded:null;
 const evaluated=evaluate(stops,r,total,b),dynamic=new Set(['city_selection','stay_days_unknown','stay_portion_unknown','duration_basis_mismatch','total_duration_conflict','unallocated_stay_days','transport_allocation_unknown','transport_timing_unverified','journey_basis_unknown','stop_chronology_conflict']);
 const previous=(Array.isArray(state.pendingJourneyStops)?state.pendingJourneyStops:[]).filter(x=>x?.source===source&&!dynamic.has(x.code)),pending=[...previous,...evaluated.pending].filter((p,i,all)=>all.findIndex(x=>x.code===p.code&&x.stopId===p.stopId)===i);
 return {stops,pending,questions:[...new Set(pending.map(x=>x.question).filter(Boolean))].slice(0,2),summary:evaluated.summary};
}
module.exports={interpretJourneyTurn,applyJourneyTurn,reviewJourneyStops};
