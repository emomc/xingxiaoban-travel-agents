'use strict';
const {dayCount,durationText,periodsFor}=require('./duration-calendar.cjs');
const qualityTools=require('./itinerary-quality.cjs');
// Independent document strings only. This module performs no I/O, publishes
// nothing, and projects explicit business fields instead of serializing state.
const UNIT={per_person_trip:'元/人/全程',per_person_visit:'元/人/次',per_person_meal:'元/人/餐',per_person_night:'元/人/晚',per_table:'元/桌（按明确场次或套餐）',per_table_meal:'元/桌/餐',room_night:'元/间夜',vehicle_trip:'元/车/趟',group_total:'元/团'};
const CATEGORIES={transport:'交通',lodging:'住宿',accommodation:'住宿',dining:'餐饮',meals:'餐饮',insurance:'保险',attractions:'景点活动',activity:'活动',local_transport:'市内接驳'};
const categoryLabel=value=>typeof value==='string'?(CATEGORIES[value.trim().toLowerCase()]||value.trim()):'';
function humanCheck(raw){
  let text=String(raw||'').trim().replace(/^(transport|lodging|accommodation|dining|meals|insurance|attractions|activity|local_transport)(?=[：:\s]|报价|价格|费用|$)/i,key=>categoryLabel(key));
  if(/实际去程到达、返程出发或返程到达日期仍有缺项/.test(text)&&text.includes('sourceDates'))return '往返交通的实际出发和到达日期尚未核实，首末日活动时刻仍需确认。';
  const match=/^([^：:]{1,80})[：:]\s*(.*)$/.exec(text),label=match?categoryLabel(match[1]):'该项目',detail=match?match[2]:text;
  if(/价格缺失|不是非负|非负且最多两位小数|最多两位小数的明确金额/.test(detail))return label+'报价待核实';
  if(/计价单位未明确|该单位不接受|单位不支持/.test(detail))return label+'计价口径待核实，尚不能计入全程费用';
  const quantity=/缺少明确(用餐次数|参观次数|晚数|房间数|车辆数|车辆计费趟数|适用人数)/.exec(detail);
  if(quantity)return label+'的'+quantity[1]+'待确认';
  if(/数量不是|数量无效|数量不合法|乘数不是/.test(detail))return label+'的实际使用数量待确认';
  return text;
}
function checkGroup(check){
  if(check.kind==='conflict')return 'conflict';
  if(/交通|班次|火车|高铁|航班|返程|接驳|返校|抵达|离开|去程/.test(check.text))return 'transport';
  if(/团体|师生|预约|接待|名额|余票/.test(check.text))return 'group';
  if(/报价|预算|价格|费用|计价|金额|分摊|用餐次数|晚数|房间数/.test(check.text))return 'budget';
  return 'other';
}
function prioritizeChecks(checks){
  const rank={conflict:0,transport:1,group:2,budget:3,other:4};return checks.map((check,index)=>({check,index})).sort((a,b)=>rank[checkGroup(a.check)]-rank[checkGroup(b.check)]||a.index-b.index).map(x=>x.check);
}
function headlineChecks(checks){
  const top=[],rest=[],counts={conflict:0,transport:0,group:0,budget:0,other:0},limit={conflict:6,transport:2,group:1,budget:2,other:1};
  for(const check of checks){const group=checkGroup(check);if(top.length<6&&counts[group]<limit[group]){top.push(check);counts[group]++;}else rest.push(check);}
  while(top.length<6&&rest.length)top.push(rest.shift());
  return {top,rest};
}
const SECRET_KEY=/scope.?token|task.?context|authorization|access.?token|api.?key|bridge.?key|secret|password|cookie|^(?:identity|tenantId|actorId|conversationId|userId|uid)$/i;
const SECRET_WORD=/\b(?:scopeToken|taskContext|MCP_ACCESS_TOKEN|BRIDGE_KEY|authorization|access_token|api_key|apiKey|password|tenantId|actorId|conversationId|userId)\b\s*(?:[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s，,；;<>]+))?/gi;
const esc=value=>String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const validMoney=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&Number.isSafeInteger(Math.round(value*100))&&Math.abs(value*100-Math.round(value*100))<1e-7;
const money=value=>validMoney(value)?value.toFixed(2):null;
const positiveInteger=value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0?value:null;
function privacyContext(input){
  const secrets=new Set(),seen=new WeakSet();
  const visit=(value,depth=0,privateParent=false)=>{
    if(!object(value)&&!Array.isArray(value)||depth>10||seen.has(value))return;seen.add(value);
    for(const[key,child]of Object.entries(value)){
      const sensitive=privateParent||SECRET_KEY.test(key);
      if(sensitive&&typeof child==='string'&&child.length>=4)secrets.add(child);
      if(object(child)||Array.isArray(child))visit(child,depth+1,sensitive);
    }
  };visit(input);
  const sorted=[...secrets].sort((a,b)=>b.length-a.length);
  const clean=value=>{
    if(!['string','number','boolean'].includes(typeof value))return '';
    let text=String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'');
    for(const secret of sorted)text=text.split(secret).join('[敏感信息已隐藏]');
    return text.replace(SECRET_WORD,'[敏感字段已隐藏]');
  };
  const safeUrl=value=>{
    if(typeof value!=='string'||value.length>4096||/[\u0000-\u0020\u007f]/.test(value)||!/^https?:\/\//i.test(value)||sorted.some(x=>value.includes(x)))return null;
    try{
      const url=new URL(value);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return null;
      if([...url.searchParams.keys()].some(key=>SECRET_KEY.test(key)||/^(?:token|auth|key)$/i.test(key))||/(?:^|[&#?])(?:scopeToken|taskContext|authorization|api_key|access_token|password)=/i.test(url.hash))return null;
      return url.href;
    }catch{return null;}
  };
  return {clean,safeUrl};
}
function fullDate(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
  const date=new Date(value+'T00:00:00Z');return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value?{iso:value,label:`${date.getUTCFullYear()}年${date.getUTCMonth()+1}月${date.getUTCDate()}日 · 周${'日一二三四五六'[date.getUTCDay()]}`}:null;
}
function clock(value){return typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)?value:null;}
function transportBasisRaw(state){
 const expected=state.requirements?.travelTimeIncluded;if(typeof expected!=='boolean')return '';
 for(const message of [state.run?.controlMessage,state.run?.message])if(typeof message==='string'){
  const snippets=message.split(/[，,。；;\n]/).map(s=>s.trim()).filter(s=>s&&!/^第\s*[0-9一二两三四五六七八九十]+\s*站/.test(s)&&/往返|交通|净研学/.test(s));
  const matches=snippets.filter(s=>{const negative=/不(?:包括|包含|含)|(?:往返|交通)(?:时间)?(?:不计入|另计|另算)|净研学/.test(s),positive=/包括|包含|含|计入|算在/.test(s);return expected?!negative&&positive:negative;});if(matches.length)return matches.at(-1);
 }return '';
}
function stopDailyProjection(entry,clean,expectedDays){
 const plan=entry.dailyPlan||{},routine=plan.routine,periods={AM:'上午',PM:'下午',EVENING:'晚间'},times=[];
 for(const [key,label]of Object.entries({breakfast:'早餐',lunch:'午餐',dinner:'晚餐',nap:'午休',sleep:'睡眠'}))if(typeof routine?.value?.[key]==='string')times.push({label,value:clean(routine.value[key]),confirmed:routine.confirmed===true});
 const choices=[];for(const day of expectedDays){const target={...(plan.targets?.defaults||{}),...(plan.targets?.overrides?.[day.day]||{})};for(const period of ['AM','PM','EVENING']){const slot=plan.days?.[day.day]?.[period],count=target[period],names=(Array.isArray(slot?.names)?slot.names:[]).map(clean).filter(Boolean),outside=Array.isArray(day.periods)&&!day.periods.includes(period);if(outside&&!names.length||!Number.isInteger(count)&&!names.length)continue;const durationConflict=outside||slot?.durationConflict===true||slot?.status==='duration_conflict';choices.push({day:day.day,date:fullDate(day.date)?.iso||null,period:periods[period],target:Number.isInteger(count)&&count>=0?count:null,names,confirmed:!durationConflict&&(slot?.status==='confirmed'||plan.confirmed===true&&count===0&&!names.length),durationConflict});}}
 return {routine:times,choices};
}
function stopCostIntents(state,id,clean){
 const entry=state.journeyExecution?.stops?.[id]||{},selection=entry.costSelections?.lodging;
 if(selection?.source!=='user_text'||selection.stopId!==id||selection.status!=='confirmed'||selection.names?.length!==1)return [];
 const name=selection.names[0],q=entry.costQuantities||{},records=q.lodging||{},read=field=>{const r=records[field];if(r?.source!=='user_text'||r.stopId!==id||r.selectionName!==name)return {status:'pending',value:null};const oldGroup=['roomCount','nightCount'].includes(field)&&r.groupSizeAtConfirmation!=null&&r.groupSizeAtConfirmation!==state.requirements?.groupSize,pending=q.pending?.['lodging.'+field];return {status:oldGroup||r.status==='needs_reconfirmation'||pending?.type==='reconfirmation'?'needs_reconfirmation':r.status==='confirmed'&&!pending?'confirmed':'pending',value:Number.isSafeInteger(r.value)&&r.value>=0?r.value:null};};
 const rooms=read('roomCount'),nights=read('nightCount'),label=(r,unit,unknown)=>r.status==='confirmed'&&r.value!==null?r.value+unit:r.status==='needs_reconfirmation'?'原'+(r.value!==null?r.value+unit:unknown)+'待重新确认':unknown+'待确认';
 const confirmed=rooms.status==='confirmed'&&nights.status==='confirmed'&&rooms.value!==null&&nights.value!==null,quantity=confirmed?rooms.value+'间×'+nights.value+'晚':label(rooms,'间','房间数')+'；'+label(nights,'晚','晚数');
 return [{kind:'lodging',label:'住宿意向',confirmed,text:clean(name)+'；'+quantity+'；价格、房型和团体接待待核实，不代表已经预订。'}];
}
function pagePriceComparison(state,item,safeUrl,clean){
 if(typeof item.name!=='string'||!item.name||money(item.amount)!==null)return null;
 const stop=(state.journeyStops||[]).find(s=>s.id===item.stopId&&s.source==='user_constraint'),entry=stop?state.journeyExecution?.stops?.[stop.id]:null,artifact=stop?entry?.budget:state.artifacts?.['06'];
 if((state.journeyStops||[]).length&&!stop)return null;
 if(!artifact||artifact.stale||stop&&entry?.city&&entry.city!==stop.city)return null;
 const city=stop?.city||state.requirements?.destination;if(typeof city!=='string'||!city)return null;
 const norm=value=>String(value).normalize('NFKC').replace(/\\([\\`*{}\[\]()#+\-.!_>])/g,'$1').replace(/\*\*|__/g,'').replace(/\s+/g,'').trim(),wanted=norm(city).replace(/市$/,'');
 for(const receipt of artifact.resourceReceipts||[]){const p=receipt.payload||receipt;if(p.ok!==true)continue;const material=String(p.markdown||p.summary||'');
  for(const m of material.matchAll(/(?<!!)\[((?:\\.|[^\]\\])*)\]\(\s*(?:<([^>\s]+)>|([^\s)]+))\s*\)([^\r\n]*)/g)){
   const name=norm(m[1]),url=safeUrl(m[2]||m[3]),tail=m[4];if(name!==norm(item.name)||!url||!(p.links||[]).includes(m[2]||m[3])||!name.includes(wanted)||/预算|假设|示例|估算|预估|押金|保证金|返现|优惠券/.test(tail))continue;
   if((state.journeyStops||[]).some(s=>s.id!==stop?.id&&s.city&&norm(s.city).replace(/市$/,'')!==wanted&&name.includes(norm(s.city).replace(/市$/,''))))continue;
   const prices=[...tail.matchAll(/[￥¥]\s*\d+(?:\.\d+)?\s*(?:起)?(?:\s*[／/]\s*(?:晚|人|间夜|间|桌|餐|车|趟)){0,2}/g)];if(prices.length!==1)continue;const price=prices[0];
   return {text:clean((/起/.test(price[0])?'页面起价原文：':'页面原文计价：')+price[0].trim()+'；指定日期、房型、计价单位与适用条件待确认，仅供比较，不计入方案。'),url,receiptId:receipt.receiptId||p.receiptId||null};
  }
 }return null;
}
function project(input,options={}){
  options=object(options)?options:{};
  const root=object(input)?input:{},state=object(root.state)&&!root.requirements?root.state:root,{clean,safeUrl}=privacyContext(root);
  const r=object(state.requirements)?state.requirements:{},artifacts=object(state.artifacts)?state.artifacts:{};
  const journeyStops=(Array.isArray(state.journeyStops)?state.journeyStops:[]).filter(s=>object(s)&&s.source==='user_constraint'),multi=journeyStops.length>0;
  const journey=multi?require('./journey-itinerary.cjs'):null,journeyCalendar=journey?.buildJourneyCalendar(state);
  const data=role=>artifacts[role]&&!artifacts[role].stale&&object(artifacts[role].result?.data)?artifacts[role].result.data:{};
  const rows=[],add=(label,value,fallback='待明确')=>rows.push({label,value:clean(value)||fallback});
  add('出发城市',r.departCity);add('目的地',multi?journeyStops.map(s=>s.city||'城市待选择').join(' → '):r.destination);add('出发时间',r.travelDate||r.travelDateExact);add('研学天数',dayCount(r)?durationText(state):null);
  if(multi)add('最后返回城市',r.returnDestination||(state.journeyReturnIntent?.source==='user_constraint'?state.journeyReturnIntent.city:null));
  add('往返交通口径',r.travelTimeIncluded===true?'计入上述天数':r.travelTimeIncluded===false?'另计交通，以上为净研学天数':null);add('团队人数',positiveInteger(r.groupSize)?r.groupSize+'人':null);
  const basisRaw=transportBasisRaw(state);if(basisRaw)add('交通口径原话',basisRaw);
  add('预算原话',r.budget);add('预算口径',r.budgetBasis==='per_person'?'人均':r.budgetBasis==='group_total'?'全团合计':null);add('返校要求',r.returnBy);add('研学方向',r.studyDirection);
  for(const[label,key]of [['实际返程日','returnDate'],['第一研学日','activityStartDate'],['抵达目的地','arrivalAt'],['离开目的地','departureAt'],['学段','studentStage'],['活动节奏','pacePreference']])if(r[key])add(label,r[key]);
  for(const[label,key]of [['偏好','preference'],['行动与无障碍需求','accessibilityNeeds'],['饮食需求','dietaryNeeds']])if(Array.isArray(r[key])&&r[key].length)add(label,r[key].map(clean).filter(Boolean).join('；'));
  const journeyDays=multi?journey.journeyRouteDays(state):[],route=multi?{days:journeyDays}:data('05'),rawBudget=data('06'),budget=!multi?require('./budget-projection.cjs').budgetProjection(state,rawBudget):rawBudget.journey===true&&rawBudget.journeySignature===journeyCalendar.signature?rawBudget:{},review=data('07');
  // Scope decisions are controller-owned user confirmations. A model's
  // coverage flag is never copied here as an additional confirmation.
  const scopeKinds={intercity:'城际交通',lodging:'住宿',dining:'餐饮',transfer:'市内接驳',insurance:'保险',activities:'场馆活动',sessions:'固定课程'};
  const scopeDecisions=state.budgetScope?.version===1&&Array.isArray(state.budgetScope.decisions)?state.budgetScope.decisions:[];
  for(const decision of scopeDecisions){
    if(!object(decision)||decision.source!=='user_text'||decision.status!=='confirmed'||!scopeKinds[decision.kind]||!['include','exclude'].includes(decision.mode)||typeof decision.raw!=='string')continue;
    const stop=decision.stopId===null?null:journeyStops.find(s=>s.id===decision.stopId);if(decision.stopId!==null&&!stop)continue;
    add('预算范围 · '+(stop?clean(stop.city)+' · ':'全程 · ')+scopeKinds[decision.kind],(decision.mode==='exclude'?'不计入本次核算':'计入本次核算')+'；用户原话：'+decision.raw);
  }
  if(budget.coverage?.verification==='user_confirmed_scope_reference_only'&&typeof budget.coverage.scopeNote==='string')add('参考费用覆盖说明',budget.coverage.scopeNote);
  const quality=multi?null:qualityTools.report(state,route.days||[]);
  const projectEvent=(event,day)=>({name:clean(event.name)||'活动待明确',stopId:typeof event.stopId==='string'?event.stopId:null,city:clean(event.city||day.city),start:clock(event.start),end:clock(event.end),kind:clean(event.kind),routineException:event.routineException===true,verification:clean(event.verification)||'具体条件待核实'});
  const days=(quality?quality.days:Array.isArray(route.days)?route.days:[]).filter(object).map((day,index)=>({day:positiveInteger(day.day)||index+1,date:fullDate(day.date),city:clean(day.city),cities:(Array.isArray(day.cities)?day.cities:day.city?[day.city]:[]).map(clean),note:clean(day.note),events:(Array.isArray(day.events)?day.events:[]).filter(object).map(event=>projectEvent(event,day)),parts:(Array.isArray(day.parts)?day.parts:[]).filter(object).map(part=>({stopId:typeof part.stopId==='string'?part.stopId:null,city:clean(part.city),stopDay:positiveInteger(part.stopDay),date:fullDate(part.date),note:clean(part.note),events:(Array.isArray(part.events)?part.events:[]).filter(object).map(event=>projectEvent(event,part))}))}));
  const fees=(Array.isArray(budget.items)?budget.items:[]).filter(object).map(item=>({name:categoryLabel(clean(item.name))||categoryLabel(clean(item.category))||'费用项目',category:categoryLabel(clean(item.category))||'其他',city:multi?clean(item.city):'',amount:money(item.amount),unit:UNIT[item.unit]||(item.basis==='per_person'?'元/人（适用单位待核实）':item.basis==='group_total'?'元/团（范围待核实）':'计价单位待核实'),comparison:pagePriceComparison(state,item,safeUrl,clean),referenceOnly:item.referenceOnly===true||item.includedInPlan!==true,includedInPlan:item.includedInPlan===true,verification:humanCheck(clean(item.verification))||'参考价格，适用条件待核实'}));
  const summary=object(budget.summary)?budget.summary:{},people=positiveInteger(r.groupSize),groupItems=fees.some(x=>/间夜|车\/趟|元\/团/.test(x.unit)&&x.amount!==null&&x.includedInPlan);
  const mixedGroup=validMoney(summary.nativeUnitSubtotals?.group?.amount)||validMoney(summary.knownGroupReferenceTotal)||groupItems;
  const hasIncludedPrice=fees.some(f=>f.includedInPlan&&!f.referenceOnly&&f.amount!==null);
  let perPerson=hasIncludedPrice?money(summary.knownReferenceTotal):null;
  if(!people&&(mixedGroup||summary.perPersonReference?.division))perPerson=hasIncludedPrice?money(summary.nativeUnitSubtotals?.perPerson?.amount):null;
  const totals={perPerson,group:hasIncludedPrice?money(summary.knownGroupReferenceTotal):null,peopleUnknown:!people,denominatorPending:!people&&(mixedGroup||Boolean(summary.perPersonReference?.division))};
  const checks=[],seenChecks=new Set(),check=(value,kind='pending')=>{
    let text=typeof value==='string'?value:object(value)?value.message||value.detail||value.description||value.item||'':'';text=humanCheck(clean(text)).trim();const key=text.replace(/[。！!\s]+$/,'');if(!text||seenChecks.has(key))return;seenChecks.add(key);checks.push({kind,text});
  };
  if(require('./draft-handoff.cjs').accepted(state)){check('用户已选择保留待核实项进入文档步骤；这只是讨论草案，不代表问题已核实、已预约或出票。');for(const x of state.draftHandoff.pendingChecks||[])check(x);for(const x of state.draftHandoff.conflicts||[])check(x,'conflict');}
  for(const x of quality?.issues||[])check(x);
  for(const x of Array.isArray(review.conflicts)?review.conflicts:[])check(x,'conflict');
  if(multi){for(const p of journeyCalendar.pending)check(p.question,p.blocking?'conflict':'pending');check('逐腿交通与各站抵离窗口分别核实；停留日历不代表实际交通日期。');}else if(!state.recommendedTransport)check(require('./transport-activity.cjs').sameCityTrip(state)?'同城接驳方式、上下车地点与实际耗时仍待核实。':'往返交通、实际到达离开窗口及校门接驳仍待核实。');
  check('团体预约、接待名额、师生优惠及全程报价仍需核实；本行程单不代表已预约或出票。');
  for(const x of Array.isArray(budget.missing)?budget.missing:[])check(x);
  for(const x of Array.isArray(review.pendingChecks)?review.pendingChecks:[])check(x);
  for(const x of Object.values(object(state.pendingClarifications)?state.pendingClarifications:{}))if(object(x))check(x.question);
  if(fees.some(x=>x.amount===null)||!fees.length)check('存在待报价项目，缺价不按0元计入，已知参考小计不是全程总价。');
  if(totals.denominatorPending)check('团队人数未明确，不从团体金额推算人均费用。');
  const links=[],seenLinks=new Set(),addLink=(label,value)=>{const url=safeUrl(value);if(!url||seenLinks.has(url))return;seenLinks.add(url);links.push({label:clean(label)||'原始资源',url});};
  for(const fee of fees)if(fee.comparison)addLink(fee.name+'页面参考',fee.comparison.url);
  const transport=!multi&&object(state.recommendedTransport)?state.recommendedTransport:null,legs=[];
  if(transport){for(const[direction,key]of [['去程','outbound'],['返程','return']]){const leg=transport[key];if(!object(leg))continue;const selected=Boolean(state.confirmedTransport?.ref&&state.confirmedTransport.ref===transport.ref);const timing=qualityTools.transportTimeline(state).find(x=>x.key===key);legs.push({direction,date:timing?.departureDate||null,arrivalDate:timing?.arrivalDate||null,name:clean(leg.train||leg.name)||'方式待核实',from:clean(leg.from)||'站点待核实',to:clean(leg.to)||'站点待核实',start:clock(leg.depart),end:clock(leg.arrive),amount:money(leg.price),selected});addLink(direction+'来源与跳转',leg.link);}}
  if(multi)for(const leg of state.journeyLegPlan?.legs||[]){
    if(!object(leg))continue;const execution=state.journeyExecution?.legs?.[leg.id]||{},candidate=object(execution.selected)?execution.selected:object(execution.recommended)?execution.recommended:null,current=Boolean(leg.signature&&candidate?.signature===leg.signature&&(!execution.signature||execution.signature===leg.signature));
    const option=current?candidate:null;
    const constraints=leg.source==='user_constraint'?[['本段出发要求',leg.hardConditions?.leg_departureAt],['本段抵达要求',leg.hardConditions?.leg_arrivalAt]].filter(([,value])=>typeof value==='string'&&value.trim()).map(([label,value])=>({label,text:clean(value)})):[];
    for(const constraint of constraints)add((leg.toNode==='return'?'末段':`第${leg.order||legs.length+1}段`)+(constraint.label.includes('抵达')?'抵达要求':'出发要求'),constraint.text);
    legs.push({direction:`第${leg.order||legs.length+1}腿`,name:clean(option?.train||option?.name||leg.mode)||'交通方式待明确',from:clean(leg.from)||'起点待明确',to:clean(leg.to)||'终点待明确',date:fullDate(leg.dateExact)?.iso||null,dateText:clean(leg.dateRaw),arrivalDate:fullDate(option?.arrivalDateExact)?.iso||null,start:clock(option?.depart),end:clock(option?.arrive),amount:money(option?.price),unit:UNIT[option?.unit]||(option?.unit==='per_ticket'?'元/票':'计价单位待核实'),selected:current&&object(execution.selected),constraints,verification:execution.deferred===true?'用户暂缓交通核实，实际日期班次待确认':'供应方参考；余量与实际接驳待核实'});
    if(option)addLink('第'+(leg.order||legs.length)+'腿来源与跳转',option.link);
    if(current)for(const receipt of execution.artifact?.resourceReceipts||[])if(receipt?.payload?.ok===true)for(const url of receipt.payload.links||[])addLink('逐腿交通资料',url);
  }
  if(!multi)for(const item of Array.isArray(data('03').candidates)?data('03').candidates:[])for(const url of Array.isArray(item?.sourceLinks)?item.sourceLinks:[])addLink((clean(item.name)||'场馆')+'资料',url);
  for(const[role,label]of [['03','场馆资料'],['04','交通资料'],['06','住宿餐饮资料'],['07','复核资料']])if((!multi||!['03','04'].includes(role))&&(!multi||role!=='06'||budget===rawBudget)&&artifacts[role]&&!artifacts[role].stale)for(const receipt of Array.isArray(artifacts[role].resourceReceipts)?artifacts[role].resourceReceipts:[])if(receipt?.payload?.ok===true)for(const url of Array.isArray(receipt.payload.links)?receipt.payload.links:[])addLink(label,url);
  const stops=multi?journeyCalendar.stops.map(stop=>{const original=journeyStops.find(s=>s.id===stop.stopId),entry=state.journeyExecution?.stops?.[stop.stopId]||{},selected=(Array.isArray(entry.selectedSpots)?entry.selectedSpots:[]).map(x=>clean(typeof x==='string'?x:x?.name)).filter(Boolean);for(const receipt of entry.venue?.resourceReceipts||[])if(receipt?.payload?.ok===true)for(const url of receipt.payload.links||[])addLink((clean(stop.city)||'该站')+'场馆资料',url);const checks=[...(entry.venue?.result?.data?.pendingChecks||[]),...(entry.route?.conflicts||[]),...(entry.route?.corrections||[]),...(entry.budget?.result?.data?.missing||[])].map(x=>humanCheck(clean(x))).filter(Boolean);return {stopId:stop.stopId,order:stop.stopOrder,city:clean(stop.city)||'城市待选择',stay:typeof stop.stayDays==='number'?(stop.stayDays===0.5?'半天':stop.stayDays+'天'):'停留天数待明确',dates:stop.expectedDays.map(d=>fullDate(d.date)?.iso).filter(Boolean),dateText:clean(original?.dateText),days:stop.expectedDays.map(d=>d.day),selected,costIntents:stopCostIntents(state,stop.stopId,clean),...stopDailyProjection(entry,clean,stop.expectedDays),checks:[...new Set(checks)],complete:entry.route?.complete===true&&journeyDays.filter(d=>d.stopIds.includes(stop.stopId)).every(d=>d.parts.some(p=>p.stopId===stop.stopId)),selectionConfirmed:entry.selectionConfirmed===true};}):[];
  const routine=[],routineState=state.dailyPlan?.routine,routineValue=object(routineState?.value)?routineState.value:object(data('03').routine)?data('03').routine:null;
  if(routineValue&&Number.isInteger(r.tripDays))for(const[key,label]of Object.entries({breakfast:'早餐',lunch:'午餐',dinner:'晚餐',nap:'午休',sleep:'睡眠'}))if(typeof routineValue[key]==='string')routine.push({label,value:clean(routineValue[key]),confirmed:routineState?.confirmed===true});
  // This independent section represents saved user constraints, never model
  // session claims or booking flags. Do not serialize IDs, raw history or state.
  const fixedSessions=(Array.isArray(state.fixedSessions)?state.fixedSessions:[]).filter(row=>object(row)&&row.source==='user_constraint').map(row=>({
    venue:typeof row.venue==='string'?clean(row.venue):'',description:typeof row.description==='string'?clean(row.description):'',
    day:positiveInteger(row.day)?String(row.day):typeof row.day==='string'?clean(row.day):'',date:typeof row.date==='string'?clean(row.date):'',
    start:clock(row.start),end:clock(row.end),endDate:typeof row.endDate==='string'?clean(row.endDate):'',
    required:row.required===true?'必选参加意向':row.required===false?'可选参加意向':'是否必选待明确',bookingClaim:typeof row.bookingClaim==='string'?clean(row.bookingClaim):''
  }));
  for(const day of days){const allowed=periodsFor(state,day.day);day.scope=allowed.length&&allowed.length<3?allowed.map(x=>({AM:'上午',PM:'下午',EVENING:'晚间'}[x])).join('、'):'';}
  const choices=!multi&&state.dailyPlan?.confirmed===true?stopDailyProjection({dailyPlan:state.dailyPlan},clean,Array.from({length:dayCount(r)},(_,i)=>({day:i+1,date:days.find(d=>d.day===i+1)?.date?.iso||null,periods:periodsFor(state,i+1)}))).choices:[];
  const lodging=quality?.lodging?{text:clean(quality.lodging.text),checkIn:quality.lodging.checkIn,checkOut:quality.lodging.checkOut,nights:quality.lodging.nights,confirmed:false}:null;
  const learning=(quality?.learning||[]).map(x=>Object.fromEntries(Object.entries(x).map(([k,v])=>[k,clean(v)])));
  const transferChecks=(quality?.transfers||[]).map(x=>({day:x.day,text:clean(x.text)}));
  const presale=!multi&&transport?clean(require('./rail-presale.cjs').explanation(state)):'';
  if(presale)addLink('铁路预售规则（12306）',require('./rail-presale.cjs').SOURCE||'https://help.12306.cn/cms/answer/h5/001531826595438842083440b580b2e0');
  const lodgingCards=multi?[]:qualityTools.lodgingCards(state,budget).map(x=>Object.fromEntries(Object.entries(x).map(([key,value])=>[key,typeof value==='string'?clean(value):value])));
  const todos=multi?[]:require('./trip-todos.cjs').list(state).map(x=>({title:clean(x.title),detail:clean(x.detail),priority:x.priority,action:clean(x.action)})),venueChecks=multi?[]:require('./feasibility-evidence.cjs').venueChecks(state).map(x=>({name:clean(x.name),date:clean(x.date),status:x.status,detail:clean([...x.issues,x.openingText,x.reservationText,x.note].filter(Boolean).join('；'))}));
  for(const r of quality?.transfers||[])if(r.map?.status==='reference')addLink(r.from+'到'+r.to+'地图参考',r.map.navigationUrl);
  return {todos,venueChecks,mapAttribution:quality?.transfers.some(x=>x.map?.status==='reference')?require('./osm-routing.cjs').ATTRIBUTION:'',lodgingCards,lodging,learning,transferChecks,presale,selectionMissing:quality?.selection.missing.map(clean)||[],title:clean(options.title)||'行小伴 · 研学行程单',from:clean(r.departCity)||'出发地待明确',to:multi?stops.map(s=>s.city).join(' → '):clean(r.destination)||'目的地待选择',multi,stops,conditions:rows,days,fees,totals,checks:prioritizeChecks(checks),links,legs,routine,fixedSessions,choices,selectedSpots:multi?[]:(Array.isArray(state.selectedSpots)?state.selectedSpots:[]).map(clean).filter(Boolean),totalDays:dayCount(r),actualDuration:durationText(state),expandAll:options.expandAll===true};
}
const CSS=`:root{color-scheme:light;--ink:#182b3a;--muted:#617584;--line:#dce7ec;--blue:#146e86;--paper:#fff;--soft:#f3f8fa;--amber:#8e5a13}*{box-sizing:border-box}body{margin:0;background:#edf3f6;color:var(--ink);font:15px/1.7 system-ui,-apple-system,"Microsoft YaHei","PingFang SC",sans-serif}main{max-width:1050px;margin:32px auto;padding:42px 48px;background:var(--paper);border-radius:20px;box-shadow:0 12px 40px #16394b12}header{padding-bottom:24px;border-bottom:2px solid var(--blue)}.eyebrow{color:var(--blue);font-weight:700;letter-spacing:.12em;font-size:12px}h1{font-size:30px;line-height:1.3;margin:10px 0}h2{font-size:20px;margin:0 0 14px}h3{font-size:16px;margin:0}p{margin:8px 0}.lead{font-size:19px}.muted,small{color:var(--muted)}.badge{display:inline-block;background:#e4f2f5;color:#135e72;padding:3px 12px;border-radius:20px;font-size:12px}.warning{background:#fff8eb;border-left:4px solid #e6b462;padding:14px 18px;margin:22px 0;color:#745019}.section{margin-top:28px}.facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 24px}.fact{border-bottom:1px solid var(--line);padding:9px 0}.fact dt{color:var(--muted);font-size:12px}.fact dd{margin:2px 0;white-space:pre-wrap;overflow-wrap:anywhere}.checks{margin:0;padding-left:22px}.checks li{margin:8px 0}.checks .conflict{color:#9a3d2e;font-weight:600}.transport{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.leg{border:1px solid var(--line);border-radius:12px;padding:16px}.routine{display:flex;gap:12px;flex-wrap:wrap;background:var(--soft);padding:14px;border-radius:12px}.routine span{white-space:pre-wrap}.day{border:1px solid var(--line);border-radius:12px;margin:12px 0;overflow:hidden}.day summary{padding:14px 18px;background:var(--soft);cursor:pointer;font-weight:650}.day summary small{font-weight:400;margin-left:10px}.day-body{padding:14px 20px}.day-note{background:#faf5e9;padding:9px 12px;border-radius:7px;color:var(--amber);white-space:pre-wrap}.timeline{list-style:none;padding:0;margin:8px 0}.timeline li{display:grid;grid-template-columns:112px 1fr;gap:14px;border-bottom:1px solid var(--line);padding:12px 0}.timeline li:last-child{border:0}.time{font-variant-numeric:tabular-nums;color:var(--blue);font-size:13px}.event-name,.verification{overflow-wrap:anywhere;white-space:pre-wrap}.verification{font-size:12px;color:var(--muted)}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:11px 10px;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}th{background:var(--soft);color:#365260}.amount{font-variant-numeric:tabular-nums;white-space:nowrap}.price-pending{color:var(--amber)}.totals{margin-top:12px;padding:12px 16px;background:var(--soft);border-radius:10px}.sources{padding-left:22px}.sources li{margin:8px 0}.sources a{color:var(--blue);overflow-wrap:anywhere}footer{margin-top:30px;border-top:1px solid var(--line);padding-top:16px;font-size:12px;color:var(--muted)}.print-only{display:none}@media(max-width:700px){main{margin:0;padding:25px 18px;border-radius:0}.facts,.transport{grid-template-columns:1fr}.timeline li{grid-template-columns:86px 1fr;gap:8px}h1{font-size:25px}table{font-size:12px}th,td{padding:8px 5px}}@page{size:A4;margin:15mm}@media print{body{background:#fff;font-size:10pt;color:#111}main{margin:0;padding:0;border-radius:0;box-shadow:none;max-width:none}.screen-only{display:none!important}.print-only{display:block!important}header{padding-bottom:12px}.section{margin-top:18px}h1{font-size:22pt}h2{font-size:14pt;break-after:avoid}.facts{grid-template-columns:repeat(2,1fr)}.print-day{break-inside:avoid;border-top:1px solid #aaa;margin:16px 0;padding-top:10px}.print-day .day-body{padding:4px 0}.timeline li{padding:5px 0}.day-note,.warning,.routine,.totals{background:#fff;border:1px solid #ccc}thead{display:table-header-group}tr{break-inside:avoid}a{color:#111;text-decoration:underline}footer{break-inside:avoid}}`;
function dayBody(day,compactRoutine=false){
  const note=[day.scope?`本日只安排${day.scope}半天，未扩为全天。`:'',day.note||''].filter(Boolean).map(x=>`<p class="day-note">${esc(x)}</p>`).join('');
  const shown=compactRoutine?day.events.filter(e=>e.routineException||!['meal','rest','sleep'].includes(e.kind)||!/^(早餐|午餐|晚餐|午休|休息|睡眠)$/.test(e.name)):day.events;
  const events=shown.length?`<ol class="timeline">${shown.map(e=>`<li><div class="time">${esc(e.start||'时段待核实')}${e.end?'—'+esc(e.end):''}</div><div><div class="event-name">${e.city?'<span class="badge">'+esc(e.city)+'</span> ':''}${esc(e.name)}</div><div class="verification">${esc(e.verification)}</div></div></li>`).join('')}</ol>`:'<p class="muted">本日活动留白或待安排，未补入未经选择的活动。</p>';
  return `<div class="day-body">${note}${events}</div>`;
}
function stopDailyHtml(stop){
 const routine=stop.routine.length?'<p class="muted">团队作息意向，非当地作息事实：</p><div class="routine">'+stop.routine.map(x=>'<span>'+esc(x.confirmed?'用户确认':'待确认建议')+' '+esc(x.label)+' '+esc(x.value)+'</span>').join('')+'</div>':'';
 const choices=stop.choices.length?'<p>分时段景点意向：</p><ul>'+stop.choices.map(x=>'<li>第'+x.day+'天'+esc(x.period)+' · '+esc(x.target===null?'目标待明确':'目标'+x.target+'个')+' · '+esc(x.names.join('、')||(x.target===0?'明确留白':'名单待补充'))+' · '+esc(x.durationConflict?'超出当前时长，需调整':x.confirmed?'用户确认的景点意向':'待用户确认')+'</li>').join('')+'</ul>':'';
 const checks=stop.checks.length?'<details><summary>本城待办（'+stop.checks.length+'项）</summary><ul>'+stop.checks.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul></details>':'';return stop.costIntents.map(x=>'<p class="day-note">'+esc(x.label)+'：'+esc(x.text)+'</p>').join('')+routine+choices+checks;
}
function renderItineraryHtml(state,options={}){
  const p=project(state,options),conditions=p.conditions.map(x=>`<div class="fact"><dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd></div>`).join('');
  const highlights=p.multi?'<div class="facts">'+p.conditions.filter(x=>['出发时间','研学天数','往返交通口径','交通口径原话','团队人数','预算原话','最后返回城市','返校要求'].includes(x.label)||/末段(?:抵达|出发)要求/.test(x.label)).map(x=>`<div class="fact"><dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd></div>`).join('')+'</div>':'';
  const checkItems=rows=>rows.map(x=>`<li class="${x.kind==='conflict'?'conflict':'pending'}">${esc(x.text)}</li>`).join(''),head=headlineChecks(p.checks);
  const checklist=p.checks.length?`<div class="check-screen screen-only"><ol class="checks priority-checks">${checkItems(head.top)}</ol>${head.rest.length?`<details class="more-checks" style="margin-top:12px;padding:12px 16px;border:1px solid #dce7ec;border-radius:10px"><summary class="muted" style="cursor:pointer">更多待核实事项（${head.rest.length}项）${head.rest.some(x=>x.kind==='conflict')?' · 含其他冲突':''}</summary><ol class="checks" start="${head.top.length+1}">${checkItems(head.rest)}</ol></details>`:''}</div><div class="check-print print-only"><ol class="checks">${checkItems(p.checks)}</ol></div>`:'<p>出发前仍需核实实际交通、价格和团体接待。</p>';
  const traffic=p.legs.length?`<div class="transport">${p.legs.map(l=>`<article class="leg"><span class="badge">${l.selected?'已选意向':'候选或待定意向'} · ${esc(l.direction)}</span><h3>${esc(l.name)}</h3><p>${esc(l.from)} → ${esc(l.to)}</p>${'<p>出发日期：'+esc(l.date||l.dateText||'待核实')+'；到达日期：'+esc(l.arrivalDate||'待核实')+'</p>'}<p>${esc(l.start||'出发时刻待核实')}—${esc(l.end||'到达时刻待核实')}</p>${(l.constraints||[]).map(x=>'<p class="day-note">'+esc(x.label)+'（用户原话）：'+esc(x.text)+'</p>').join('')}<small>${l.amount===null?'票价待核实':p.multi?'参考 '+l.amount+' '+esc(l.unit):'单人参考 '+l.amount+' 元'}；余量和实际接驳待核实。</small></article>`).join('')}</div>`:(require('./transport-activity.cjs').sameCityTrip(state)?'<p class="muted">同城出行：市内接驳方式、上下车地点与实际耗时待核实。</p>':'<p class="muted">尚无完整、有来源的往返交通组合，实际到达离开窗口待核实。</p>');
  const stops=p.multi?`<section class="section"><h2>逐站城市与停留意向</h2><p class="muted">活动日期与交通日期分别记录；未明确的日期保留未知。</p>${p.stops.map(s=>`<article class="leg"><h3>第${s.order}站 · ${esc(s.city)} · ${esc(s.stay)}</h3><p>活动日序：${esc(s.days.map(d=>'第'+d+'天').join('、')||'待明确')}；日期：${esc(s.dates.join('、')||s.dateText||'待明确')}</p><p>${s.selected.length?'已选场馆意向：'+esc(s.selected.join('、')):'本城场馆留白，尚未选择'}</p>${stopDailyHtml(s)}<small>${s.complete?'本城日序条目已保存，活动接待仍待核实':'本城活动尚有留白或需重新安排'}</small></article>`).join('')}</section>`:'';
  const routine=p.routine.length?`<section class="section"><h2>通用三餐与休息${p.routine.every(x=>x.confirmed)?' · 用户确认的作息意向':' · 待确认建议'}</h2><p class="muted">以下是通用作息意向；交通日和单日例外另列，返程后不默认安排目的地团餐或住宿。</p><div class="routine">${p.routine.map(x=>`<span>${esc(x.label)} ${esc(x.value)}</span>`).join('')}</div></section>`:'';
  const todoSection=p.todos.length?'<section class="section"><h2>当前待处理清单</h2><ol>'+p.todos.map(x=>'<li><strong>'+esc(x.title)+(x.priority===1?' · 优先处理':'')+'</strong><p>'+esc(x.detail)+'</p><small>在对话回复：'+esc(x.action)+'</small></li>').join('')+'</ol></section>':'';
  const venueSection=p.venueChecks.length?'<section class="section"><h2>场馆日期与接待规则核对</h2><ul>'+p.venueChecks.map(x=>'<li><strong>'+esc(x.name)+' · '+esc(x.date||'日期待明确')+'</strong>：'+esc(x.detail)+'</li>').join('')+'</ul></section>':'';
  const lodging=p.lodging?'<section class="section"><h2>住宿日期与接待条件建议</h2><p>'+esc(p.lodging.text)+'</p><p class="muted">候选商家仅供比较；未选定的酒店不作为已预订住宿，不从人数自动推房间数。</p></section>':'';
  const hotelCards=p.lodgingCards.length?'<section class="section"><h2>住宿候选比较 · 未预订</h2>'+p.lodgingCards.map(x=>'<article class="leg"><h3>'+esc(x.name)+'</h3><span class="badge">'+(x.selected?'用户选定的住宿意向':'候选，未选定')+'</span><p>地址：'+esc(x.address)+'；房型：'+esc(x.roomType)+'</p><p>房间数：'+esc(x.roomCount??'待确认')+'；晚数：'+esc(x.nightCount??'待确认')+'；早餐：'+esc(x.breakfast)+'</p><p>'+esc(x.dates)+'</p><p>'+esc(x.quote)+'</p><small>'+esc(x.verification)+'</small></article>').join('')+'</section>':'';
  const learning=p.learning.length?'<section class="section"><h2>研学问题与成果建议</h2><p class="muted">以下由系统自主设计，场馆是否提供课程或操作体验仍待核实。</p>'+p.learning.map(x=>'<article class="leg"><h3>'+esc(x.name)+'</h3><p>'+esc(x.question)+'</p><p>'+esc(x.task)+'</p><small>'+esc(x.output)+'</small></article>').join('')+'</section>':'';
  const transfers=p.transferChecks.length?'<section class="section"><h2>转场核对</h2><ul>'+p.transferChecks.map(x=>'<li>'+esc(x.text)+'</li>').join('')+'</ul></section>':'';
  const fixedSessions=p.fixedSessions.length?`<section class="section fixed-sessions"><h2>固定场次 · 用户意向</h2><p class="muted">以下为用户明确填写的场次约束，按原场馆、日期和钟点记录；供应方确认未知，尚不能视为已预约、已出票或已排入日程。</p><table><thead><tr><th>日期与日序</th><th>原场馆与活动</th><th>原定时刻</th><th>意向与确认状态</th></tr></thead><tbody>${p.fixedSessions.map(s=>`<tr><td>${esc(s.date||'日期待明确')}<br><small>${s.day?esc(/^第.+天$/.test(s.day)?s.day:'第'+s.day+'天'):'日序待明确'}</small></td><td><strong>${esc(s.venue||'场馆待明确')}</strong><br>${esc(s.description||'活动内容待明确')}</td><td>${esc(s.start||'开始待明确')}—${esc(s.end||'结束待明确')}${s.endDate?'<br><small>结束日期：'+esc(s.endDate)+'</small>':''}</td><td>${esc(s.required)}<br><strong>供应方确认未知</strong>${s.bookingClaim?'<br><small>用户预约声称（未核实）：'+esc(s.bookingClaim)+'</small>':''}</td></tr>`).join('')}</tbody></table></section>`:'';
  const screen=p.days.map((d,i)=>`<details class="day" data-day="${d.day}"${p.expandAll||p.days.length<=3||i===0?' open':''}><summary>第${d.day}天${d.cities.length?' · '+esc(d.cities.join(' / ')):''}${d.date?' · '+esc(d.date.label):' · 日期待明确'}<small>${d.events.filter(e=>!['meal','rest','sleep','transport','traffic'].includes(e.kind)).length}项活动意向</small></summary>${dayBody(d,p.routine.length>0)}</details>`).join('');
  const print=p.days.map(d=>`<article class="print-day" data-print-day="${d.day}"><h3>第${d.day}天${d.cities.length?' · '+esc(d.cities.join(' / ')):''}${d.date?' · '+esc(d.date.label):' · 日期待明确'}</h3>${dayBody(d,p.routine.length>0)}</article>`).join('');
  const feeRows=p.fees.map(f=>`<tr><td>${f.city?'<span class="badge">'+esc(f.city)+'</span> ':''}${esc(f.category)}<br><strong>${esc(f.name)}</strong></td><td class="amount${f.amount===null?' price-pending':''}">${f.amount===null?'待报价':esc(f.amount)}${f.comparison?'<br><small>'+esc(f.comparison.text)+'</small>':''}</td><td>${esc(f.unit)}${f.referenceOnly?'<br><small>候选单价，未计入方案小计</small>':''}</td><td>${esc(f.verification)}</td></tr>`).join('');
  const totals=[p.totals.perPerson!==null?'已知参考小计：'+p.totals.perPerson+'元/人':'',p.totals.group!==null?'团体已知参考小计：'+p.totals.group+'元':'',p.totals.denominatorPending?'人数未明确，团体金额未换算为人均。':'','缺报价不按0元计；以上均非已锁定的全程成交总价。'].filter(Boolean).map(esc).join('<br>');
  const sourceHtml=p.links.length?`<ol class="sources">${p.links.map(x=>`<li>${esc(x.label)}：<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.label)} · 打开原始页面</a></li>`).join('')}</ol>`:'<p class="muted">尚无可导出的安全HTTP/HTTPS资源链接。</p>';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'"><title>${esc(p.title)}</title><style>${CSS}</style></head><body><main><header><div class="eyebrow">行小伴 · 师生研学</div><h1>${esc(p.title)}</h1><p class="lead">${esc(p.from)} → ${esc(p.to)}</p><span class="badge">讨论草案 · 供应方参考与用户意向</span>${highlights}</header><div class="warning">已记录的条件和选择不代表完成预约或出票。价格、余量、开放与团体接待仍须核实。</div><section class="section"><h2>出发前优先核对</h2>${checklist}</section><section class="section"><h2>已记录的出行条件</h2><dl class="facts">${conditions}</dl>${p.selectedSpots.length?'<p class="muted">用户已选场馆意向：'+esc(p.selectedSpots.join('、'))+'；接待条件仍待核实。</p>':''}</section><section class="section"><h2>${p.multi?'逐腿交通':'往返交通'}</h2>${traffic}${p.presale?'<p class="day-note">'+esc(p.presale).replace(/\n/g,'<br>')+'</p>':''}</section>${stops}${routine}${lodging}${hotelCards}${fixedSessions}<section class="section"><h2>逐日时间轴</h2><p class="muted">${p.multi?'展示':'保存'}${p.days.length}个日期条目${p.totalDays?' / 计划'+p.actualDuration:''}。日期齐全不代表活动已落实；可展开各日查看，打印时展示全部日期。</p><div class="screen-only">${screen||'<p>尚未生成逐日安排。</p>'}</div><div class="print-only">${print||'<p>尚未生成逐日安排。</p>'}</div></section>${transfers}${venueSection}${todoSection}${learning}<section class="section"><h2>费用参考与缺项</h2><table><thead><tr><th>项目</th><th>金额</th><th>计价口径</th><th>核实状态</th></tr></thead><tbody>${feeRows||'<tr><td colspan="4" class="price-pending">尚无费用报价，不能据此认定预算达标。</td></tr>'}</tbody></table><div class="totals">${totals}</div></section><section class="section"><h2>原始资源与跳转</h2><p class="muted">以下链接来自已保存资源；实际价格与余量以打开后的信息为准。</p>${sourceHtml}</section><footer>${p.mapAttribution?esc(p.mapAttribution)+'<br>':''}可使用浏览器打印为PDF。打印版展开全部日期。此文件没有公开分享地址，不执行购票、预约或外部数据请求。</footer></main></body></html>`;
}
function csvCell(value){const raw=String(value??''),safe=/^[\s\uFEFF\u200B-\u200D\u2060]*[=+\-@]/u.test(raw)?"'"+raw:raw;return '"'+safe.replace(/"/g,'""')+'"';}
function renderItineraryCsv(state,options={}){
  options=object(options)?options:{};
  const p=project(state,options),rows=[['记录类型','天次','日期','开始','结束','名称/项目','内容/说明','金额（元）','计价口径','核实状态','资源链接']];
  rows.push(['说明','','','','',p.title,'讨论草案；尚不代表完成预约或出票，缺报价不按0元计算。','','','待核实','']);
  for(const x of p.conditions)rows.push(['条件','','','','',x.label,x.value,'','','用户输入或待明确','']);
  for(const x of p.todos)rows.push(['处理项','','','','',x.title,x.detail+'；对话操作：'+x.action,'','',x.priority===1?'优先处理':'待处理','']);
  for(const x of p.venueChecks)rows.push(['场馆核对','',x.date||'待明确','','',x.name,x.detail,'','',x.status==='reference_conflict'?'来源规则参考冲突':x.status==='reference'?'来源规则参考，非预约确认':'待核实','']);
  if(p.mapAttribution)rows.push(['说明','','','','','地图数据来源',p.mapAttribution,'','','非实时路况，不保证大巴通行','']);
  for(const x of p.checks)rows.push([x.kind==='conflict'?'冲突':'待办','','','','','出发前需核对',x.text,'','','待核实','']);
  for(const s of p.stops){rows.push(['城市站点',s.days.join('、'),s.dates.join('、')||s.dateText||'待明确','','','第'+s.order+'站 '+s.city,[s.stay,s.selected.length?'已选场馆意向：'+s.selected.join('、'):'场馆留白待选择'].join('；'),'','','用户停留意向，实际交通抵离未知','']);for(const x of s.costIntents)rows.push(['费用意向','','','','',s.city+' '+x.label,x.text,'','',x.confirmed?'用户确认的数量意向，非预订':'数量待确认，非预订','']);for(const x of s.routine)rows.push(['作息','','','','',s.city+' '+x.label,x.value,'','',x.confirmed?'用户确认的团队作息意向，非当地事实':'待确认的团队作息建议，非当地事实','']);for(const x of s.choices)rows.push(['景点意向',x.day,'待明确','','',s.city+' '+x.period,[x.target===null?'目标待明确':'目标'+x.target+'个',x.names.join('、')||(x.target===0?'明确留白':'名单待补充')].join('；'),'','',x.durationConflict?'超出当前时长，需调整':x.confirmed?'用户确认的景点意向':'待用户确认','']);for(const text of s.checks)rows.push(['待办','','','','',s.city+'待办',text,'','','待核实','']);}
  for(const l of p.legs){rows.push(['交通','',l.date||l.dateText||'',l.start||'待核实',l.end||'待核实',l.direction+' '+l.name,l.from+'→'+l.to+('；到达日期：'+(l.arrivalDate||'待核实')),l.amount??'待报价',p.multi?l.unit:'元/人/单程',l.selected?'已选意向，余量与接驳待核实':'候选意向，待用户选择','']);for(const x of l.constraints||[])rows.push(['交通约束','','','','',l.direction+' '+x.label,x.text,'','','用户原话，非供应方实际时刻','']);}
  if(p.presale)rows.push(['交通约束','','','','','铁路预售期与出票状态',p.presale,'','','预售规则说明，不代表可售或出票','']);
  if(p.lodging)rows.push(['住宿建议','','','','','入住退房与晚数建议',p.lodging.text,'','','建议待确认，不作为计费数量','']);
  for(const x of p.lodgingCards)rows.push(['住宿候选','','','','',x.name,[x.selected?'用户选定的住宿意向':'候选，未选定','地址：'+x.address,'房型：'+x.roomType,'房间数：'+(x.roomCount??'待确认'),'晚数：'+(x.nightCount??'待确认'),'早餐：'+x.breakfast,x.dates,x.quote].join('；'),'','',x.verification,'']);
  for(const x of p.learning)rows.push(['研学任务','','','','',x.name,[x.question,x.task,x.output].join('；'),'','',x.verification,'']);
  for(const x of p.transferChecks)rows.push(['转场',x.day,'','','','场馆间接驳核对',x.text,'','','路线耗时与团体缓冲待核实','']);
  for(const x of p.routine)rows.push(['作息','','','','',x.label,x.value,'','',x.confirmed?'用户确认的作息意向':'待确认建议','']);
  for(const x of p.choices)rows.push(['景点意向',x.day,x.date||'待明确','','',p.to+' '+x.period,[x.target===null?'目标待明确':'目标'+x.target+'个',x.names.join('、')||(x.target===0?'明确留白':'名单待补充')].join('；'),'','',x.durationConflict?'超出当前时长，需调整':x.confirmed?'用户确认的景点意向':'待用户确认','']);
  for(const s of p.fixedSessions)rows.push(['固定场次',s.day||'待明确',s.date||'待明确',s.start||'待明确',s.end||'待明确',s.venue||'场馆待明确',[s.description||'活动内容待明确',s.endDate?'结束日期：'+s.endDate:'',s.required,s.bookingClaim?'用户预约声称（未核实）：'+s.bookingClaim:''].filter(Boolean).join('；'),'','','用户意向；供应方确认未知','']);
  for(const d of p.days){rows.push(['日期',d.day,d.date?.iso||'待明确','','','第'+d.day+'天',[d.cities.length?'城市：'+d.cities.join(' / '):'',d.scope?d.scope+'半天':'',d.note||(!d.events.length?'活动留白或待安排':'')].filter(Boolean).join('；'),'','','日期条目不等于预约落实','']);for(const e of d.events)rows.push(['日程',d.day,d.date?.iso||'待明确',e.start||'待核实',e.end||'待核实',e.name,e.city?'城市：'+e.city:'','','',e.verification,'']);}
  for(const f of p.fees)rows.push(['费用','','','','',f.name,(f.city?f.city+'｜':'')+f.category,f.amount??'待报价',f.unit,[f.referenceOnly?'候选单价，未计入小计；'+f.verification:f.verification,f.comparison?.text||''].filter(Boolean).join('；'),'']);
  if(p.totals.perPerson!==null)rows.push(['小计','','','','','已知参考人均小计','尚非全程总价',p.totals.perPerson,'元/人','未锁定实际成交价','']);
  if(p.totals.group!==null)rows.push(['小计','','','','','团体已知参考小计','尚非全程总价',p.totals.group,'元/团','未锁定实际成交价','']);
  if(p.totals.denominatorPending)rows.push(['待办','','','','','人数待明确','团体金额未换算成人均费用','','','分母未知，不擅自分摊','']);
  for(const x of p.links)rows.push(['来源','','','','',x.label,'供应方原始链接','','','价格余量以打开后为准',x.url]);
  return (options.includeBom===false?'':'\uFEFF')+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
module.exports={renderItineraryHtml,renderItineraryCsv,projectItinerary:project,humanCheck};
