'use strict';

// Query construction is deliberately separate from evidence validation. A
// supported query shape is not proof that a supplier has inventory or an API
// connection to the named railway/airline/hotel.
const READ_ONLY='只读查询，不预订、不购票。';
const {exactDate,transportWindow,validateTravelWindow}=require('./travel-dates.cjs');
const {durationText}=require('./duration-calendar.cjs');
const {fixedReview}=require('./session-plan.cjs');
const {legTarget}=require('./journey-transport.cjs');
const daily=require('./daily-planning.cjs');
const MODES=[
  {kind:'rail',pattern:/铁路|火车|高铁|动车|普速/,label:'铁路（保留具体车站及坐席）'},
  {kind:'air',pattern:/飞机|航空|机票|航班/,label:'航空（保留机场、航班及票价口径）'},
  {kind:'road',pattern:/包车|大巴|自驾|公路|汽车|客运|巴士/,label:'公路（区分包车整车报价、客运单人票价与自驾估算）'},
];
function place(value){return typeof value==='string'&&value.trim().length<=40&&!/[\r\n<>]/.test(value)?value.trim():'';}
const phrase=(value,max=45)=>typeof value==='string'?value.trim().replace(/[\r\n]/g,' ').slice(0,max):'';
function group(r){return Number.isSafeInteger(r.groupSize)&&r.groupSize>0?`${r.groupSize}名师生`:'师生团体（人数未确认）';}
function travelWindow(r){
  return transportWindow(r);
}
function preferences(r){
  const values=Array.isArray(r.preference)?r.preference:[r.preference];
  return values.filter(x=>typeof x==='string'&&x.trim()).map(x=>phrase(x,28)).slice(0,3).join('、');
}
function requestedModes(raw){
  const value=typeof raw==='string'?raw:'';
  // Keep explicit alternatives. Do not silently decide that the first keyword
  // in “高铁或飞机” is already the user's selected transport.
  return MODES.filter(m=>m.pattern.test(value)).map(({kind,label})=>({kind,label}));
}
const CONDITION_FIELDS={
  attractions:[['studentStage','学段'],['accessibilityNeeds','无障碍要求'],['pacePreference','节奏意向']],
  transport:[['studentStage','学段'],['accessibilityNeeds','无障碍要求'],['pacePreference','节奏意向']],
  lodging:[['studentStage','学段'],['accessibilityNeeds','无障碍要求']],
  dining:[['studentStage','学段'],['accessibilityNeeds','无障碍要求'],['dietaryNeeds','餐食要求']],
};
function relevantConditions(r,kind){
  const fields=CONDITION_FIELDS[kind]||CONDITION_FIELDS.transport,rows=[];
  for(const[field,label]of fields){
    const raw=Array.isArray(r[field])?r[field]:[r[field]],values=[...new Set(raw.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim().replace(/[\r\n\u0000-\u001f]/g,' ')))];
    if(values.length)rows.push({field,label,text:`需核实${label}：${values.join('、')}；`});
  }
  return rows;
}
function assemble(kind,city,required,optional=[],context={}){
  let query=READ_ONLY+required.join('');
  if(query.length>200)return null;
  const omitted=[],included=[];
  for(const row of relevantConditions(context.requirements||{},kind)){
    if(query.length+row.text.length<=200){query+=row.text;included.push(row.label);}
    else omitted.push(row.label);
  }
  for(const part of optional)if(part&&query.length+part.length<=200)query+=part;
  if(omitted.length)context.notes?.push(`本次查询长度不足，${omitted.join('、')}未完整传给供应方，已保留在行程单，需另行核实，不能承诺已满足。`);
  if(included.length)context.notes?.push(`${included.join('、')}仅为用户筛选条件；供应方是否适用、具备相应设施或能提供服务仍须核实。`);
  return {kind,city,query};
}
function journeyResourcePlan(role,state,j,context={}){
  const queries=[],notes=[],r=state.requirements||{};
  if(!j||typeof j.tripId!=='string'||!j.tripId||context.tripId&&context.tripId!==j.tripId||!Number.isSafeInteger(j.conditionRevision)||j.conditionRevision!==state.conditionRevision||context.conditionRevision!==undefined&&context.conditionRevision!==j.conditionRevision||typeof j.signature!=='string'||!j.signature)return {queries,notes:['多城资源任务缺少当前行程、条件版本或目标签名，未回退到单城查询。']};
  if(role==='04'&&['transport_leg','transport'].includes(j.kind)){
    const target=legTarget(j),leg=j.leg;
    if(!target||leg.problems?.some(x=>x!=='hard_conditions_too_long'))return {queries,notes:['本段起终城、用户明确出发日期或任务签名无效，未根据停留天数猜日期，未拼成单城往返。']};
    const from=place(leg.from),to=place(leg.to),mode=leg.mode==null?'铁路、航空与公路比较':typeof leg.mode==='string'?leg.mode.trim().replace(/[\r\n\u0000-\u001f]/g,' '):'';
    if(!from||!to||!mode)return {queries,notes:['本段城市或方式原话过长/无效，未截断条件后查询。']};
    const base=READ_ONLY+`查询${leg.dateExact}${from}至${to}的${mode}。`,tail='仅报原文班次、时刻、报价单位和原始链接；团体余量待核实。';
    const chunks=[];
    for(const [key,value]of Object.entries(leg.hardConditions||{})){
      if(value===undefined||value===null||value==='')continue;
      if(!['string','number','boolean'].includes(typeof value)&&!(Array.isArray(value)&&value.every(x=>typeof x==='string')))return {queries,notes:['本段存在无法完整引用的硬条件，未忽略条件后查询。']};
      const label={groupSize:'师生人数',studentCount:'学生数',teacherCount:'教师数',studentStage:'学段',budget:'全程预算原话',budgetLimit:'全程预算上限',budgetBasis:'预算口径',returnBy:'全程返校要求',arrivalAt:'全程原抵达要求',departureAt:'全程原离开要求',leg_arrivalAt:'本段抵达要求',leg_departureAt:'本段离开要求',leg_excludedModes:'本段排除方式'}[key]||key;
      chunks.push(`${label}：${Array.isArray(value)?value.join('；'):value}；`.replace(/[\r\n\u0000-\u001f]/g,' '));
    }
    const groups=[[]];
    if(base.length+tail.length>200)return {queries,notes:['本段完整城市、日期和方式超过200字，未删减或截断。']};
    for(const chunk of chunks){if(base.length+chunk.length+tail.length>200)return {queries,notes:['本段一项完整硬条件超过查询上限，未漏掉该条件后查询。']};const current=groups.at(-1);if(base.length+current.join('').length+chunk.length+tail.length>200)groups.push([chunk]);else current.push(chunk);}
    if(groups.length>2)return {queries,notes:['本段完整硬条件仍需超过两条查询，未发出不完整条件查询；请先明确更精简的原要求。']};
    for(const group of groups)queries.push({kind:requestedModes(mode).length===1?requestedModes(mode)[0].kind:'transport_comparison',city:to,query:base+group.join('')+tail,resourceTarget:{...target}});
    notes.push('一任务仅查询本段，不追加返程或其他城市交通；每腿分开等待用户选择，候选不是出票或真实团体余票。','供应方未明确实际到达日期时必须保持未知；不能只凭钟点推断同日/次日或认定跨腿转场可行。');
    if(groups.length===2)notes.push('本段全部硬条件分两条查询完整传入，结果仍须一起核对；每条均保留同一实际日期、起终城、方式及目标绑定。');
    return {queries,notes};
  }
  const expected=role==='03'?'city_venues':role==='06'?'city_budget':null,city=place(j.target?.city),stop=(state.journeyStops||[]).find(x=>x.id===j.stopId&&x.source==='user_constraint'&&place(x.city)===city);
  if(!expected||j.kind!==expected||!city||!stop)return {queries,notes:['多城场馆/预算任务没有对应的当前站点城市，未使用全局目的地或其他城场馆。']};
  const resourceTarget={kind:j.kind,stopId:j.stopId,signature:j.signature,tripId:j.tripId,conditionRevision:j.conditionRevision,city};
  const names=(Array.isArray(j.target.selectedSpots)?j.target.selectedSpots:[]).filter(x=>typeof x==='string'&&x.length<=40&&!/[\r\n<>]/.test(x)).slice(0,3).join('、');
  const from=exactDate(j.target.startDateExact),to=exactDate(j.target.endDateExact),dates=from&&to?`本站用户明确活动日期${from}至${to}；`:from?`本站用户明确首日${from}，末日未确认；`:'本站实际年月日未确认，仅资源发现，不证明指定日期可订；';
  const build=(kind,required,optional=[])=>{const q=assemble(kind,city,required,optional,{requirements:r,notes});if(q)queries.push({...q,resourceTarget:{...resourceTarget}});else notes.push('本站完整城市或条件超过200字，未截断后检索。');};
  if(role==='03'){
    const exclude=Array.isArray(j.target.excludeNames)?j.target.excludeNames.filter(x=>typeof x==='string'&&x.trim()):[];
    build('attractions',[`查询${city}的${names||phrase(r.studyDirection,25)||'文化研学'}相关场馆。`,dates,...(exclude.length?[`排除完整旧候选：${exclude.join('、')}；`]:[])],[`${group(r)}；`,'返回地址、开放预约、价格单位、团体接待条件和原链接；不声称已预约。']);
  }else{
    build('lodging',[`查询${city}可接待${group(r)}的住宿候选。`,dates],[names?`本站活动点${names}；`:'','入住退房、房型间夜未确认；原报价与链接，不推全团总额。']);
    build('dining',[`查询${city}${group(r)}研学用餐候选。`,dates],[names?`本站活动点${names}；`:'','返回商家、套餐、价格单位与原链接；餐次桌数未确认，不推全团价。']);
  }
  notes.push('资料仅归属本stopId、城市、签名和条件版本；全局selectedSpots或首站资源不作为本站来源。');
  return {queries,notes};
}
function resourcePlan(role,state,input={}){
  const journeyTask=input.journeyTask||state.journeyTask;
  if(journeyTask)return journeyResourcePlan(role,state,journeyTask,input.resourceContext||{});
  const r=state.requirements||{},city=place(r.destination),origin=place(r.departCity),queries=[],notes=[];
  const push=q=>{if(q)queries.push(q);else notes.push('部分查询字段过长，未截断城市或场馆名后擅自查询。');};
  if(!state.confirmedDestination||!city)return {queries,notes:['目的地尚未确认，未查询具体资源。']};
  const names=(state.selectedSpots||[]).filter(x=>typeof x==='string'&&x.length<=40&&!/[\r\n<>]/.test(x)).slice(0,3).join('、');
  const window=travelWindow(r),people=group(r),extra=preferences(r);
  const diningExtra=preferences({...r,preference:(Array.isArray(r.preference)?r.preference:[r.preference]).filter(x=>typeof x==='string'&&/餐|饭|饮食|清真|素食|口味|过敏|食物|不辣|少辣|忌口/.test(x))});
  const build=(kind,required,optional=[],noteTarget=notes)=>assemble(kind,city,required,optional,{requirements:r,notes:noteTarget});
  if(role==='03'){
    const refresh=state.candidateRefresh?.kind==='spots'&&state.candidateRefresh.status==='pending';
    const demand=state.dailyPlan?.quantityFirst?daily.scenicDemand(state):null;
    if(demand&&!demand.confirmed)return {queries,notes:['先确认各时段景点数量和全程总数量，再检索景点。']};
    if(demand?.total===0)return {queries,notes:['本次景点数量明确为0，未查询景点候选。']};
    const supplement=demand?.missing>0&&(demand.catalogCount>0||state.dailyPlan.searchProgress?.taskIds?.length>0);
    const requested=demand?Math.min(12,Math.max(demand.missing, demand.poolTarget-demand.catalogCount,1)):12;
    const batch=demand?(state.dailyPlan.searchProgress?.taskIds?.length||0)+1:1;
    const round=demand?(state.dailyPlan.searchProgress?.round||1):1;
    const focuses=['主题场馆和研学基地','非遗工坊与手作实践基地','专题博物馆和公开接待的科普实践基地','企业展馆与工艺体验基地','社区文化与专题研学场馆','本市区县公开接待的研学基地'];
    const focus=focuses[(batch+round-2)%focuses.length];
    const shortest=demand?.coverage?.shortages?.length?Math.min(...demand.coverage.shortages.map(s=>s.minutes).filter(n=>n>0)):null;
    const direction=typeof r.studyDirection==='string'?r.studyDirection.trim().replace(/[\r\n]/g,' '):'';
    const subject=refresh?(direction||'文化研学'):(names||phrase(r.studyDirection,25)||'文化研学');
    const excluded=refresh&&Array.isArray(state.candidateRefresh.excludeNames)?[...new Set(state.candidateRefresh.excludeNames.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim()))]:[];
    const unsafe=excluded.some(x=>x.length>100||/[\r\n<>\u0000-\u001f]/.test(x));
    if(unsafe)notes.push('本批排除名单包含过长或无效场馆名，未忽略该条件后发出查询；请明确需要排除的完整场馆名。');
    else{
      const quantity=demand?`全程计划${demand.total}个不同景点；已有${demand.catalogCount}处，第${round}轮第${batch}批补${requested}处。`:'';
      const required=[`${supplement?'补查':'查询'}${city}的${subject}相关场馆，${demand?quantity:'尽量提供8至12个不同候选。'}`,...(window?[`出行窗口${window.from}至${window.to}；`]:[]),...(refresh?[`换一批候选；${excluded.length?'必须排除：'+excluded.join('、')+'；':'不复用上一批推荐；'}`]:[])];
      const q=build('attractions',required,[...(supplement?[`查${focus}；仅限本市，不用异地或重复别名凑数；`,Number.isFinite(shortest)?`优先停留不超过${shortest}分钟的候选；`:'']:[]),`${people}；`, '返回地址、开放/预约、票价口径、团体接待条件及原始跳转链接。',extra?`用户要求：${extra}。`:'']);
      if(q){queries.push(q);if(!refresh){const extraQuery=build('attractions',[`补充查询${city}的${subject}${supplement?focus:'研学实践场馆和特色体验基地'}，${demand?`全程需${demand.total}处，第${round}轮第${batch}批另给${requested}处。`:'尽量另给6至8处，避免只返回热门前三项。'}`,...(window?[`出行窗口${window.from}至${window.to}；`]:[])],[Number.isFinite(shortest)?`剩余时段短至${shortest}分钟，优先能容纳的项目；`:'',`${people}；`,'仅本市，保留原名、地址和原链接；不编开放时间及报价。']);if(extraQuery)queries.push(extraQuery);}}else notes.push('当前城市、方向和完整排除名单超过查询长度限制，未截断名称或漏掉排除项后检索；请缩小本批检索范围。');
    }
    if(refresh)notes.push('这次是另查候选，不是重查旧已选场馆。排除名单只是检索条件，返回后仍须去重和核实；不擅自取消用户已选项目。');
    notes.push('场馆开放、地址和优惠均只转述供应方返回；个人无需预约不等于师生团体已获接待。');
  }else if(role==='05'){
    const request=input.routeRequest,days=Object.entries(state.dailyPlan?.days||{}).filter(([day])=>!request||Number(day)>=request.fromDay&&Number(day)<=request.toDay).map(([day,slots])=>({day:Number(day),events:['AM','PM','EVENING'].flatMap(period=>(slots[period]?.names||[]).map(name=>({name,kind:'activity'})))}));
    const pairs=require('./itinerary-quality.cjs').transfers(state,days),seen=new Set();
    for(const pair of pairs){const a=place(pair.from),b=place(pair.to),key=a+'→'+b;if(!a||!b||seen.has(key))continue;seen.add(key);if(queries.length>=2)break;
      push(build('local_transfer',[`核对${city}研学转场：${a}到${b}。`],[`${people}；`,'返回双方准确地址、路线方式、耗时依据与原始链接；无地图路线资料请明确缺失，不编分钟数。']));
    }
    notes.push('本批最多查两组相邻场馆，其余转场仍须逐项核实；查询或导航链接不等于已取得真实车程。保留用户景点与时段，跨区重组仅作为待确认建议。');
  }else if(role==='04'){
    const invalidHard=[];
    const hard=(key,label)=>{
      const value=r[key];if(value===undefined||value===null||value==='')return '';
      if(typeof value!=='string'){invalidHard.push(label);return '';}
      const raw=value.trim().replace(/[\r\n\u0000-\u001f]/g,' ');return raw?`${label}：${raw}。`:'';
    };
    const arrival=hard('arrivalAt','抵达硬条件'),departure=hard('departureAt','离开硬条件'),deadline=hard('returnBy','返校原要求');
    const durationHard=r.travelTimeIncluded===true&&!Number.isInteger(r.tripDays)?`时段硬条件：${durationText(state)}且包含往返交通，不扩为全天。`:'';
    const fixedHard=fixedReview(state,[]).sessions.filter(s=>s.required&&s.resolvedDate&&s.start&&s.end).map(s=>`用户必选场次意向：${s.resolvedDate} ${s.start}至${s.endDate?s.endDate+' ':''}${s.end} ${s.venue}，须留出转场。`);
    const allHard=[arrival,departure,deadline,durationHard,...fixedHard].filter(Boolean);
    if(invalidHard.length)notes.push(`${invalidHard.join('、')}不是可完整引用的原话文本，未忽略或猜测这些硬约束后查询具体班次。`);
    else if(!origin)notes.push('尚未明确出发城市，未查询具体班次或车费。');
    else if(!window){
      const conflict=validateTravelWindow(r).conflicts;
      if(conflict.length)notes.push(...conflict.map(x=>x.question),'日期存在冲突，未查询具体班次。');
      else notes.push('尚无明确出发年月日或实际返程日期，未查询具体班次。交通不计入研学天数时，不能把研学末日当返程日期。'+(Object.keys(state.deferredFields||{}).length?'用户已明确暂缓补齐日期，先保留未知，不重复追问或编造日期。':'请确认实际出发和返程日期；相对日期不自行换算。'));
    }
    else if(origin===city){
      const q=build('local_transport',[`查询${window.from}至${window.to}${city}本地${names||'研学场馆'}间的公交、合法包车和校门接驳条件。`,...allHard],[`${people}；`,'返回可核对路线及原链接；缺学校地址、时刻或报价时明确缺项，不编班次和车费。']);
      if(q)queries.push(q);else notes.push('本地交通的城市、日期及完整抵达/离开/返校硬条件超过200字，未发出删减硬约束的查询。待明确简短条件后再核实；原要求：'+allHard.join(''));
    }else{
      const chosen=requestedModes(r.transportMode),modes=chosen.length?chosen:input.transportStage==='before_scenic_counts'?[{kind:'rail',label:'铁路参考'},{kind:'air',label:'航空参考'}]:[{kind:'rail',label:'铁路参考'}];
      const label=modes.map(m=>m.label).join('与');
      const kind=modes.length===1?modes[0].kind:'transport_comparison',optional=[...(input.transportStage==='before_scenic_counts'?['必须写明去返程各自出发与到达的完整年月日和时刻，跨夜不省略日期；']:[]),`${people}；`,'仅返回原文有据的时刻、票价单位、适用日期及原始链接；缺项写未知，不保证团体余量。'];
      const early=input.transportStage==='before_scenic_counts',latest=early?require('./itinerary.cjs').calendar(r).at(-1)?.date:null;
      const request=early?`查询${window.from}${origin}至${city}去程及${r.returnDateExact?r.returnDateExact+'从'+city+'出发、':''}须在${latest}23:59前回到${origin}的往返${label}，返程出发日按实际班次。`:`查询${window.from}${origin}至${city}及${window.to}返程的${label}。`;
      const requiredTiming=early?'逐程注明出发和抵达完整年月日及时刻，跨夜不省日期；':'';
      const combinedNotes=[],combined=build(kind,[request,requiredTiming,...allHard],optional,combinedNotes);
      if(combined){queries.push(combined);notes.push(...combinedNotes);}
      else{
        // Split by journey leg, never by each mode multiplied by each leg.
        // A full outgoing + returning plan is still one controller decision.
        const splitNotes=[],outbound=build(kind,[`查询去程${window.from}${origin}至${city}的${label}。`,requiredTiming,arrival,durationHard,...fixedHard],optional,splitNotes),inbound=build(kind,[early?`查询${r.returnDateExact?r.returnDateExact+'从'+city+'出发、':''}须在${latest}23:59前从${city}回到${origin}的返程${label}，出发日按实际班次。`:`查询返程${window.to}${city}至${origin}的${label}。`,requiredTiming,departure,deadline,durationHard,...fixedHard],optional,splitNotes);
        if(outbound&&inbound){queries.push(outbound,inbound);notes.push(...splitNotes,'完整交通硬条件超过单条200字，已按去程/返程拆成两条查询：去程保留实际出发日与抵达要求，返程保留实际返程日、离开时刻和返校要求。不能把两条查询误作已确认方案，也不能保证查到符合条件的班次。');}
        else notes.push(`${[!outbound?'去程日期与抵达要求':'',!inbound?'实际返程日期、离开时刻与返校要求':''].filter(Boolean).join('；')}无法在200字内完整传入；未发出任何删减或截断硬约束的交通查询。请明确简短条件后再查，不能保证可行。原硬条件：${allHard.join('')}`);
      }
      if(allHard.length)notes.push('抵达、离开及返校原话属于交通硬条件；供应方未返回明确匹配来源时仍待核实，不能放宽时刻或承诺一定赶得上。');
      if(!chosen.length)notes.push('用户尚未选择交通方式，本次先查铁路参考；查询不等于确认采用。');
      if(chosen.some(x=>x.kind==='road'))notes.push('公路查询使用聚合自然语言接口；返回可能仅为导航/估算，不能声称已取得可预订包车或固定客运班次。');
      if(chosen.some(x=>x.kind==='air'))notes.push('航空查询使用聚合自然语言接口；没有直达或机场/日期不匹配时须保留缺项，不能擅自改换城市。');
    }
  }else if(role==='07'){
    const names=[...new Set(require('./feasibility-evidence.cjs').venueChecks(state).filter(x=>x.status==='pending').map(x=>x.name))];
    for(const q of require('./feasibility-service.cjs').queries(state,names))queries.push(q);
    notes.push('逐馆核对来源中的开放、闭馆和团体规则；常规规则只作参考，未来日期调整、名额与实际预约尚未确认。');
  }else if(role==='06'){
    const dates=window?`出行窗口${window.from}至${window.to}；`:'实际出行年月日未确认；';
    const vicinity=names?`参考活动点${names}；`:'';
    const mayNeedLodging=r.tripDays==null||r.tripDays>1||Boolean(window&&window.from!==window.to);
    if(mayNeedLodging){
      push(build('lodging',[`查询${city}可接待${people}的住宿。`,dates],[vicinity,'实际入住退房、房型和房间数未确认；返回商家、报价单位及日期条件、原始跳转链接，不计算整团总价。']));
      notes.push('研学天数不等于已确认住宿晚数；入住退房、房型与分房没有确认时，只能展示待核实的住宿候选和价格条件。');
    }else notes.push('当前半天或单日活动没有明确跨日出行窗口，未自动安排住宿；如确有住宿意向，需另行确认入住退房。');
    push(build('dining',[`查询${city}${people}研学用餐的餐馆或团体套餐。`,dates],[vicinity,diningExtra?`用户餐饮相关要求：${diningExtra}。`:'','返回商家/套餐名称、单人/桌/份的报价单位与适用条件、原始链接；不擅自确定餐次数和桌数。']));
    if(!window)notes.push('没有实际出行日期，本次餐饮住宿查询用于资源发现，不能作为指定日期可订价或余量证明。');
    notes.push('餐饮、住宿的参考价必须与对应商家及报价原文核对；不能把其他商家的免费或起价套用到本项目。');
  }
  return {queries,notes:[...new Set(notes)]};
}

