'use strict';
// Controller-only completeness of a user-confirmed financial scope. Complete
// means a complete reference calculation, never locked prices or safe travel.
const qty=require('./cost-quantities.cjs');
const {singleFareBasis}=require('./transport-fare-basis.cjs');
const guards=require('./guardrails.cjs');
const {journeyWindow}=require('./itinerary.cjs');
const {buildJourneyCalendar}=require('./journey-itinerary.cjs');
const {projectJourneyCosts}=require('./journey-quantity-input.cjs');
const {receiptCityConflict}=require('./journey-orchestrator.cjs');
const clone=x=>JSON.parse(JSON.stringify(x));
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const int=x=>Number.isSafeInteger(x)&&x>=0;
const money=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&Math.abs(x*100-Math.round(x*100))<1e-7;
const sameCity=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.trim().replace(/市$/,'')===b.trim().replace(/市$/,'');
const exact=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
const unique=x=>[...new Set(x)];
const LABEL={intercity:'城际交通',lodging:'住宿',dining:'餐饮',transfer:'市内接驳',insurance:'保险',activities:'场馆活动',sessions:'固定课程'};
const WORD={intercity:'(?:城际交通|跨城交通|往返交通)',lodging:'(?:住宿|酒店住宿)',dining:'(?:餐饮|用餐|团餐)',transfer:'(?:市内交通|市内接驳|接驳)',insurance:'(?:保险|旅行保险)',activities:'(?:活动费用|场馆活动|门票)',sessions:'(?:课程费用|课程费|讲座费|材料费)'};
const KINDS=Object.keys(WORD);
function scopeRows(scope){return scope?.version===1&&Array.isArray(scope.decisions)?scope.decisions.filter(d=>object(d)&&KINDS.includes(d.kind)&&['include','exclude'].includes(d.mode)&&d.source==='user_text'&&d.status==='confirmed'&&typeof d.raw==='string'&&d.raw.trim()):[];}
function interpretBudgetScopeTurn({state={},message}={}){
 const previous={version:1,decisions:clone(scopeRows(state.budgetScope))},scope=clone(previous),consumedSpans=[],deferredScoping=[];let handled=false;
 if(typeof message!=='string'||!message.trim()||/^[\[{]/.test(message.trim()))return {handled:false,changed:false,scope,consumedSpans,deferredScoping};
 const stops=(state.journeyStops||[]).filter(s=>s.source==='user_constraint');
 for(const part of message.matchAll(/[^，,。；;\n]+/g)){
  const raw=part[0],ordinal=/第\s*([0-9一二两三四五六七八九十]+)\s*站/.exec(raw);let stopId=null;
  if(ordinal){const {numberValue}=require('./requirements.cjs');const stop=stops.find(s=>s.order===numberValue(ordinal[1]));if(stop)stopId=stop.id;}
  else{const matches=stops.filter(s=>s.city&&new RegExp('(?:^|在|到|\\s)'+s.city.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?:市)?(?:这站|本站|的|\\s)').test(raw));if(matches.length>1)continue;if(matches.length===1)stopId=matches[0].id;}
  for(const kind of KINDS){
   const word=WORD[kind],budget='(?:本次|本份|这次|当前|本)?预算(?:范围)?',patterns=[
    {mode:'exclude',re:new RegExp(word+'(?:费用|费)?\\s*(?:不计入|不纳入|不计|不包含在|不包括在)\\s*'+budget,'g')},
    {mode:'exclude',re:new RegExp(budget+'\\s*(?:不含|不包含|不包括|排除)\\s*'+word+'(?:费用|费)?','g')},
    {mode:'exclude',re:new RegExp('(?:无需|不需要|不用安排)\\s*'+word+'(?:服务|费用|费)?','g')},
    {mode:'include',re:new RegExp(word+'(?:费用|费)?\\s*(?:计入|纳入|包含在|包括在)\\s*'+budget,'g')},
    {mode:'include',re:new RegExp(budget+'\\s*(?:包括|包含|含)\\s*'+word+'(?:费用|费)?','g')},
    {mode:'include',re:new RegExp(word+'(?:费用|费)?\\s*(?:选定|选择|选|采用)\\s*([^，,。；;\\n]{2,80}?)\\s*(?:计入|纳入)\\s*'+budget,'g'),merchant:true},
   ];
   for(const pattern of patterns)for(const m of raw.matchAll(pattern.re)){
    const before=raw.slice(Math.max(0,m.index-5),m.index);if(/不要|别|不确认|不是|如果|假设|建议|考虑/.test(before))continue;
    // A duration basis is not a financial scope. In particular a budget-basis
    // short answer can share its clause with the outstanding travel-time answer.
    const timingSuffix=/^\s*(?:时间|时长|天数)/.test(raw.slice(m.index+m[0].length));
    const awaitingTime=(state.awaiting?.questionSpecs||[]).some(q=>q.field==='travelTimeIncluded')||Boolean(state.pendingClarifications?.travelTimeIncluded);
    const parallelBasis=awaitingTime&&state.pendingClarifications?.budgetBasis&&/(?:人均|每个人|每人|每位师生|每位)\s*预算\s*(?:不包含|不包括|不含|包含|包括|含)\s*(?:往返交通|城际交通|跨城交通)/.test(raw)&&!/(?:费用|车费|路费|票价|开销)/.test(raw);
    if(['intercity','transfer'].includes(kind)&&(timingSuffix||parallelBasis))continue;
    // Cancellation of a merchant/type is not an exclusion of the whole cost.
    if(pattern.mode==='exclude'&&kind==='dining'&&/团餐/.test(m[0])&&!/预算/.test(m[0]))continue;
    let start=part.index+m.index;const end=start+m[0].length,name=pattern.merchant?m[1].trim():null;if(ordinal&&ordinal.index+ordinal[0].length<=m.index&&!raw.slice(ordinal.index+ordinal[0].length,m.index).trim())start=part.index+ordinal.index;
    const decision={kind,stopId,mode:pattern.mode,...(name?{name}:{}),source:'user_text',status:'confirmed',raw:message.slice(start,end),...(ordinal?{scopeRaw:ordinal[0]}:{})};if(ordinal&&!stopId){const {numberValue}=require('./requirements.cjs');deferredScoping.push({kind,mode:pattern.mode,ordinal:numberValue(ordinal[1]),...(name?{name}:{}),raw:message.slice(start,end),source:'user_text',status:'needs_stop_binding'});}else{scope.decisions=scope.decisions.filter(d=>!(d.kind===kind&&d.stopId===stopId));scope.decisions.push(decision);}consumedSpans.push({start,end,raw:message.slice(start,end)});handled=true;
   }
  }
 }
 return {handled,changed:JSON.stringify(previous)!==JSON.stringify(scope),scope,deferredScoping,consumedSpans:consumedSpans.filter((s,i,a)=>a.findIndex(t=>t.start===s.start&&t.end===s.end)===i).sort((a,b)=>a.start-b.start)};
}
function sourceEntry(text,name,quote){
 if(typeof text!=='string'||!text.includes(quote))return null;const lines=text.split(/\r?\n/);let current=[],matched=false,scopes=[];
 const finish=()=>{if(matched)scopes.push(current.join('\n'));current=[];matched=false;};
 for(const line of lines){const plain=line.replace(/\*\*|__|`/g,''),title=/^\s*(?:#{1,6}\s+|\d+[.．、)）]\s*|\[)(.+)/.exec(plain);if(title){finish();matched=title[1].includes(name);current=[line];}else if(current.length)current.push(line);else if(line.includes(name))scopes.push(line);}
 finish();return scopes.find(s=>s.includes(quote))||text.split(/\r?\n/).find(line=>line.includes(name)&&line.includes(quote))||null;
}
function sourceProof(row,receipts,ctx,state){
 if(!money(row.amount)||!object(row.source)||typeof row.source.receiptId!=='string'||typeof row.source.quote!=='string'||!guards.quotedPrice(row,receipts))return {ok:false,reason:'项目金额、单位或逐字来源不足'};
 const receipt=receipts.find(r=>(r.receiptId||r.receipt_id)===row.source.receiptId),p=receipt?.payload||receipt,rt=p?.resourceTarget;
 if(ctx.stopId&&rt?.stopId&&rt.stopId!==ctx.stopId||rt?.city&&!sameCity(rt.city,ctx.city)||row.city&&!sameCity(row.city,ctx.city)||ctx.stopId&&row.stopId!==ctx.stopId||!ctx.stopId&&row.stopId)return {ok:false,reason:'来源或报价属于其他站点城市'};
 if(receiptCityConflict(row,ctx.city,state,[receipt]))return {ok:false,reason:'实际供应方条目明确属于其他城市'};
 const entry=sourceEntry(typeof p.markdown==='string'&&p.markdown.trim()?p.markdown:p.summary,row.name,row.source.quote);
 if(!entry)return {ok:false,reason:'无法将报价定位到同一实际命名条目'};
 if(/(?:元|块)\s*(?:起|起售|起价|以上)|[¥￥]\s*\d+(?:\.\d+)?\s*起|起价|最低价|均价|平均|人均消费|预算|假设|示例|例如|估算|预估|预计费用|非(?:实际)?报价|待报价|暂无报价/.test(entry))return {ok:false,reason:'起价、均价、示例或未报价不能补齐完整参考预算'};
 if(/会员|首单|优惠券|凭.{0,8}证|持.{0,8}证|仅限|仅(?:学生|教师|儿童)|限(?:学生|教师|儿童|工作日|周末)|学生票|教师票|儿童票|老人票|学生优惠|工作日限定|周末限定/.test(entry))return {ok:false,reason:'优惠资格、分人群计价或日期适用政策尚未确认'};
 return {ok:true,entry,receiptId:row.source.receiptId};
}
function dateCovered(entry,dates){
 if(!dates.length||dates.some(d=>!exact(d)))return false;
 if(/全年(?:统一|通用|适用|标准)|不限日期|每日统一价|长期适用/.test(entry))return true;
 const tokens=[...entry.matchAll(/(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})(?:日|号)?/g)].filter(m=>!/(?:查询|更新|发布|采集|检索)(?:日期|时间|于|[：:\s]){0,5}$/.test(entry.slice(Math.max(0,m.index-14),m.index))).map(m=>({date:m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0'),start:m.index,end:m.index+m[0].length}));
 if(dates.every(d=>tokens.some(t=>t.date===d)))return true;
 if(tokens.length===2&&exact(tokens[0].date)&&exact(tokens[1].date)&&tokens[0].date<=tokens[1].date&&(/至|到|—|~|～/.test(entry.slice(tokens[0].end,tokens[1].start))||/入住/.test(entry)&&/退房/.test(entry)))return dates.every(d=>d>=tokens[0].date&&d<=tokens[1].date);
 return false;
}
function kindOf(row){const c=String(row.category||'');return /城际|往返交通|^交通$|铁路|火车|航空|机票/.test(c)?'intercity':/住宿|酒店/.test(c)?'lodging':/餐饮|餐食|伙食/.test(c)?'dining':/市内|接驳|用车|包车/.test(c)?'transfer':/保险/.test(c)?'insurance':/课程|讲座|材料/.test(c)?'sessions':/活动|门票|场馆/.test(c)?'activities':null;}
function contexts(state){const stops=(state.journeyStops||[]).filter(s=>s.source==='user_constraint');if(stops.length){const calendar=buildJourneyCalendar(state);return stops.map(stop=>{const local=projectJourneyCosts(state,stop.id),entry=state.journeyExecution?.stops?.[stop.id]||{},dates=unique(calendar.stops.find(s=>s.stopId===stop.id)?.expectedDays.map(d=>d.date)||[]);return {...local,requirements:state.requirements,stopId:stop.id,city:stop.city,dates,selectedSpots:entry.selectedSpots||[],dailyPlan:entry.dailyPlan||null};});}const w=journeyWindow(state.requirements||{}),dates=[];if(exact(w.activityStartDate)&&exact(w.activityEndDate))for(let d=w.activityStartDate;d<=w.activityEndDate;d=new Date(Date.parse(d)+86400000).toISOString().slice(0,10))dates.push(d);return [{...state,stopId:null,city:state.requirements?.destination,dates}];}
function assessBudgetCoverage({state={},items=[],receipts=[]}={}){
 const normalized=clone(Array.isArray(items)?items:[]).filter(object),ctxs=contexts(state),decisions=scopeRows(state.budgetScope),required=[],exclusions=[],missing=[],questions=[],approved=new Set(),used=new Set(),r=state.requirements||{};
 const miss=(text,field,stopId=null)=>{if(!missing.includes(text))missing.push(text);if(field&&!questions.some(q=>q.field===field&&q.stopId===stopId))questions.push({field,kind:'quantity',...(stopId?{stopId}:{}),question:text});};
 const decision=(kind,stopId)=>decisions.findLast(d=>d.kind===kind&&d.stopId===stopId)||decisions.findLast(d=>d.kind===kind&&d.stopId===null);
 const exclude=(kind,ctx,name)=>{const d=decision(kind,ctx?.stopId??null);if(d?.mode!=='exclude')return false;exclusions.push({kind,label:LABEL[kind],stopId:ctx?.stopId??null,city:ctx?.city||null,...(name?{name}:{}),raw:d.raw,source:'user_text',scope:'excluded_from_this_reference_budget_not_a_safety_or_booking_confirmation'});return true;};
 const rowsFor=(kind,ctx,name)=>normalized.map((row,index)=>({row,index})).filter(x=>kindOf(x.row)===kind&&(ctx.stopId?x.row.stopId===ctx.stopId:!x.row.stopId)&&(!name||x.row.name===name));
 const need=(kind,ctx,name)=>{const id=[kind,ctx?.stopId||'',name||''].join('|'),entry={id,kind,label:LABEL[kind],stopId:ctx?.stopId??null,city:ctx?.city||null,name:name||null,status:'missing'};required.push(entry);return entry;};
 const retain=(index,unit,counts)=>{const row=normalized[index];row.unit=unit;row.confirmedQuantity={...counts};row.includedInPlan=true;row.referenceOnly=false;approved.add(index);used.add(index);};
 const approve=(entry,index,unit,counts)=>{retain(index,unit,counts);normalized[index].budgetCoverageId=entry.id;entry.status='covered';entry.itemIndexes??=[];entry.itemIndexes.push(index);};
 for(const row of normalized){row.includedInPlan=false;row.referenceOnly=true;row.confirmedQuantity={};}
 for(const pending of (state.budgetScopePending||[]).filter(x=>x?.source==='user_text'&&x.status==='needs_stop_binding'))miss(`用户费用范围“${pending.raw}”尚未绑定到实际第${pending.ordinal}站，未按全程排除。`,'budgetScope.stopBinding');
 if(!int(r.groupSize)||r.groupSize<1)miss('完整参考预算需要明确实际人数；未用模型人数或默认人数补齐。','groupSize');
 for(const ctx of ctxs){
  if(!ctx.city||!ctx.dates.length||ctx.dates.some(d=>!exact(d)))miss(`${ctx.city||'当前站'}实际活动城市或日期范围尚未明确。`,'budgetScope.activityDates',ctx.stopId);
  for(const kind of ['lodging','dining','transfer']){
   if(exclude(kind,ctx))continue;const entry=need(kind,ctx),qkind=kind==='transfer'?'transport':kind,selection=ctx.costSelections?.[qkind],counts=qty.confirmedQuantities(ctx,qkind),d=decision(kind,ctx.stopId);
   if(counts.needed===false&&kind==='lodging'&&/取消住宿|不用住宿|不需要住宿/.test(ctx.costQuantities?.lodging?.needed?.raw||'')){exclusions.push({kind,label:LABEL[kind],stopId:ctx.stopId,city:ctx.city,raw:ctx.costQuantities.lodging.needed.raw,source:'user_text',scope:'user_explicitly_not_required'});required.pop();continue;}
   if(selection?.source!=='user_text'||selection.status!=='confirmed'||selection.names?.length!==1){miss(`${ctx.city||'当前站'}${LABEL[kind]}是否纳入及具体已选方案仍待确认；取消团餐或不包车不代表整类费用为零。`,'budgetScope.'+kind,ctx.stopId);continue;}
   if(ctx.stopId&&selection.stopId!==ctx.stopId){miss(`${ctx.city}${LABEL[kind]}商家未绑定本站。`,'budgetScope.'+kind,ctx.stopId);continue;}
   entry.name=selection.names[0];const matches=rowsFor(kind,ctx,entry.name);let candidates=[],partial=[];
   for(const {row,index}of matches){const proof=sourceProof(row,receipts,ctx,state);if(!proof.ok){miss(`${ctx.city}${entry.name}：${proof.reason}。`);continue;}let unit=row.unit,fields=[],scopeReady=true;
    if(kind==='lodging'){if(/(?:间夜|每间每晚|元\s*[／/]\s*间\s*[／/]?\s*晚)/.test(proof.entry)){unit='room_night';fields=['roomCount','nightCount'];}else if(/每人每晚|元\s*[／/]\s*人\s*[／/]\s*晚/.test(proof.entry)){unit='per_person_night';fields=['nightCount'];}else continue;if(counts.roomType&&!proof.entry.includes(counts.roomType))continue;if(!counts.roomType||!exact(counts.checkInExact)||!exact(counts.checkOutExact)||counts.checkOutExact<counts.checkInExact||Math.round((Date.parse(counts.checkOutExact)-Date.parse(counts.checkInExact))/86400000)!==counts.nightCount){miss(`${ctx.city}${entry.name}房型、入住退房及晚数适用范围未齐。`,'budgetScope.lodging',ctx.stopId);scopeReady=false;}}
    if(kind==='dining'){const table=qty.tablePricing(proof.entry);if(table.unit==='group_total'){unit='group_total';fields=[];if(!/全程|(?:全部|所有|全数)(?:用餐|餐次|餐饮)/.test(proof.entry)&&!(counts.mealCount===1&&/本餐|本场|本次用餐/.test(proof.entry))){scopeReady=false;miss(`${ctx.city}${entry.name}团体总价的适用餐次尚未覆盖本次全部用餐。`);}}else if(['per_table','per_table_meal'].includes(table.unit)){const billed=qty.tableQuantityFor(ctx,{name:entry.name,unit:table.unit,scope:table.scope,quotedMealCount:table.quotedMealCount});if(!billed.ready){miss(`${ctx.city}${entry.name}桌餐数量或范围未确认。`,'budgetScope.dining',ctx.stopId);continue;}unit=table.unit;fields=Object.keys(billed.confirmedQuantity);if(fields.some(f=>!int(billed.confirmedQuantity[f])))continue;Object.assign(counts,billed.confirmedQuantity);}else if(/每人每餐|每位每餐|元\s*[／/]\s*人\s*[／/]\s*(?:餐|顿)/.test(proof.entry)){unit='per_person_meal';fields=['mealCount','personCount'];}else continue;if(counts.personCount!==undefined&&counts.personCount!==r.groupSize){miss(`${ctx.city}${entry.name}用餐人数未覆盖已确认全体，剩余人员费用范围尚未明确。`,'budgetScope.dining',ctx.stopId);continue;}}
    if(kind==='transfer'){if(!/每车每趟|每辆每趟|元\s*[／/]\s*(?:车|辆)\s*[／/]\s*趟/.test(proof.entry))continue;unit='vehicle_trip';fields=['vehicleCount','tripCount'];}
    if(fields.some(f=>!int(counts[f])||counts[f]<1)){miss(`${ctx.city}${entry.name}明确计费数量缺失或无效。`,'budgetScope.'+kind,ctx.stopId);continue;}
    if(ctx.stopId&&fields.some(f=>{const records=ctx.costQuantities?.[qkind]||{},bound=field=>{const rec=records[field];return rec?.source==='user_text'&&rec.status==='confirmed'&&rec.stopId===ctx.stopId&&rec.selectionName===entry.name;};if(f==='tableMealCount'&&!records.tableMealCount)return !(bound('tableCount')&&bound('mealCount')&&counts.tableCount*counts.mealCount===counts.tableMealCount);return !bound(f);})){miss(`${ctx.city}${entry.name}数量不是本站已选商家的用户确认数量。`,'budgetScope.'+kind,ctx.stopId);continue;}
    const priced={index,unit,counts:Object.fromEntries(fields.map(f=>[f,counts[f]]))};partial.push(priced);
    if(!scopeReady)continue;
    let dates=ctx.dates;if(kind==='lodging')dates=[counts.checkInExact,counts.checkOutExact];if(!dateCovered(proof.entry,dates)){miss(`${ctx.city}${entry.name}报价尚未明确适用于本次日期范围。`);continue;}candidates.push(priced);
   }
   if(partial.length===1)retain(partial[0].index,partial[0].unit,partial[0].counts);
   if(candidates.length===1)approve(entry,candidates[0].index,candidates[0].unit,candidates[0].counts);else if(candidates.length>1)miss(`${ctx.city}${entry.name}有多种报价尚未唯一选定。`,'budgetScope.'+kind,ctx.stopId);else miss(`${ctx.city}${LABEL[kind]}尚无费用含义、原价、单位、数量和适用范围均齐的已选报价。`);
  }
  for(const name of ctx.selectedSpots||[]){if(exclude('activities',ctx,name))continue;const entry=need('activities',ctx,name),plan=ctx.dailyPlan,visits=plan?.confirmed?Object.entries(plan.days||{}).filter(([,slots])=>Object.values(slots).some(slot=>slot.status==='confirmed'&&slot.names?.includes(name))):[],count=visits.length;
   if(!count){miss(`${ctx.city}${name}实际确认参观次数尚未明确。`);continue;}const dates=ctx.stopId?buildJourneyCalendar(state).stops.find(s=>s.stopId===ctx.stopId)?.expectedDays.filter(d=>visits.some(([day])=>Number(day)===d.day)).map(d=>d.date)||[]:visits.map(([day])=>exact(ctx.dates[0])?new Date(Date.parse(ctx.dates[0])+(Number(day)-1)*86400000).toISOString().slice(0,10):null);
   const partial=rowsFor('activities',ctx,name).filter(({row})=>{const proof=sourceProof(row,receipts,ctx,state);return proof.ok&&(/每人|单人|元\s*[／/]\s*人|免费|免票/.test(proof.entry));});if(partial.length===1)retain(partial[0].index,'per_person_visit',{visitCount:count});const found=partial.filter(({row})=>dateCovered(sourceProof(row,receipts,ctx,state).entry,dates));if(found.length===1)approve(entry,found[0].index,'per_person_visit',{visitCount:count});else miss(`${ctx.city}${name}门票或活动费用尚无唯一完整适用的来源报价。`);
  }
 }
 // Required fixed lessons are separate from admission. A venue ticket alone
 // never silently covers a workshop/materials charge.
 const grouped=new Map();for(const s of (state.fixedSessions||[]).filter(s=>s.source==='user_constraint'&&s.required!==false)){const matches=ctxs.filter(c=>s.stopId?c.stopId===s.stopId:s.city?sameCity(c.city,s.city):c.selectedSpots?.includes(s.venue));if(matches.length!==1){miss(`固定场次“${s.venue||''}”的费用所属城市尚未明确。`,'budgetScope.sessions');continue;}const ctx=matches[0],name=(s.venue||'')+(s.description||''),key=(ctx.stopId||'')+'|'+name;if(!grouped.has(key))grouped.set(key,{ctx,name,venue:s.venue,description:s.description,sessions:[]});grouped.get(key).sessions.push(s);}
 for(const group of grouped.values()){const {ctx,name,venue,description}=group;if(exclude('sessions',ctx,name))continue;const entry=need('sessions',ctx,name),dates=unique(group.sessions.map(s=>exact(s.date)?s.date:int(s.day)&&s.day>0?ctx.stopId?buildJourneyCalendar(state).stops.find(x=>x.stopId===ctx.stopId)?.expectedDays.find(d=>d.day===s.day)?.date:ctx.dates[s.day-1]:null)),count=group.sessions.length;
  const candidates=normalized.map((row,index)=>({row,index})).filter(({row})=>['sessions','activities'].includes(kindOf(row))&&(ctx.stopId?row.stopId===ctx.stopId:!row.stopId));let covered=false,paid=[];
  for(const {row,index}of candidates){const proof=sourceProof(row,receipts,ctx,state);if(!proof.ok||!venue||!description||!proof.entry.includes(venue)||!proof.entry.includes(description))continue;
   if(approved.has(index)&&new RegExp('(?:含|包含|覆盖)[^\\n，,。；;]{0,12}'+description.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).test(proof.entry)&&count<=(row.confirmedQuantity.visitCount||0)&&dateCovered(proof.entry,dates)){entry.status='covered';entry.itemIndexes=[index];covered=true;break;}
   if(kindOf(row)==='sessions'&&/每人|单人|元\s*[／/]\s*人/.test(proof.entry)&&/每(?:场|次)|课程费|讲座费|材料费/.test(proof.entry)){paid.push({index,dated:dateCovered(proof.entry,dates)});}
  }
  if(!covered&&paid.length===1){retain(paid[0].index,'per_person_visit',{visitCount:count});if(paid[0].dated){approve(entry,paid[0].index,'per_person_visit',{visitCount:count});covered=true;}}
  if(!covered)miss(`固定场次“${name}”的课程/材料费用及是否包含在门票中尚需明确。`,'budgetScope.sessions',ctx.stopId);
 }
 // Insurance is a whole-trip budget scope; exclusion does not cancel safety
 // obligations, coverage checks or an independently needed insurance policy.
 const whole={stopId:null,city:'全程',dates:unique(ctxs.flatMap(c=>c.dates))};if(!exclude('insurance',whole)){
  const entry=need('insurance',whole),d=decision('insurance',null);if(d?.mode!=='include'||!d.name)miss('请明确保险是否计入本次预算；若纳入，请选择具体保险方案，另付或不纳入须明确预算范围。','budgetScope.insurance');
  else{entry.name=d.name;const partial=rowsFor('insurance',whole,d.name).filter(({row})=>{const proof=sourceProof(row,receipts,{...whole,city:r.destination||ctxs[0]?.city},state);return proof.ok&&/每人(?:全程|单次)?(?:保费|费用|价格)?|单人(?:全程|单次)?(?:保费|费用|价格)?|元\s*[／/]\s*人/.test(proof.entry);});if(partial.length===1)retain(partial[0].index,'per_person_trip',{});const found=partial.filter(({row})=>dateCovered(sourceProof(row,receipts,{...whole,city:r.destination||ctxs[0]?.city},state).entry,whole.dates));if(found.length===1)approve(entry,found[0].index,'per_person_trip',{});else miss('全程保险尚无已选且适用日期、原价和计价口径均明确的报价。');}
 }
 const scoped=(state.journeyStops||[]).some(s=>s.source==='user_constraint');if(scoped){for(const leg of state.journeyLegPlan?.legs||[]){if(sameCity(leg.from,leg.to))continue;const ctx={stopId:null,city:leg.from+'→'+leg.to};if(exclude('intercity',ctx,leg.id))continue;const entry=need('intercity',ctx,leg.id),saved=state.journeyExecution?.legs?.[leg.id],selected=saved?.selected,rowEntry=normalized.map((row,index)=>({row,index})).find(x=>x.row.legId===leg.id&&kindOf(x.row)==='intercity');
   const reference=selected||saved?.recommended,proof=reference&&guards.transportEvidence({...reference,from:reference.from||leg.from,to:reference.to||leg.to},receipts,{fromCity:leg.from,toCity:leg.to,departureDateExact:leg.dateExact}),valid=proof&&singleFareBasis(proof,reference.price)&&reference.unit==='per_person_trip'&&rowEntry&&rowEntry.row.amount===reference.price;
   if(valid&&selected&&saved.signature===leg.signature&&reference.signature===leg.signature)retain(rowEntry.index,'per_person_trip',{});
   if(!valid||!selected||saved.signature!==leg.signature||selected.signature!==leg.signature||proof.providerDepartureDateExact!==leg.dateExact||!proof.arrivalDateExact){miss(`第${leg.order}段${leg.from}→${leg.to}尚未有用户选定、实际日期及单人单位均齐的来源参考价。`);continue;}approve(entry,rowEntry.index,'per_person_trip',{});
  }}else if(!sameCity(r.departCity,r.destination)){
  if(!exclude('intercity',whole)){const entry=need('intercity',whole),t=state.recommendedTransport,w=journeyWindow(r),rowEntry=normalized.map((row,index)=>({row,index})).find(x=>kindOf(x.row)==='intercity');let basic=Boolean(t&&rowEntry&&rowEntry.row.amount===t.total&&money(t.outbound?.price)&&money(t.return?.price)&&Math.round((t.outbound.price+t.return.price)*100)===Math.round(t.total*100)),ok=Boolean(t&&state.confirmedTransport?.ref===t.ref);for(const [key,from,to,date]of [['outbound',r.departCity,r.destination,w.outboundDate],['return',r.destination,r.departCity,w.returnDepartureDate]]){const proof=t&&guards.transportEvidence(t[key],receipts,{fromCity:from,toCity:to,departureDateExact:date});if(!proof||!singleFareBasis(proof,t[key].price))basic=false;if(!proof||proof.providerDepartureDateExact!==date||!proof.arrivalDateExact)ok=false;}if(basic)retain(rowEntry.index,'per_person_trip',{});if(ok&&basic)approve(entry,rowEntry.index,'per_person_trip',{});else miss('往返交通尚无用户确认、真实日期及单人单程口径均齐的完整来源组合。');}
 }
 for(const entry of required)if(entry.status!=='covered')miss(`${entry.city||''}${entry.name||entry.label}费用覆盖仍待核实。`);
 for(const [index,row]of normalized.entries())if(!approved.has(index)&&!used.has(index)){row.includedInPlan=false;row.referenceOnly=true;row.confirmedQuantity={};}
 const requiredCovered=required.length>0&&required.every(e=>e.status==='covered'),complete=requiredCovered&&!missing.length;
 const scopeNote=(complete?'用户确认预算范围的参考核算已覆盖；':'仅有部分参考费用，预算范围、报价或适用条件尚不齐；')+'不代表锁价、团体余量、出票、预约或保险保障已确认。'+(exclusions.length?'明确不计入/无需的范围：'+exclusions.map(e=>(e.city?e.city+'：':'')+e.label+'（用户原话：'+e.raw+'）').join('；')+'。':'');
 return {complete,items:normalized,required,exclusions,missing:unique(missing),questions:questions.slice(0,2),scopeNote,verification:'user_confirmed_scope_reference_only'};
}
module.exports={interpretBudgetScopeTurn,assessBudgetCoverage};
