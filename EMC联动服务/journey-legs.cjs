'use strict';
// Pure transport-query planning. A query-ready leg is not a checked ticket,
// booking, route, inventory confirmation or a source of an inferred date.
const {createHash}=require('node:crypto');
const {numberValue}=require('./requirements.cjs');
const {exactDate}=require('./travel-dates.cjs');
const SOURCE='user_constraint',clone=value=>JSON.parse(JSON.stringify(value));
const plain=value=>value&&typeof value==='object'&&!Array.isArray(value);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);
const distinct=values=>[...new Set(values.filter(Boolean))];
const HARD_FIELDS={groupSize:'人数',studentCount:'学生人数',teacherCount:'教师人数',studentStage:'学段',companions:'同行人',tripDays:'研学时长',travelTimeIncluded:'交通计入口径',budget:'预算原话',budgetLimit:'预算上限',budgetBasis:'预算口径',returnDestination:'最终返回城市',returnBy:'全程返校要求',returnLocation:'返校地点',returnSchoolAddress:'返校地址',schoolAddress:'学校地址',arrivalAt:'抵达要求',departureAt:'最后离开要求',accessibilityNeeds:'无障碍要求',dietaryNeeds:'餐食要求',pacePreference:'活动强度',hardConstraints:'其他硬条件'};
function city(value){
 if(typeof value!=='string')return null;const name=value.trim();if(name.length<2||name.length>60||!/^\p{L}[\p{L}\p{M} .·・\-]*\p{L}$/u.test(name)||/\s{2,}/.test(name))return null;
 return /或者|还是|或|不知道|未定|待定|待选|哪里|哪个|经停|途经|中转|博物馆|场馆|饭店|餐厅|酒店|机场|车站|返校|预算|人数|学校|起点|终点|出发地/.test(name)?null:name;
}
function dateValue(raw,storedExact=null,field='dateRaw'){
 const value=typeof raw==='string'?raw.trim():'';const matches=[...value.matchAll(/(?<!\d)(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})(?:日|号)?/g)].map(m=>({raw:m[0],date:`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`}));
 if(matches.some(x=>!exactDate(x.date)))return {dateRaw:value||null,dateExact:null,source:field,problem:'invalid_date'};
 const unique=distinct(matches.map(x=>x.date));if(unique.length>1||matches.length&&/或|或者|还是/.test(value))return {dateRaw:value,dateExact:null,source:field,problem:'ambiguous_date'};
 if(unique.length===1){if(storedExact&&storedExact!==unique[0])return {dateRaw:value,dateExact:null,source:field,problem:'date_field_conflict'};return {dateRaw:value,dateExact:unique[0],source:field,problem:null};}
 // A trusted exact field may stand alone, but a contradictory relative raw
 // phrase cannot be paired with a stale exact date.
 if(!value&&exactDate(storedExact))return {dateRaw:storedExact,dateExact:storedExact,source:field,problem:null};
 return {dateRaw:value||null,dateExact:null,source:field,problem:value?'incomplete_date':'date_missing'};
}
function projectHard(requirements,intent){
 const hard={},invalid=[];
 for(const key of Object.keys(HARD_FIELDS)){
  const value=requirements[key];if(value===undefined||value===null||value==='')continue;
  if(['string','boolean'].includes(typeof value)||typeof value==='number'&&Number.isFinite(value))hard[key]=value;
  else if(Array.isArray(value)&&value.every(x=>typeof x==='string'))hard[key]=[...value];
  else invalid.push(key);
 }
 if(plain(intent?.hardConditions))for(const[key,value]of Object.entries(intent.hardConditions))if(['arrivalAt','departureAt','hardConstraints'].includes(key)){
  if(typeof value==='string'||Array.isArray(value)&&value.every(x=>typeof x==='string'))hard['leg_'+key]=clone(value);else invalid.push('leg_'+key);
 }
 if(Array.isArray(intent?.excludedModes)&&intent.excludedModes.length)hard.leg_excludedModes=[...intent.excludedModes];
 return {hard,invalid};
}
function safeIntent(row){
 const out={};for(const key of ['legId','from','to','dateRaw','dateExact','mode','raw'])if(typeof row?.[key]==='string'||row?.[key]===null)out[key]=row[key];
 if(plain(row?.hardConditions)){out.hardConditions={};for(const key of ['arrivalAt','departureAt','hardConstraints']){const value=row.hardConditions[key];if(typeof value==='string'||Array.isArray(value)&&value.every(x=>typeof x==='string'))out.hardConditions[key]=clone(value);}}
 if(Array.isArray(row?.excludedModes))out.excludedModes=row.excludedModes.filter(x=>typeof x==='string');
 out.source=SOURCE;out.rawHistory=Array.isArray(row?.rawHistory)?row.rawHistory.filter(x=>typeof x==='string'):typeof row?.raw==='string'?[row.raw]:[];return out;
}
function queryText(leg){
 const labels={...HARD_FIELDS,leg_arrivalAt:'本段抵达要求',leg_departureAt:'本段离开要求',leg_hardConstraints:'本段其他硬条件',leg_excludedModes:'本段排除方式'};
 const hard=Object.entries(leg.hardConditions).map(([key,value])=>`${labels[key]||key}：${Array.isArray(value)?value.join('；'):typeof value==='boolean'?value?'是':'否':value}。`).join('');
 const query=`只读查询，不预订不购票。查询${leg.dateExact}${leg.from}至${leg.to}的${leg.mode||'可用交通方式比较'}。${hard}仅返回有原始链接的参考班次、价格单位与日期条件；团体余量待核实。`;
 return query.length<=200?query:null;
}
function buildJourneyLegs(state={}){
 const r=plain(state.requirements)?state.requirements:{},stops=Array.isArray(state.journeyStops)?state.journeyStops:[],intents=(Array.isArray(state.journeyLegIntents)?state.journeyLegIntents:[]).filter(x=>x?.source===SOURCE).map(safeIntent),pending=[],legs=[];
 const issue=(code,question,legId=null,extra={})=>pending.push({code,question,...(legId?{legId}:{}),...extra});
 const origin=city(r.departCity);if(!origin)issue('origin_unknown','本次从哪座城市出发？城市未明确前不会查询具体交通。');
 if(!stops.length){issue('stops_missing','请先明确按顺序到访的城市；不会只凭返程终点拼出旅行路线。');const invalidated=(Array.isArray(state.journeyLegPlan?.legs)?state.journeyLegPlan.legs:[]).filter(x=>x?.id).map(x=>({id:x.id,previousSignature:x.signature||null,reason:'route_removed',stale:true,...(typeof x.completionRef==='string'?{completionRef:x.completionRef}:{})}));return {legs,pending,questions:distinct(pending.map(x=>x.question)).slice(0,2),batches:[],invalidated,readyForQuery:false,allLegsQueryReady:false,verification:'unknown'};}
 const returnIntent=state.journeyReturnIntent?.source===SOURCE?state.journeyReturnIntent:null,declaredReturn=city(r.returnDestination),intentReturn=city(returnIntent?.city);
 let returnCity=intentReturn;if(returnIntent&&declaredReturn&&intentReturn!==declaredReturn){returnCity=null;issue('return_city_conflict','用户返程终点与已存返回城市不一致，请明确最终返回哪座城市。');}
 if(!returnCity)issue('return_city_unknown','最后希望返回哪座城市？不会默认返回出发地，也不把返校地址当离开城市。');
 const nodes=[{key:'origin',city:origin,source:SOURCE,raw:typeof r.departCity==='string'?r.departCity:null}];
 const seenIds=new Set(),duplicateIds=new Set();for(const[index,stop]of stops.entries()){
  const id=typeof stop?.id==='string'&&stop.id?stop.id:'unresolved-stop-'+(index+1),trusted=stop?.source===SOURCE,place=trusted?city(stop.city):null;
  if(seenIds.has(id)){duplicateIds.add(id);issue('duplicate_stop_id',`第${index+1}站编号与其他站重复，请先核对站点顺序，未混用日期。`);}seenIds.add(id);
  if(!place)issue('stop_city_unknown',`第${index+1}站城市尚未明确或来源不可信；不会跳过这一站把两侧城市直接相连。`,null,{stopId:id});
  nodes.push({key:id,city:place,source:trusted?SOURCE:'unknown',raw:trusted&&typeof stop.raw==='string'?stop.raw:null});
 }
 nodes.push({key:'return',city:returnCity,source:returnIntent?SOURCE:'unknown',raw:typeof returnIntent?.raw==='string'?returnIntent.raw:null});
 const previous=Array.isArray(state.journeyLegPlan?.legs)?state.journeyLegPlan.legs:[],invalidated=[];
 for(let i=0;i<nodes.length-1;i++){
  const a=nodes[i],b=nodes[i+1],id='leg-'+digest([a.key,b.key]),order=i+1,isFirst=i===0,isLast=i===nodes.length-2;
  const matches=intents.filter(x=>x.legId===id),intent=matches.length===1&&matches[0].from===a.city&&matches[0].to===b.city?matches[0]:null;
  const problems=[];let date;
  if(matches.length>1)problems.push('duplicate_leg_intents');
  if(matches.length&&!intent)problems.push('intent_endpoint_mismatch');
  if(intent&&Object.hasOwn(intent,'dateRaw'))date=dateValue(intent.dateRaw,intent.dateExact,'journeyLegIntents.dateRaw');
  else if(intent?.dateExact)date=dateValue(null,intent.dateExact,'journeyLegIntents.dateExact');
  else if(isFirst)date=dateValue(r.travelDate,r.travelDateExact,'requirements.travelDateExact');
  else if(isLast){
   date=dateValue(r.returnDate,r.returnDateExact,'requirements.returnDateExact');
   const leave=typeof r.departureAt==='string'&&r.departureAt.trim()?dateValue(r.departureAt,null,'requirements.departureAt'):null;
   if(date.dateExact&&leave?.dateExact&&date.dateExact!==leave.dateExact)date={dateRaw:[date.dateRaw,leave.dateRaw].filter(Boolean).join('；'),dateExact:null,source:'requirements.returnDateExact/departureAt',problem:'return_date_conflict'};
   else if(!date.dateRaw&&leave)date=leave;
  }else date=dateValue(null,null,'unknown');
  const mode=intent&&Object.hasOwn(intent,'mode')?typeof intent.mode==='string'&&intent.mode.trim()?intent.mode:null:typeof r.transportMode==='string'&&r.transportMode.trim()?r.transportMode:null,projected=projectHard(r,intent);
  if(!isFirst)delete projected.hard.arrivalAt;
  if(!isLast)delete projected.hard.departureAt;
  const leg={id,order,from:a.city,to:b.city,fromNode:a.key,toNode:b.key,dateRaw:date.dateRaw,dateExact:date.dateExact,mode,source:SOURCE,sourceDetails:{route:[{node:a.key,source:a.source,raw:a.raw},{node:b.key,source:b.source,raw:b.raw}],date:{field:date.source,raw:date.dateRaw},mode:intent&&Object.hasOwn(intent,'mode')?{field:'journeyLegIntents.mode',raw:intent.mode}:{field:mode?'requirements.transportMode':'unknown',raw:mode}},hardConditions:projected.hard,verification:'unknown',price:null,departureTime:null,arrivalTime:null,queryStatus:'pending',stale:false};
  if(duplicateIds.has(a.key)||duplicateIds.has(b.key))problems.push('duplicate_stop_id');
  if(!a.city||!b.city)problems.push('endpoint_unknown');
  if(a.city&&a.city===b.city){problems.push('local_endpoints_unknown');issue('local_endpoints_unknown',`第${order}段都在${a.city}，请明确具体起终点；不会查询虚构的同城城际班次。`,id);}
  if(date.problem){problems.push(date.problem);issue(date.problem,`第${order}段${a.city||'待选城市'}→${b.city||'待选城市'}的实际出发年月日${/conflict|ambiguous/.test(date.problem)?'有冲突':date.problem==='invalid_date'?'无效':'仍待明确'}。不会从停留天数、半天或返校截止倒推出发日。`,id,{raw:date.dateRaw});}
  if(matches.length&&!intent)issue('intent_endpoint_mismatch',`第${order}段已变更起终点或存在多个日期意向，请重新明确该段出发日期，未沿用旧段条件。`,id);
  if(projected.invalid.length){problems.push('hard_condition_invalid');issue('hard_condition_invalid',`第${order}段有不能完整引用的硬条件，请明确原要求，未丢弃这些条件后查询。`,id,{fields:projected.invalid});}
  // A whole-trip budget is a planning filter, not a change to this transport
  // leg. Keep it in the actual query while retaining existing reference and
  // user choices for budget-only re-evaluation. Task revision still guards
  // pending queries and late receipts independently of this leg signature.
  const signatureHard=Object.fromEntries(Object.entries(leg.hardConditions).filter(([key])=>!['budget','budgetLimit','budgetBasis'].includes(key)));
  leg.signature=digest({from:a.city,to:b.city,fromNode:a.key,toNode:b.key,dateExact:leg.dateExact,dateRaw:leg.dateRaw,mode,hardConditions:signatureHard});
  const prior=previous.find(x=>x?.id===id);if(prior?.signature&&prior.signature!==leg.signature){leg.stale=true;invalidated.push({id,previousSignature:prior.signature,currentSignature:leg.signature,reason:'conditions_changed',stale:true,...(typeof prior.completionRef==='string'?{completionRef:prior.completionRef}:{})});}
  if(!problems.length){leg.query=queryText(leg);if(!leg.query){problems.push('hard_conditions_too_long');issue('hard_conditions_too_long',`第${order}段的城市、日期和完整硬条件超过200字查询上限，未截断硬要求后检索；请明确更简短且完整的条件。`,id);} }
  leg.problems=distinct(problems);leg.ready=leg.problems.length===0;
  if(leg.ready&&prior?.signature===leg.signature&&prior.queryStatus==='completed'&&typeof prior.completionRef==='string'){leg.queryStatus='completed';leg.completionRef=prior.completionRef;}
  legs.push(leg);
 }
 for(let i=1;i<legs.length;i++)if(legs[i-1].dateExact&&legs[i].dateExact&&legs[i-1].dateExact>legs[i].dateExact){
  for(const leg of [legs[i-1],legs[i]]){leg.ready=false;leg.query=null;leg.problems=distinct([...leg.problems,'leg_date_order_conflict']);}
  issue('leg_date_order_conflict',`第${i}段与第${i+1}段的明确出发日期先后冲突，请确认原日期，未自动改期。`,legs[i].id);
 }
 for(const prior of previous)if(prior?.id&&!legs.some(leg=>leg.id===prior.id))invalidated.push({id:prior.id,previousSignature:prior.signature||null,reason:'route_removed',stale:true,...(typeof prior.completionRef==='string'?{completionRef:prior.completionRef}:{})});
 const ready=legs.filter(x=>x.ready&&x.queryStatus!=='completed'),batches=[];
 for(let i=0;i<ready.length;i+=2){const rows=ready.slice(i,i+2);batches.push({id:'journey-batch-'+digest(rows.map(x=>x.signature)),order:batches.length+1,source:SOURCE,verification:'unknown',legs:rows.map(clone),queries:rows.map(leg=>({legId:leg.id,signature:leg.signature,kind:'journey_transport',city:leg.to,query:leg.query,source:leg.source,sourceDetails:clone(leg.sourceDetails),hardConditions:clone(leg.hardConditions)}))});}
 return {legs,pending,questions:distinct(pending.map(x=>x.question)).slice(0,2),batches,invalidated,readyForQuery:batches.length>0,allLegsQueryReady:legs.length>0&&legs.every(x=>x.ready),verification:'unknown'};
}
function modeFrom(raw){
 const rows=[];for(const m of raw.matchAll(/高铁|动车|铁路|火车|普速|飞机|航空|航班|包车|大巴|自驾|公路|客运|巴士/g)){if(/(?:不坐|不乘|不要|不选|不考虑|别坐)\s*$/.test(raw.slice(Math.max(0,m.index-7),m.index)))continue;rows.push(m[0]);}return distinct(rows).join('或')||null;
}
function excludedModes(raw){return distinct([...raw.matchAll(/(?:不坐|不乘|不要|不选|不考虑|别坐)\s*(高铁|动车|铁路|火车|普速|飞机|航空|航班|包车|大巴|自驾|公路|客运|巴士)/g)].map(m=>m[1]));}
function departureDatePhrase(raw){return distinct(raw.match(/\d{4}[年/-]\d{1,2}[月/-]\d{1,2}(?:日|号)?|\d{1,2}月\d{1,2}(?:日|号)?|\d{1,2}(?:日|号)|(?:下|这|本)?周[一二三四五六日天末]|明天|后天/g)||[]).join('或');}
function interpretJourneyLegTurn(state={},message){
 const intents=(Array.isArray(state.journeyLegIntents)?state.journeyLegIntents:[]).filter(x=>x?.source===SOURCE).map(safeIntent),pending=[],evidence=[],consumedSpans=[];let handled=false;
 const before=JSON.stringify(intents),finish=()=>({handled,changed:JSON.stringify(intents)!==before,intents,pending,questions:distinct(pending.map(x=>x.question)).slice(0,2),evidence,consumedSpans});
 if(typeof message!=='string'||!message.trim()||/^[\[{]/.test(message.trim())||/(?:模型|AI)(?:输出|data|建议)\s*[：:]/i.test(message))return finish();
 const plan=buildJourneyLegs(state);let adjacentTarget=null,adjacentDeparture=null;
 const contextual=state.awaiting?.kind==='journey'?distinct((state.awaiting.questionSpecs||[]).map(q=>q.legId).filter(Boolean)):[];
 for(const m of message.matchAll(/[^，,。；;\n]+/g)){
  const lead=m[0].length-m[0].trimStart().length;let raw=m[0].trim();const start=m.index+lead;if(!raw)continue;
  if(adjacentDeparture&&!/^[，,、 \t]+$/.test(message.slice(adjacentDeparture.end,start)))adjacentDeparture=null;
  const ordinal=/第\s*([0-9零〇一二两三四五六七八九十百]+)\s*(?:段|程|腿)/.exec(raw),first=/去程|首程|第一段/.test(raw),last=/末段|最后一段|最终返程|最后返程/.test(raw),exactIds=plan.legs.filter(l=>raw.includes(l.id));
  const pairs=plan.legs.filter(l=>l.from&&l.to&&new RegExp(l.from.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?:市)?\\s*(?:去往|去|前往|到|至|→|—>|->)\\s*'+l.to.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?:市)?(?=$|[^\\p{L}]|(?:这一|这|本)?(?:段|程|腿)|出发|启程|动身|研学|游玩)','u').test(raw));
  const returns=plan.legs.filter(l=>l.toNode==='return'&&l.from&&new RegExp('从\\s*'+l.from.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\s*(?:返程|返回|回程|离开)').test(raw));
  const arrivals=plan.legs.filter(l=>l.to&&new RegExp('(?:到达|抵达|到站|落地)\\s*'+l.to.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?![\\p{L}])','u').test(raw));
  const mode=modeFrom(raw),excluded=excludedModes(raw),modeOnly=(mode||excluded.length)&&/^(?:我们|我|这一段|这段|本段|就|改为|改成|换为|换成|不坐|不乘|不要|不选|不考虑|别坐|坐|乘坐|乘|选|选择|采用|高铁|动车|铁路|火车|普速|飞机|航空|航班|包车|大巴|自驾|公路|客运|巴士|或者|或|和|\s)+$/.test(raw);
  const explicitDate=/\d{4}[年/-]|\d{1,2}月\d{1,2}|\d{1,2}[日号]|明天|后天|周末|周[一二三四五六日天]/.test(raw),sameDay=/^(?:(?:并且?|也|仍|就在|在)\s*)?(同一天|同一日|同日|当天|当日)/.exec(raw),hasDate=explicitDate||Boolean(sameDay);if(!mode&&!excluded.length&&!hasDate){adjacentTarget=null;adjacentDeparture=null;continue;}
  const bareDate=hasDate&&/^\s*(?:\d{4}[年/-]\d{1,2}[月/-]\d{1,2}(?:日|号)?|\d{1,2}月\d{1,2}(?:日|号)?|\d{1,2}[日号]|明天|后天|(?:这|本|下)?周[一二三四五六日天末])\s*(?:出发)?\s*$/.test(raw);
  const contextualTargets=bareDate&&contextual.length?plan.legs.filter(l=>contextual.includes(l.id)):[];
  const arrivalTarget=arrivals.length&&adjacentTarget&&arrivals.some(l=>l.id===adjacentTarget.id)?[adjacentTarget]:arrivals;
  const targets=ordinal?plan.legs.filter(l=>l.order===numberValue(ordinal[1])):exactIds.length?exactIds:first?plan.legs.slice(0,1):last?plan.legs.slice(-1):pairs.length?pairs:returns.length?returns:arrivalTarget.length?arrivalTarget:modeOnly&&adjacentTarget?[adjacentTarget]:contextualTargets;
  if(!ordinal&&!exactIds.length&&!first&&!last&&!pairs.length&&!returns.length&&!arrivalTarget.length&&!(modeOnly&&adjacentTarget)&&!contextualTargets.length){adjacentTarget=null;adjacentDeparture=null;continue;}
  // The natural first outbound sentence supplies the global origin/date. Do
  // not consume it merely because the same pair is also the first trip leg.
  if(!ordinal&&!exactIds.length&&!first&&!last&&pairs.length===1&&pairs[0].order===1&&!returns.length&&!arrivalTarget.length){
   const dateRaw=departureDatePhrase(raw),date=dateValue(dateRaw),negated=/(?:不是|不要|不再|取消|别)(?:从|去|前往|返程)|不从|不去|不前往|不返程/.test(raw);
   adjacentDeparture=explicitDate&&date.dateExact&&!negated?{leg:pairs[0],dateRaw,dateExact:date.dateExact,end:start+raw.length,rawHistory:[raw]}:null;adjacentTarget=null;continue;
  }
  const tail=/(?:人数|总人数|预算|人均|研学方向|全程\s*[0-9一二两三四五六七八九十半]+\s*天)/.exec(raw);if(tail&&tail.index>0)raw=raw.slice(0,tail.index).trimEnd();
  handled=true;consumedSpans.push({start,end:start+raw.length,raw:message.slice(start,start+raw.length)});
  if(targets.length!==1){adjacentTarget=null;adjacentDeparture=null;pending.push({code:targets.length?'ambiguous_leg_target':'leg_target_missing',raw,question:targets.length?'这组城市之间有多次交通，请明确要修改第几段，其他段保留。':'没有找到这一交通段，请明确当前路线的第几段。'});continue;}
  const leg=targets[0];if(!leg.from||!leg.to){pending.push({code:'leg_endpoint_unknown',raw,legId:leg.id,question:'请先明确这一段的起点和终点城市，未把日期绑定到未知路线。'});continue;}
  if(/(?:不是|不要|不再|取消|别)(?:从|去|前往|返程)|不从|不去|不前往|不返程/.test(raw)){adjacentTarget=null;adjacentDeparture=null;pending.push({code:'leg_route_negated',raw,legId:leg.id,question:'这一段路线被否定或撤回，请明确新的起终点和实际出发日期；未用被否定的话覆盖原记录。'});continue;}
  adjacentTarget=leg;
  const index=intents.findIndex(x=>x.legId===leg.id),old=index>=0?intents[index]:null,next={...(old||{}),legId:leg.id,from:leg.from,to:leg.to,source:SOURCE,raw,rawHistory:[...(old?.rawHistory||[]),raw]};
  if(mode)next.mode=mode;
  else if(excluded.length)next.mode=null;
  if(excluded.length||old?.excludedModes?.length)next.excludedModes=distinct([...(old?.excludedModes||[]),...excluded]).filter(value=>!mode||!mode.split('或').includes(value));
  if(hasDate){
   if(/抵达|到达|到站|落地|返校|到校/.test(raw)&&!/出发|离开|启程|动身/.test(raw)){
    next.hardConditions={...(old?.hardConditions||{}),arrivalAt:raw};if(!old?.dateExact&&!leg.dateExact)pending.push({code:'arrival_not_departure',legId:leg.id,raw,question:'这是这一段的抵达要求；实际出发年月日是哪一天？不会把返校或抵达日期当发车日。'});
   }else{
    if(sameDay&&!explicitDate){
     const previous=adjacentDeparture,linked=previous&&previous.leg.order+1===leg.order&&previous.leg.toNode===leg.fromNode;
     next.dateRaw=linked?previous.dateRaw:sameDay[1];next.dateExact=linked?previous.dateExact:null;
     if(linked)next.rawHistory=[...(old?.rawHistory||[]),...previous.rawHistory,raw];
     else pending.push({code:'same_day_date_unresolved',legId:leg.id,raw,question:'你说的“同一天”对应哪一段的完整出发年月日？未从停留天数、抵达截止或旧行程推算。'});
    }else{
     const dateRaw=departureDatePhrase(raw),date=dateValue(dateRaw,null,'user_message');next.dateRaw=dateRaw;next.dateExact=date.dateExact;if(date.problem)pending.push({code:date.problem,legId:leg.id,raw,question:'请明确这一交通段的唯一完整出发年月日，未沿用旧日期或推算当前年月。'});
    }
    if(/\d{1,2}[:：]\d{2}|[0-9零〇一二两三四五六七八九十]{1,3}(?:点|时)/.test(raw)&&/出发|发车|启程|动身|离开|返程|回程|前往|去/.test(raw))next.hardConditions={...(next.hardConditions||{}),departureAt:raw};
   }
  }
  adjacentDeparture=hasDate&&next.dateExact&&!(/抵达|到达|到站|落地|返校|到校/.test(raw)&&!/出发|离开|启程|动身/.test(raw))?{leg,dateRaw:next.dateRaw,dateExact:next.dateExact,end:start+raw.length,rawHistory:sameDay&&!explicitDate?next.rawHistory.slice():[raw]}:null;
  if(index>=0)intents[index]=safeIntent(next);else intents.push(safeIntent(next));evidence.push({source:'user_message',legId:leg.id,raw,fields:{...(hasDate?{dateRaw:next.dateRaw||null}:{}),...(mode?{mode}:{})}});if(tail)adjacentTarget=null;
 }
 return finish();
}
function applyJourneyLegTurn(state={},message){
 const interpreted=interpretJourneyLegTurn(state,message);if(!interpreted.handled)return {...interpreted,nextState:state,plan:buildJourneyLegs(state)};
 const nextState={...state,journeyLegIntents:interpreted.intents,pendingJourneyLegs:interpreted.pending},plan=buildJourneyLegs(nextState);nextState.journeyLegPlan=plan;
 nextState.pendingJourneyLegs=[...interpreted.pending,...plan.pending].filter((row,index,all)=>all.findIndex(x=>x.code===row.code&&x.legId===row.legId)===index);
 return {...interpreted,pending:nextState.pendingJourneyLegs,plan,questions:distinct([...interpreted.questions,...plan.questions]).slice(0,2),nextState};
}
function nextJourneyQueryBatch(state={}){return buildJourneyLegs(state).batches[0]||null;}
module.exports={buildJourneyLegs,interpretJourneyLegTurn,applyJourneyLegTurn,nextJourneyQueryBatch};