// One task has at most two independent lookups, so a slow supplier cannot
// serialize several 45-second calls and overrun the platform's 90-second API.
async function executeQueries(queries,search,{timeoutMs=50000}={}){
  if(!Array.isArray(queries)||queries.length>2)throw new RangeError('A task may execute at most two independent resource queries.');
  const rows=queries,controller=new AbortController();
  let timeoutResolve;const deadline=new Promise(resolve=>{timeoutResolve=resolve;});
  const timer=setTimeout(()=>{controller.abort();timeoutResolve({timeout:true});},Math.max(1,Math.min(timeoutMs,50000)));
  try{
    return await Promise.all(rows.map(async q=>{
      try{const work=Promise.resolve().then(()=>search(q,{signal:controller.signal,timeoutMs:Math.min(timeoutMs,45000)}));const result=await Promise.race([work,deadline]);return result?.timeout===true&&controller.signal.aborted?{query:q,errorCode:'RESOURCE_LOOKUP_TIMEOUT'}:{query:q,result};}
      catch(error){return {query:q,errorCode:error?.name==='AbortError'||error?.name==='TimeoutError'?'RESOURCE_LOOKUP_TIMEOUT':error?.code||'RESOURCE_LOOKUP_FAILED'};}
    }));
  }finally{clearTimeout(timer);}
}
function pendingQueries(queries,evidence){
  const key=x=>JSON.stringify([x.query,x.resourceTarget||null]);
  const attempted=new Set((evidence||[]).map(x=>x?.payload||x).filter(x=>typeof x?.query==='string').map(key));
  // A failure receipt is an attempted query as well. Format retries reuse it;
  // a new task/explicit retry can query again without losing audit history.
  return queries.filter(q=>!attempted.has(key(q)));
}
module.exports={resourcePlan,exactDate,travelWindow,requestedModes,executeQueries,pendingQueries};
