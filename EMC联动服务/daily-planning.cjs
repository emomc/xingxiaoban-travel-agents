'use strict';
const {createHash}=require('node:crypto');
const {spotKey}=require('./spot-identity.cjs');
const {numberValue}=require('./requirements.cjs');
const {startRefresh}=require('./candidate-selection.cjs');
const {dayCount,periodsFor,durationText}=require('./duration-calendar.cjs');
const travelActivity=require('./transport-activity.cjs');
const clone=v=>JSON.parse(JSON.stringify(v));
const PERIODS=['AM','PM','EVENING'];
const PERIOD_LABEL={AM:'上午',PM:'下午',EVENING:'晚间'};
const MEAL_LABEL={breakfast:'早餐',lunch:'午餐',dinner:'晚餐',sleep:'睡眠',nap:'午休'};
const DEFAULT_ROUTINE={breakfast:'07:00-08:00',lunch:'12:00-13:00',dinner:'18:00-19:00',sleep:'22:00-07:00'};
const NUMBER='[0-9零〇一二两三四五六七八九十百]+';
const moreCandidates=raw=>/(?:景点|场馆|地点|候选)/.test(raw)&&/(?:多点|多些|多几个|更多|补加|补充|扩充|增加候选|再推荐)/.test(raw)&&!/(?:选|去)[0-9一二三四五六七八九十]+个/.test(raw);
const periodKey=raw=>/上午|早上/.test(raw)?'AM':/下午/.test(raw)?'PM':'EVENING';
const min=t=>{const m=/^(\d{1,2}):(\d{2})$/.exec(String(t||''));return m&&Number(m[1])<=24&&Number(m[2])<60&&(Number(m[1])<24||Number(m[2])===0)?Number(m[1])*60+Number(m[2]):null;};
const clock=n=>`${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;
function interval(text,key){
  const m=/^(\d{1,2}:\d{2})\s*[-—~～至到]\s*(\d{1,2}:\d{2})$/.exec(String(text||'').trim());
  if(!m)return null;const start=min(m[1]),end=min(m[2]);
  if(start===null||end===null||start===end||start>=1440||end<start&&key!=='sleep')return null;
  return {start,end,text:clock(start)+'-'+clock(end)};
}
function protectedWindows(value){
  const out=[];
  for(const [key,raw]of Object.entries(value||{})){
    if(!MEAL_LABEL[key])continue;const t=interval(raw,key);if(!t)continue;
    if(t.end<t.start){out.push({kind:key,start:t.start,end:1440},{kind:key,start:0,end:t.end});}
    else out.push({kind:key,start:t.start,end:t.end});
  }
  return out.sort((a,b)=>a.start-b.start);
}
function validateRoutine(value){
  const normalized={},errors=[];
  for(const key of ['breakfast','lunch','dinner','sleep','nap']){
    if(key==='nap'&&!value?.[key])continue;
    const t=interval(value?.[key],key);if(!t)errors.push(`${MEAL_LABEL[key]}请填写合法起止时间，例如12:00-13:00。`);else normalized[key]=t.text;
  }
  const windows=protectedWindows(normalized);
  for(let i=0;i<windows.length;i++)for(let j=i+1;j<windows.length;j++)if(windows[i].kind!==windows[j].kind&&Math.max(windows[i].start,windows[j].start)<Math.min(windows[i].end,windows[j].end))errors.push(`${MEAL_LABEL[windows[i].kind]}与${MEAL_LABEL[windows[j].kind]}时间重叠。`);
  const b=interval(normalized.breakfast,'breakfast'),l=interval(normalized.lunch,'lunch'),d=interval(normalized.dinner,'dinner');
  if(b&&l&&d&&!(b.end<=l.start&&l.end<=d.start))errors.push('早餐、午餐和晚餐的顺序需要调整。');
  return {ok:!errors.length,value:normalized,errors:[...new Set(errors)]};
}
function ensure(state){
  if(!state.dailyPlan)state.dailyPlan={version:1,city:state.requirements.destination||null,tripDays:state.requirements.tripDays,catalog:[],routine:null,targets:{defaults:{AM:null,PM:null,EVENING:null},overrides:{}},days:{},current:null,confirmed:false,allowShortfall:false,requiredSpots:[...(state.selectedSpots||[])]};
  const p=state.dailyPlan;
  p.catalog||=[];p.days||={};p.targets||={defaults:{AM:null,PM:null,EVENING:null},overrides:{}};p.targets.defaults||={AM:null,PM:null,EVENING:null};p.targets.overrides||={};p.requiredSpots||=[...(state.selectedSpots||[])];
  // Older versions accepted a request for more recommendations as a venue.
  // Retain the rejected text for review while reopening only the affected slot.
  for(const [day,slots]of Object.entries(p.days))for(const [period,slot]of Object.entries(slots)){
    const invalid=(slot.manualNames||[]).filter(name=>moreCandidates(name)&&/(?:帮我|推荐|补加|候选)/.test(name));
    if(!invalid.length)continue;
    p.rejectedControlSelections||=[];
    p.rejectedControlSelections.push({day:Number(day),period,names:invalid,reason:'补充候选请求不是景点名称'});
    slot.names=(slot.names||[]).filter(n=>!invalid.includes(n));slot.manualNames=(slot.manualNames||[]).filter(n=>!invalid.includes(n));slot.status='needs_choice';p.confirmed=false;p.version++;
  }
  p.shownNames||=(p.optionIds||[]).map(id=>p.catalog.find(x=>x.id===id)?.name).filter(Boolean);
  if((p.city||null)!==(state.requirements.destination||null)){p.city=state.requirements.destination||null;p.catalog=[];p.days={};p.shownNames=[];p.visibleCatalogIds=null;p.optionIds=[];p.requiredSpots=[...(state.selectedSpots||[])];p.confirmed=false;p.current=null;}
  if(p.tripDays!==undefined&&p.tripDays!==state.requirements.tripDays){p.confirmed=false;p.current=null;p.allowShortfall=false;p.version++;}
  p.tripDays=state.requirements.tripDays;p.calendarDayCount=dayCount(state.requirements);
  const signature=JSON.stringify({value:p.tripDays,specValue:state.durationSpec?.value??null,days:state.durationSpec?.days||null});
  if(p.durationSignature&&p.durationSignature!==signature){p.confirmed=false;p.current=null;p.allowShortfall=false;p.version++;}
  p.durationSignature=signature;
  for(const d of Object.keys(p.days))if(Number(d)>p.calendarDayCount)delete p.days[d];
  for(const d of Object.keys(p.targets.overrides))if(Number(d)>p.calendarDayCount)delete p.targets.overrides[d];
  for(const d of Object.keys(p.routine?.dayOverrides||{}))if(Number(d)>p.calendarDayCount)delete p.routine.dayOverrides[d];
  p.durationConflicts=[];
  for(const [day,slots]of Object.entries(p.days))for(const[period,slot]of Object.entries(slots)){
    if(!PERIODS.includes(period))continue;
    if(!periodsFor(state,Number(day)).includes(period)&&slot.names?.length){
      if(!slot.durationConflict)slot.previousDurationStatus=slot.status;
      slot.durationConflict=true;slot.status='duration_conflict';p.confirmed=false;
      p.durationConflicts.push({day:Number(day),period,names:[...slot.names]});
    }else if(slot.durationConflict){delete slot.durationConflict;delete slot.previousDurationStatus;slot.status=slot.names?.length?'needs_choice':'confirmed';p.confirmed=false;}
  }
  return p;
}
function durationQuestion(state){
  const count=dayCount(state.requirements);
  if(!count)return {field:'durationSpec',question:'请先明确合法的研学时长，半天按0.5天保留，不会自动扩为全天。'};
  if(!Array.from({length:count},(_,i)=>i+1).some(day=>periodsFor(state,day).length===0))return null;
  if(Number.isInteger(state.requirements.tripDays))return {field:'durationSpec',question:`当前${durationText(state)}与时段记录未能对应，请重新明确研学时长及可用时段；原选景点先保留待调整。`};
  return count===1?{field:'partialPortion',question:`已记录${durationText(state)}。这个半天安排在上午还是下午？时段未明确前，先不分配景点数量。`}:{field:'durationDays',question:`已记录${durationText(state)}。其中半天放在第几天、上午还是下午？未明确的日期先不默认排满。`};
}
function durationPrompt(state,prefix=''){
  const issue=durationQuestion(state);if(!issue)return null;
  const p=ensure(state);p.confirmed=false;
  const retained=p.durationConflicts.map(x=>`第${x.day}天${PERIOD_LABEL[x.period]}原选${x.names.join('、')}`).join('；');
  return respond(state,'duration',[prefix,issue.question,retained?`${retained}仍保留，时段待明确后需调整或重新确认。`:''].filter(Boolean).join('\n'),{questionSpecs:[issue]});
}
function mergeCatalog(state,rows){
  const p=ensure(state);let added=0;
  for(const row of Array.isArray(rows)?rows:[]){
    if(!row||typeof row.name!=='string'||!row.name.trim()||row.name.length>100||/[<>]/.test(row.name))continue;
    const name=row.name.trim(),id=createHash('sha256').update((p.city||'')+'\0'+name.replace(/\s/g,'')).digest('hex').slice(0,12);
    let source='unverified_candidate';
    if(typeof row.source==='string')source=row.source;
    else if(row.source&&typeof row.source==='object')try{const encoded=JSON.stringify(row.source);if(encoded!==undefined)source=JSON.parse(encoded);}catch{/* Invalid provenance remains explicitly unverified. */}
    const item={id,name,location:typeof row.location==='string'?row.location:'位置待核实',studyActivity:typeof row.studyActivity==='string'?row.studyActivity:'活动内容待核实',suggestedMinutes:typeof row.suggestedMinutes==='number'&&row.suggestedMinutes>0?row.suggestedMinutes:null,verification:typeof row.verification==='string'?row.verification:'开放、费用及团体接待待核实',source,sourceType:typeof row.sourceType==='string'?row.sourceType:'unverified_candidate',verificationLevel:typeof row.verificationLevel==='string'?row.verificationLevel:'unverified'};
    for(const key of ['sourceReceiptId','sourceExcerpt','sourceLinks','locationReceiptId','durationSource'])if(row[key]!==undefined){try{item[key]=clone(row[key]);}catch{}}
    const index=p.catalog.findIndex(x=>spotKey(x.name,p.city)===spotKey(name,p.city));if(index<0){p.catalog.push(item);added++;}else p.catalog[index]={...item,id:p.catalog[index].id,name:p.catalog[index].name};
  }
  return added;
}
function routineFor(state,day){const p=ensure(state),r=p.routine;return r?{...r.value,...r.dayOverrides?.[day]}:null;}
function activityWindows(state,day){
  if(travelActivity.isTravelDay(state,day))return {};
  const r=routineFor(state,day);if(!r)return {};
  const b=interval(r.breakfast,'breakfast'),l=interval(r.lunch,'lunch'),d=interval(r.dinner,'dinner'),s=interval(r.sleep,'sleep');
  if(!b||!l||!d||!s)return {};
  const out={AM:{start:b.end,end:l.start},PM:{start:l.end,end:d.start},EVENING:{start:d.end,end:s.start===0?1440:s.start}};
  const nap=interval(r.nap,'nap');
  for(const w of Object.values(out))w.minutes=Math.max(0,w.end-w.start-(nap?Math.max(0,Math.min(w.end,nap.end)-Math.max(w.start,nap.start)):0));
  const travel=ensure(state).actualTravelTiming?travelActivity.availability(state):null,limits=travel?.status==='resolved'?travel.byDay[day]:null;
  if(travel?.required&&travel.status!=='resolved')return {};
  if(limits)for(const w of Object.values(out)){w.start=Math.max(w.start,limits.from);w.end=Math.min(w.end,limits.to);w.minutes=Math.max(0,w.end-w.start-(nap?Math.max(0,Math.min(w.end,nap.end)-Math.max(w.start,nap.start)):0));}
  for(const period of PERIODS)if(!periodsFor(state,day).includes(period)||limits&&out[period].minutes<=0)delete out[period];
  return out;
}
function targetsFor(state,day){const p=ensure(state),out={...p.targets.defaults,...p.targets.overrides[day]},windows=p.actualTravelTiming||travelActivity.isTravelDay(state,day)?activityWindows(state,day):null;for(const period of PERIODS)if(!periodsFor(state,day).includes(period)||windows&&!windows[period])out[period]=0;return out;}
function missingTarget(state){
  for(let d=1;d<=dayCount(state.requirements);d++){const t=targetsFor(state,d);for(const period of periodsFor(state,d))if(t[period]===null||t[period]===undefined)return {day:d,period};}
  return null;
}
function scenicDemand(state,proposal=null){
  const p=ensure(state),travel=p.actualTravelTiming?travelActivity.availability(state):null;let total=0,missing=Boolean(durationQuestion(state))||Boolean(travel?.required&&travel.status!=='resolved');
  for(let day=1;day<=dayCount(state.requirements);day++)for(const period of periodsFor(state,day)){
    const blocked=travelActivity.isTravelDay(state,day)||p.actualTravelTiming&&!activityWindows(state,day)[period];
    const value=blocked?0:proposal?({...p.targets.defaults,...proposal,...p.targets.overrides[day],...p.targetProposalOverrides?.[day]})[period]:targetsFor(state,day)[period];
    if(!Number.isInteger(value)||value<0)missing=true;else total+=value;
  }
  const catalogCount=new Set(p.catalog.map(x=>spotKey(x.name,p.city))).size;
  const signature=JSON.stringify([p.city,state.requirements.tripDays,p.targets,p.actualTravelTiming?travelActivity.availability(state).signature:null]);
  const coverage=!missing&&!proposal&&p.quantityFirst?candidateCoverage(state):null;
  return {confirmed:!missing,total:missing?null:total,catalogCount,missing:missing?null:coverage?coverage.pendingMissing:Math.max(0,total-catalogCount),catalogMissing:missing?null:Math.max(0,total-catalogCount),coverage,poolTarget:missing?null:total===0?0:Math.min(60,Math.max(12,Math.ceil(total*1.25))),signature};
}
function searchState(state,demand,{restart=false}={}){
  const p=ensure(state);
  if(restart||p.searchProgress?.signature!==demand.signature)p.searchProgress={signature:demand.signature,round:restart?(p.searchProgress?.round||1)+1:1,taskIds:[],bestMissing:demand.missing,noProgress:0};
  const progress=p.searchProgress;progress.taskIds||=[];progress.noProgress||=0;
  progress.maxPasses=8;
  return progress;
}
function canSupplement(progress){return progress.noProgress<2&&progress.taskIds.length<progress.maxPasses;}
function supplement(state,prefix){state.awaiting=null;return {handled:true,resumeRole:'03',reply:prefix};}
function quantitySummary(state,proposal=null){const demand=scenicDemand(state,proposal);return demand.confirmed?`本次共${durationText(state)}，计划参观${demand.total}个不同景点，同一景点全程不重复。`:'';}
// Called by the controller before it creates any role03 task or supplier lookup.
function preflight(state){
  state.planningPolicy={transportDays:'whole_day',...state.planningPolicy};
  const p=ensure(state);p.quantityFirst=true;p.actualTravelTiming=true;
  const travel=travelActivity.availability(state);
  if(travel.required&&travel.status!=='resolved')return {handled:true,resumeRole:'04',reply:travel.reason};
  if(travel.status==='resolved'&&p.transportSignature!==travel.signature){
    if(p.transportSignature){state.conditionRevision=(state.conditionRevision||0)+1;state.routeProgress=null;for(const[id,a]of Object.entries(state.artifacts||{}))if(Number(id)>=5)a.stale=true;}
    let removedProposals=0,moved=0;
    for(const[day,slots]of Object.entries(p.days))for(const[period,slot]of Object.entries(slots)){
      if(slot.status==='proposed'){removedProposals+=(slot.names||[]).length;delete slots[period];continue;}
      const minutes=activityWindows(state,Number(day))[period]?.minutes||0;
      if(!minutes&&(slot.names||[]).length){p.requiredSpots=[...new Set([...p.requiredSpots,...slot.names])];p.unallocatedTransportSelections||=[];p.unallocatedTransportSelections.push({day:Number(day),period,names:[...slot.names],reason:'actual_transport_occupies_period'});moved+=slot.names.length;delete slots[period];}
    }
    p.transportSignature=travel.signature;p.current=null;p.confirmed=false;
    if(removedProposals||moved)p.transportReallocationNote=`已按实际交通重新计算时段。${removedProposals?`原未确认组合中的${removedProposals}处景点需重新组合。`:''}${moved?`${moved}处已选景点因原时段在途，保留为必选并待重新分配；也可明确取消必选。`:''}`;
  }
  if(travel.status==='resolved'&&travel.wholeDay&&!travel.activityDates.length)return travelDaysPrompt(state);
  if(!p.routine?.confirmed||missingTarget(state)||durationQuestion(state))return gate(state);
  return null;
}
function timingPrompt(state,prefix=''){
  const timing=travelActivity.availability(state);
  return respond(state,'travel_timing',[prefix,timing.reason||'实际往返抵离时间仍有缺项。','请先比选往返交通，或填写已知的完整抵离时间，例如“2026年12月12日10:00抵达长沙，2026年12月18日15:00离开长沙”。没有这些时间，先不确认可游玩时段和景点总数。'].filter(Boolean).join('\n'),{questionSpecs:[{field:'arrivalAt',kind:'open',question:'什么时候抵达目的地？请填写完整年月日和时刻。'},{field:'departureAt',kind:'open',question:'什么时候离开目的地返程？请填写完整年月日和时刻。'}]});
}
function travelDaysPrompt(state){
  const travel=travelActivity.availability(state);
  return respond(state,'travel_days',[timingSummary(state),`当前${durationText(state)}按整日预留往返交通后，没有可安排景点的研学日。`,'请增加总天数或调整交通日期。原有景点意向保留为待调整，不会自动删除或挤到交通日。','如果确实希望在抵达或返程当天游览，可明确选择“按实际交通时段安排”，再核对可用时间。'].join('\n'),{questionSpecs:[{field:'tripDays',kind:'open',question:'需要把含往返的全程调整为几天？'}]});
}
function timingSummary(state){const p=ensure(state),v=p.actualTravelTiming?travelActivity.availability(state):null;if(state.journeyScope&&travelActivity.wholeDay(state)){const days=Array.from({length:dayCount(state.requirements)},(_,i)=>i+1).filter(day=>travelActivity.isTravelDay(state,day));return days.length?`本站第${days.join('、')}天为交通日，全天不安排景点；用餐、休息和必要交通保留。`:'';}return v?.status==='resolved'?`抵达目的地：${v.arrivalText}；离开目的地：${v.departureText}。${v.note}${p.transportReallocationNote||''}`:'';}
function afterTargets(state,prefix){
  const p=ensure(state),demand=scenicDemand(state);
  if(p.quantityFirst&&demand.total>0){
    const progress=searchState(state,demand);
    if(demand.missing>0&&canSupplement(progress)){
      state.awaiting=null;
      return {handled:true,resumeRole:'03',reply:[prefix,quantitySummary(state),'接下来按总数量检索景点，再选择和分配时段。'].filter(Boolean).join('\n')};
    }
  }
  return slotPrompt(state,[prefix,quantitySummary(state)].filter(Boolean).join('\n'));
}
function respond(state,kind,reply,extra={}){state.awaiting={kind:'daily_'+kind,questionSpecs:[],...extra};return {handled:true,reply,awaiting:state.awaiting};}
function routinePrompt(state){
  const p=ensure(state),r=p.routine;
  const lines=['先确认吃饭和休息时间','以下是团队作息建议，按当地时间显示；不代表当地固定作息或场馆开放承诺。'];
  for(const key of ['breakfast','lunch','dinner','nap','sleep'])if(r.value[key])lines.push(`${MEAL_LABEL[key]}：${r.value[key]}`);
  for(const [day,changes]of Object.entries(r.dayOverrides||{}))for(const[key,value]of Object.entries(changes))lines.push(`第${day}天${MEAL_LABEL[key]}：${value}`);
  lines.push('回复“使用这份作息”，或直接修改，例如“午餐11:30-12:30；第2天午休13:00-14:00”。');
  return respond(state,'routine',lines.join('\n'));
}
function targetsPrompt(state,prefix=''){
  if(ensure(state).actualTravelTiming&&travelActivity.required(state)&&travelActivity.availability(state).status!=='resolved')return timingPrompt(state,prefix);
  const unknown=durationPrompt(state,prefix);if(unknown)return unknown;
  const missing=missingTarget(state);
  if(!Number.isInteger(state.requirements.tripDays)){
    const descriptions=Array.from({length:dayCount(state.requirements)},(_,i)=>`第${i+1}天${periodsFor(state,i+1).map(x=>PERIOD_LABEL[x]).join('、')}`);
    return respond(state,'targets',[prefix,`本次${durationText(state)}，可安排：${descriptions.join('；')}。`,missing?`第${missing.day}天${PERIOD_LABEL[missing.period]}想去几个景点？0表示明确留白。`:'', '可按允许时段填写数量，也可以回复“推荐轻松节奏”，看过建议后再确认。','首末日活动时间仍须等往返交通核实，数量先作为意向。'].filter(Boolean).join('\n'));
  }
  return respond(state,'targets',[prefix,timingSummary(state),missing?`还需明确第${missing.day}天${PERIOD_LABEL[missing.period]}的景点数量。`:'', '每个研学日的上午、下午、晚间分别想去几个景点？0表示明确留白；交通占用的时段按0处理。','可以一起说：“每天上午1、下午1、晚上0”。也可以说“推荐轻松节奏”，看过建议后再确认。','首末日及跨夜在途时段按实际抵离窗口扣除，接驳和场馆开放仍须核实。'].filter(Boolean).join('\n'));
}
function targetProposalPrompt(state,prefix=''){
  const p=ensure(state),v=p.targetProposal;
  if(!Number.isInteger(state.requirements.tripDays)){
    const rows=Array.from({length:dayCount(state.requirements)},(_,i)=>`第${i+1}天${periodsFor(state,i+1).map(period=>`${PERIOD_LABEL[period]}${v[period]}个`).join('、')}`);
    return respond(state,'targets_confirm',[prefix,`本次${durationText(state)}，建议${rows.join('；')}。`,quantitySummary(state,v),'确认总数量后再检索和推荐景点。只分配已明确的时段；首末日仍待交通核实。回复“确认数量”，或直接填写其他数量。'].filter(Boolean).join('\n'));
  }
  const adjustments=Object.entries(p.targetProposalOverrides||{}).map(([day,values])=>`第${day}天${Object.entries(values).map(([period,count])=>`${PERIOD_LABEL[period]}${count}个`).join('、')}`);
  return respond(state,'targets_confirm',[prefix,`建议在可用时段上午${v.AM}个、下午${v.PM}个、晚间${v.EVENING}个，先保护三餐和睡眠。`,timingSummary(state),adjustments.length?'按交通剩余时间调整：'+adjustments.join('；'):'',quantitySummary(state,v),'确认总数量后再检索和推荐景点。交通占满的天或时段不推荐景点；接驳、开放与预约仍需核实。回复“确认数量”，或直接填写其他数量。'].filter(Boolean).join('\n'));
}
function applyTargets(state,message){
  const p=ensure(state),changes=[];
  for(const clause of message.replace(new RegExp(`([，,])?\\s*(?=第\\s*${NUMBER}\\s*天)`,'g'),';').split(/[；;。\n]/)){
    const dayMatch=new RegExp(`第\\s*(${NUMBER})\\s*天`).exec(clause),day=dayMatch?numberValue(dayMatch[1]):null;
    if(dayMatch&&(!Number.isInteger(day)||day<1||day>dayCount(state.requirements)))return {ok:false,error:'请指定本次行程内的第几天。'};
    for(const m of clause.matchAll(new RegExp(`(上午|早上|下午|晚上|晚间|夜间)\\s*(?:目标|数量)?\\s*(?:想去|安排|改成|改为|只留|想|去|选|要|留|改)?\\s*(${NUMBER})\\s*(?:个|处|家)?`,'g'))){
      const tail=clause.slice(m.index+m[0].length);if(new RegExp(`^\\s*(?:到|至|或|或者|—|~|～|-)\\s*${NUMBER}`).test(tail))return {ok:false,error:'景点数量有范围或备选值，请确认本时段采用一个整数。'};
      if(/^\s*[.点]\s*[0-9一二三四五六七八九]/.test(tail))return {ok:false,error:'每个时段的景点数量必须是整数，不能自动取整。'};
      const count=numberValue(m[2]);if(!Number.isInteger(count)||count<0||count>50)return {ok:false,error:'每个时段请填写0至50之间的明确整数；过密的目标还需调整。'};
      changes.push({day,period:periodKey(m[1]),count});
    }
  }
  if(!changes.length)return {ok:false,error:null};
  for(const c of changes)if(c.count>0){
    const days=c.day?[c.day]:Array.from({length:dayCount(state.requirements)},(_,i)=>i+1),blocked=days.find(day=>!periodsFor(state,day).includes(c.period));
    if(blocked)return {ok:false,error:`当前${durationText(state)}不包含第${blocked}天${PERIOD_LABEL[c.period]}，不能在该时段安排${c.count}个景点。请改选允许时段，或明确修改研学时长；原数量意向已保留。`};
    if(c.day&&p.actualTravelTiming&&!activityWindows(state,c.day)[c.period])return {ok:false,error:`第${c.day}天${PERIOD_LABEL[c.period]}已被实际交通及规划缓冲占用，可安排景点为0。请调整交通或改选可用时段；没有修改原数量。`};
  }
  for(const c of changes)if(changes.some(x=>x!==c&&x.day===c.day&&x.period===c.period&&x.count!==c.count)&&!/改为|改成|更正|不是.+而是/.test(message))return {ok:false,error:'同一时段出现不同数量，请明确采用哪个；其他时段没有修改。'};
  for(const c of changes){
    const target=c.day?(p.targets.overrides[c.day]||={}):p.targets.defaults;target[c.period]=c.count;
    for(const [day,slots]of Object.entries(p.days))if((!c.day||Number(day)===c.day)&&slots[c.period]){
      const wanted=targetsFor(state,Number(day))[c.period];if(slots[c.period].names.length!==wanted)slots[c.period].status='needs_choice';
    }
  }
  p.confirmed=false;p.allowShortfall=false;delete p.pendingSelection;delete p.refreshReturnState;p.version++;return {ok:true,changes};
}
function usedNames(state){return new Set(Object.entries(ensure(state).days).flatMap(([day,slots])=>Object.entries(slots).filter(([period])=>periodsFor(state,Number(day)).includes(period)).flatMap(([,slot])=>slot.names||[])));}
function nextSlot(state){
  const p=ensure(state);
  for(let day=1;day<=dayCount(state.requirements);day++)for(const period of periodsFor(state,day)){const count=targetsFor(state,day)[period],slot=p.days[day]?.[period];if((count>0||slot?.names?.length)&&slot?.status!=='confirmed')return {day,period,count};}
  return null;
}
function planCounts(state){
  const p=ensure(state),short=[],over=[];
  for(let day=1;day<=dayCount(state.requirements);day++)for(const period of PERIODS){const count=targetsFor(state,day)[period],actual=p.days[day]?.[period]?.names?.length||0;if(actual<count)short.push({day,period});if(actual>count)over.push({day,period});}
  return {short,over};
}
function dayReview(state,prefix=''){
  const unknown=durationPrompt(state,prefix);if(unknown)return unknown;
  const p=ensure(state),lines=[prefix,`每日景点意向清单（共${durationText(state)}）`,timingSummary(state),quantitySummary(state)];const {short,over}=planCounts(state),runs=[];
  if(p.quantityFirst&&short.length)return shortagePrompt(state,prefix);
  for(let day=1;day<=dayCount(state.requirements);day++){
    const t=targetsFor(state,day),details=[],signature=[];
    for(const period of PERIODS){const slot=p.days[day]?.[period],names=slot?.names||[],allowed=periodsFor(state,day).includes(period);if(!allowed&&!names.length)continue;details.push(!allowed?`${PERIOD_LABEL[period]}原选${names.join('、')}（超出当前时长，未确认，需调整或撤销）`:`${PERIOD_LABEL[period]}${names.length?names.join('、'):t[period]===0?'留白':'待补充'}（目标${t[period]}个）`);signature.push({period,names,target:t[period],allowed});}
    const key=JSON.stringify(signature),last=runs.at(-1);if(last&&last.key===key)last.to=day;else runs.push({from:day,to:day,key,text:details.join('；')});
  }
  for(const run of runs){
    if(run.to-run.from+1>=3)lines.push(`第${run.from}—${run.to}天：${run.text}`);
    else for(let day=run.from;day<=run.to;day++)lines.push(`第${day}天：${run.text}`);
  }
  p.shownNames=[...new Set([...p.shownNames,...Object.values(p.days).flatMap(slots=>Object.values(slots).flatMap(slot=>slot.names||[]))])];
  lines.push('可按具体第几天和时段修改，例如“第2天下午重新选择”。');
  if(short.length)lines.push(`共有${short.length}个时段的候选不足目标数量；不能为凑数重复场馆或压缩吃饭休息。`);
  if(over.length)lines.push(`第${over[0].day}天${PERIOD_LABEL[over[0].period]}的已选数超过新目标，请减选或明确调整数量，0目标须清空。`);
  if(p.durationConflicts.length)lines.push('超出当前时长的原选景点仍保留在清单中，请移到允许时段，或明确清空对应时段；不会把它们当作已确认活动。');
  lines.push(over.length?'请先处理超过数量的时段，再确认整套方案。':short.length?'可追加手填或调整某天；接受暂时留白时回复“允许留白，确认每日景点”。':'回复“确认每日景点”，或指出想调整的第几天和时段。');
  return respond(state,'review',lines.filter(Boolean).join('\n'),{shortfallCount:short.length});
}
function availableOptions(state,slot=ensure(state).current){
  const p=ensure(state);
  const used=new Set(Object.entries(p.days).flatMap(([day,slots])=>Object.entries(slots).filter(([period])=>(Number(day)!==slot?.day||period!==slot?.period)&&periodsFor(state,Number(day)).includes(period)).flatMap(([,s])=>s.names||[])).map(name=>spotKey(name,p.city)));
  const source=Array.isArray(p.visibleCatalogIds)?p.visibleCatalogIds.map(id=>p.catalog.find(x=>x.id===id)).filter(Boolean):p.catalog;
  const unique=new Set();
  return source.filter(x=>{const key=spotKey(x.name,p.city);if(used.has(key)||unique.has(key))return false;unique.add(key);return true;}).slice(0,12);
}
function isCatalogSelection(state,message){
  if(state.awaiting?.kind!=='daily_choices')return false;
  const p=ensure(state),raw=String(message||'').trim().replace(/[。！!]+$/,'');
  const keys=new Set(p.catalog.map(x=>spotKey(x.name,p.city)));
  if(keys.has(spotKey(raw,p.city)))return true;
  const chunks=raw.split(/[、,，;；]/).map(x=>x.trim()).filter(Boolean);
  return chunks.length>0&&chunks.every(n=>keys.has(spotKey(n,p.city)));
}
function slotPrompt(state,prefix='',requested=null){
  const unknown=durationPrompt(state,prefix);if(unknown)return unknown;
  const p=ensure(state),slot=requested||nextSlot(state);if(!slot)return dayReview(state,prefix);
  if(!periodsFor(state,slot.day).includes(slot.period))return dayReview(state,[prefix,`第${slot.day}天${PERIOD_LABEL[slot.period]}不在当前${durationText(state)}的允许时段内，请调整或撤销原选。`].filter(Boolean).join('\n'));
  p.current=slot;const options=availableOptions(state,slot);
  p.optionIds=options.map(x=>x.id);
  p.shownNames=[...new Set([...p.shownNames,...options.map(x=>x.name)])];
  const lines=[prefix,`第${slot.day}天${PERIOD_LABEL[slot.period]}，目标${slot.count}个景点`];
  for(const [i,x]of options.entries())lines.push(`${i+1}．${x.name}\n${x.location}\n可做：${x.studyActivity}${x.suggestedMinutes?'\n建议停留约'+x.suggestedMinutes+'分钟':''}\n${String(x.verification).replace(/已核实|已确认/g,'供应方显示')}`);
  if(!options.length)lines.push('现有候选已使用或资料不足，可以手动填写其他场馆，也可以保留待安排。');
  lines.push('请勾选景点后点“提交”。自动安排后续时段，请勾选列表顶部“后面都帮我选”再提交；要输入场馆名称，请先勾选“自己填写”并提交。已安排的景点不会重复推荐。换批、自动推荐等操作请单独选择。');
  return respond(state,'choices',lines.filter(Boolean).join('\n'),slot);
}
function assign(state,day,period,names,status,reason=''){
  const p=ensure(state);p.days[day]||={};p.days[day][period]={names:[...new Set(names)],status,source:status==='proposed'?'agent_proposal':'user_input',reason,manualNames:names.filter(name=>!p.catalog.some(x=>x.name===name)),verification:'场馆位置、开放、预约及接待仍待核实'};p.confirmed=false;p.allowShortfall=false;delete p.refreshReturnState;p.version++;
}
function suggest(state,day,period){
  const p=ensure(state),used=new Set(Object.entries(p.days).flatMap(([d,slots])=>Object.entries(slots).filter(([key])=>(Number(d)!==day||key!==period)&&periodsFor(state,Number(d)).includes(key)).flatMap(([,slot])=>slot.names||[]))),count=targetsFor(state,day)[period],window=activityWindows(state,day)[period];let remaining=window?.minutes||0;
  const picks=[];for(const x of p.catalog){if([...used].some(n=>spotKey(n,p.city)===spotKey(x.name,p.city))||picks.length>=count)continue;if(x.suggestedMinutes&&x.suggestedMinutes>remaining)continue;picks.push(x.name);if(x.suggestedMinutes)remaining-=x.suggestedMinutes;}
  assign(state,day,period,picks,'proposed',picks.length<count?'候选或建议活动时间不足，保留待安排':'依据方向和现有资料拟选，转场与接待待核实');
}
function proposeAll(state){
  const p=ensure(state),pending=[];
  for(const slots of Object.values(p.days))for(const key of Object.keys(slots))if(slots[key].status==='proposed')delete slots[key];
  for(let day=1;day<=dayCount(state.requirements);day++)for(const period of periodsFor(state,day))if(targetsFor(state,day)[period]>0&&!['confirmed','needs_choice'].includes(p.days[day]?.[period]?.status))pending.push({day,period,count:targetsFor(state,day)[period],minutes:activityWindows(state,day)[period]?.minutes||0});
  if(pending.length<=500&&p.catalog.length<=500&&pending.every(x=>x.count===1)){
    const used=new Set([...usedNames(state)].map(n=>spotKey(n,p.city))),seen=new Set(),mandatory=new Set((p.requiredSpots||[]).map(n=>spotKey(n,p.city)));
    const candidates=p.catalog.filter(x=>{const key=spotKey(x.name,p.city);if(used.has(key)||seen.has(key))return false;seen.add(key);return true;}).sort((a,b)=>Number(mandatory.has(spotKey(b.name,p.city)))-Number(mandatory.has(spotKey(a.name,p.city))));
    const allowed=pending.map(slot=>candidates.map((c,i)=>(!c.suggestedMinutes||c.suggestedMinutes<=slot.minutes)&&slot.minutes>0?i:-1).filter(i=>i>=0)),owner=new Map(),picked=new Map();
    const match=(slot,visited)=>{
      for(const i of allowed[slot])if(!owner.has(i)){owner.set(i,slot);picked.set(slot,i);return true;}
      for(const i of allowed[slot]){if(visited.has(i))continue;visited.add(i);const previous=owner.get(i);if(match(previous,visited)){owner.set(i,slot);picked.set(slot,i);return true;}}
      return false;
    };
    pending.map((_,i)=>i).sort((a,b)=>allowed[a].length-allowed[b].length||pending[a].minutes-pending[b].minutes||a-b).forEach(slot=>match(slot,new Set()));
    pending.forEach((slot,i)=>assign(state,slot.day,slot.period,picked.has(i)?[candidates[picked.get(i)].name]:[],'proposed','按可用时长与全程去重匹配，转场和接待仍待核实'));
  }else for(const slot of pending.sort((a,b)=>a.minutes/a.count-b.minutes/b.count||a.day-b.day))suggest(state,slot.day,slot.period);
  return state;
}
function candidateCoverage(state){
  const view=clone(state);proposeAll(view);const p=view.dailyPlan;
  let target=0,assigned=0,pendingMissing=0;const shortages=[];
  for(let day=1;day<=dayCount(view.requirements);day++)for(const period of periodsFor(view,day)){
    const count=targetsFor(view,day)[period]||0,slot=p.days[day]?.[period],actual=slot?.names?.length||0,missing=Math.max(0,count-actual);target+=count;assigned+=Math.min(count,actual);
    if(missing){shortages.push({day,period,missing,minutes:activityWindows(view,day)[period]?.minutes||0});if(!['confirmed','needs_choice'].includes(slot?.status))pendingMissing+=missing;}
  }
  return {target,assigned,missing:Math.max(0,target-assigned),pendingMissing,shortages};
}
function shortagePrompt(state,prefix=''){
  const p=ensure(state),counts=planCounts(state);let target=0,assigned=0;const missing=[];
  for(let day=1;day<=dayCount(state.requirements);day++)for(const period of periodsFor(state,day)){const count=targetsFor(state,day)[period]||0,actual=p.days[day]?.[period]?.names?.length||0;target+=count;assigned+=Math.min(actual,count);if(actual<count)missing.push(`第${day}天${PERIOD_LABEL[period]}缺${count-actual}处`);}
  p.current=counts.short[0]?{...counts.short[0],count:targetsFor(state,counts.short[0].day)[counts.short[0].period]}:null;
  p.autoFillRequested=false;
  const progress=p.searchProgress,reason=progress?.noProgress>=2?'最近两批未增加可安排的候选，已停止自动重复检索。':progress&&progress.taskIds.length>=progress.maxPasses?'本轮补查已达上限，可以继续补查或调整条件。':'';
  return respond(state,'review',[prefix,'景点意向仍待补齐，尚非完整组合。',`目标${target}处，已可安排${assigned}处，尚缺${Math.max(0,target-assigned)}处。`,missing.join('；'),reason,'已找到的景点和原有选择均保留。可继续补查、自己填写或调整数量；手填时可写“第几天上午/下午选某某场馆”。只有明确允许留白才按不足方案确认，不用重复场馆凑数。'].filter(Boolean).join('\n'),{shortfallCount:counts.short.length,missingVisits:Math.max(0,target-assigned),filledVisits:assigned,complete:false});
}
function selectedNames(state){return [...usedNames(state)];}
function applyRoutineEdit(state,message){
  const p=ensure(state),r=clone(p.routine),changes=[];
  for(const clause of message.replace(new RegExp(`([，,])?\\s*(?=第\\s*${NUMBER}\\s*天)`,'g'),';').split(/[；;。\n]/)){
    const d=new RegExp(`第\\s*(${NUMBER})\\s*天`).exec(clause),day=d?numberValue(d[1]):null;
    if(d&&(!Number.isInteger(day)||day<1||day>dayCount(state.requirements)))return {ok:false,error:'作息修改的日期超出本次行程。'};
    for(const m of clause.matchAll(/(早餐|早饭|午餐|午饭|晚餐|晚饭|午休|睡眠|睡觉|休息)\s*(?:时间|时段)?\s*(?:改成|改为|改到|改|为|是|：|:)?\s*(\d{1,2}:\d{2})\s*[-—~～至到]\s*(\d{1,2}:\d{2})/g)){
      const key=/早餐|早饭/.test(m[1])?'breakfast':/午餐|午饭/.test(m[1])?'lunch':/晚餐|晚饭/.test(m[1])?'dinner':m[1]==='午休'?'nap':'sleep';
      const value=m[2]+'-'+m[3];if(day){r.dayOverrides[day]||={};r.dayOverrides[day][key]=value;}else r.value[key]=value;
      changes.push({day,key});
    }
  }
  if(!changes.length)return {ok:false,error:null};
  for(const day of [null,...Object.keys(r.dayOverrides)]){
    const checked=validateRoutine({...r.value,...(day?r.dayOverrides[day]:{})});if(!checked.ok)return {ok:false,error:checked.errors.join('\n')};if(!day)r.value=checked.value;
  }
  r.confirmed=false;p.routine=r;p.confirmed=false;delete p.refreshReturnState;p.version++;return {ok:true,changes};
}
function gate(state,data={},context={}){
  const p=ensure(state),before=p.quantityFirst?scenicDemand(state):null;mergeCatalog(state,data.candidates);
  const unknown=durationPrompt(state);if(unknown)return unknown;
  const refresh=state.candidateRefresh?.kind==='spots'&&state.candidateRefresh.status==='pending'&&state.candidateRefresh.city===(state.requirements.destination||null)?state.candidateRefresh:null;
  let refreshText='';
  if(refresh){
    const excluded=new Set(refresh.excludeNames||[]),incoming=new Set((Array.isArray(data.candidates)?data.candidates:[]).filter(x=>typeof x?.name==='string'&&x.sourceType!=='user_input'&&x.source!=='user_input').map(x=>x.name.trim()));
    const options=p.catalog.filter(x=>incoming.has(x.name)&&!excluded.has(x.name)&&x.sourceType!=='user_input'&&x.source!=='user_input');p.visibleCatalogIds=options.map(x=>x.id);
    refresh.status=options.length?'complete':'empty';refresh.resultCount=options.length;refresh.newNames=options.map(x=>x.name);
    refreshText=options.length?`本轮提供${options.length}处尚未展示的候选；已选时段、必选场馆、数量和作息都保留。`:'这次没有找到尚未展示的新候选，已选内容全部保留。可以手填其他场馆，或调整研学方向；不会自动重复查询同一批。';
  }
  if(!p.routine){const proposed=validateRoutine(data.routine),checked=proposed.ok?proposed:validateRoutine(DEFAULT_ROUTINE);p.routine={value:checked.value,dayOverrides:{},confirmed:false,source:proposed.ok?'model_suggestion':'team_default',isLocalFact:false};}
  const travel=p.actualTravelTiming?travelActivity.availability(state):null;
  if(travel?.status==='resolved'&&travel.wholeDay&&!travel.activityDates.length||state.journeyScope&&Array.from({length:dayCount(state.requirements)},(_,i)=>i+1).every(day=>travelActivity.isTravelDay(state,day)))return travelDaysPrompt(state);
  if(!p.routine.confirmed){const out=routinePrompt(state);if(refreshText)out.reply=refreshText+'\n\n'+out.reply;return out;}
  if(p.actualTravelTiming&&travelActivity.required(state)&&travelActivity.availability(state).status!=='resolved')return timingPrompt(state);
  if(missingTarget(state)){if(p.targetProposal&&p.refreshReturnState?.awaiting?.kind==='daily_targets_confirm')return targetProposalPrompt(state,refreshText);return targetsPrompt(state,refreshText);}
  if(p.quantityFirst&&context.taskId&&!refresh){
    const demand=scenicDemand(state);
    const progress=searchState(state,demand);
    if(!progress.taskIds.includes(context.taskId)){
      const previous=Number.isFinite(progress.bestMissing)?progress.bestMissing:before?.missing??demand.missing;
      const improved=demand.missing<previous;progress.taskIds.push(context.taskId);progress.noProgress=improved?0:progress.noProgress+1;progress.bestMissing=Math.min(previous,demand.missing);progress.lastCatalogCount=demand.catalogCount;
    }
    if(demand.missing>0&&canSupplement(progress))return supplement(state,`${quantitySummary(state)}目前候选${demand.catalogCount}处，按时段仍缺${demand.missing}处，继续第${progress.taskIds.length+1}批补查，再推荐组合。`);
    if(p.autoFillRequested){proposeAll(state);p.autoFillRequested=false;return planCounts(state).short.length?shortagePrompt(state):dayReview(state,'候选与可用时段已补齐，以下是建议组合，尚未替你确认。');}
    if(demand.missing>0)refreshText=`${quantitySummary(state)}目前找到${demand.catalogCount}处候选，按可用时段仍差${demand.missing}处。${progress.noProgress>=2?'最近两批未增加可安排候选，已停止自动重复查询。':'本轮补查已达上限。'}可继续补查、手填或调整数量；这还不是完整组合。`;
    else refreshText=`${quantitySummary(state)}已整理${demand.catalogCount}处候选，接下来选择各时段的景点。`;
  }
  if(refresh){const period=periodsFor(state,1)[0],current=p.current&&p.current.day<=dayCount(state.requirements)&&periodsFor(state,p.current.day).includes(p.current.period)?p.current:nextSlot(state)||{day:1,period,count:targetsFor(state,1)[period]};return slotPrompt(state,refreshText+'\n新候选只供比较，原选择未更换；可说明第几天和时段，或回复“保留原选择”。',current);}
  if(!p.confirmed)return slotPrompt(state,refreshText);
  return null;
}
function handle(state,message){
  const p=ensure(state),kind=state.awaiting?.kind||'';
  if(!kind.startsWith('daily_'))return {handled:false};
  const unknown=durationPrompt(state);if(unknown)return unknown;
  if(kind==='daily_duration')return gate(state)||dayReview(state);
  const raw=message.trim();
  if(raw==='按实际交通时段安排'){
    state.planningPolicy={...state.planningPolicy,transportDays:'actual_window',transportDaysSource:'explicit_user_choice'};p.transportSignature=null;p.confirmed=false;p.current=null;
    state.conditionRevision=(state.conditionRevision||0)+1;state.routeProgress=null;for(const[id,a]of Object.entries(state.artifacts||{}))if(Number(id)>=5)a.stale=true;
    if(state.journeyScope){p.actualTravelTiming=false;return gate(state)||targetsPrompt(state);}
    const next=preflight(state);return next||gate(state)||targetsPrompt(state);
  }
  if(raw==='调整总天数')return respond(state,'travel_days','请直接填写实际全程天数，例如“改为5天，包含往返交通”。现有景点意向保留。',{questionSpecs:[{field:'tripDays',kind:'open',question:'含往返全程改为几天？'}]});
  if(kind==='daily_travel_days'&&!['重新比选往返交通','自己填写抵离时间'].includes(raw))return {handled:false};
  if(raw==='重新比选往返交通')return {handled:true,resumeRole:'04',reply:'先比选实际往返交通，再计算可用研学时段。'};
  if(raw==='自己填写抵离时间'||kind==='daily_travel_timing'&&raw==='自己填写'){p.manualTimingEntry=true;return timingPrompt(state);}
  if(p.actualTravelTiming&&travelActivity.required(state)&&travelActivity.availability(state).status!=='resolved')return kind==='daily_travel_timing'?timingPrompt(state):{handled:true,resumeRole:'04',reply:'先核实实际往返交通占用的日期和时段，再继续景点数量与选择。'};
  if(/^(?:调整景点数量|重新确定景点数量|重新确定数量)[。！!\s]*$/.test(raw)){p.quantityFirst=true;return targetsPrompt(state,'先调整数量，再按总数量补充推荐；原已选景点保留，尚未替你更换。');}
  if(raw==='__EMC_MULTI_CONFLICT__')return slotPrompt(state,'景点可多选；“自己填写”“景点换一批”等操作请单独选择，未修改原有安排。');
  const ack=/^(?:好|好的|可以|确认|就这样|按这个|使用这份作息|确认作息|按推荐作息|用这份作息)[。！!\s]*$/;
  if(/^(?:不要|别|不想|先不|暂不)(?:修改|调整|重设|改|选|推荐|确认)/.test(raw))return respond(state,kind.replace(/^daily_/,''),'已保留当前意向，没有执行这次修改或确认。');
  if(raw==='补充景点候选'){
    const demand=scenicDemand(state);searchState(state,demand,{restart:true});p.autoFillRequested=kind==='daily_review';p.visibleCatalogIds=null;
    if(state.candidateRefresh?.kind==='spots')state.candidateRefresh.status='superseded_by_supplement';
    return supplement(state,`继续补查尚缺的景点，保留已有目录与选择；按时段仍缺${demand.coverage?.missing??demand.missing??'待核实'}处。补齐后重新给出待确认组合。`);
  }
  if(/^(?:景点换一批|换一批|再推荐几处|再推荐几个景点|再来一批|换一批景点)[。！!\s]*$/.test(raw)||moreCandidates(raw)){
    if(!p.refreshReturnState)p.refreshReturnState={awaiting:clone(state.awaiting),current:clone(p.current||null),confirmed:p.confirmed,visibleCatalogIds:Array.isArray(p.visibleCatalogIds)?clone(p.visibleCatalogIds):null,optionIds:clone(p.optionIds||[])};
    startRefresh(state,{kind:'spots',excludeNames:p.shownNames});
    return {handled:true,resumeRole:'03',reply:'正在查询另一批景点候选，原有作息、数量和已选时段保持；新结果仍需你选择。'};
  }
  if(p.refreshReturnState&&/^(?:保留原选择|保持原选择|不更换|继续原方案)[。！!\s]*$/.test(raw)){
    const previous=p.refreshReturnState;delete p.refreshReturnState;p.current=previous.current;p.visibleCatalogIds=previous.visibleCatalogIds;p.optionIds=previous.optionIds;
    if(previous.confirmed&&p.confirmed)return {handled:true,resumeRole:'04',reply:'已保留原选择，继续核对交通与活动窗口。'};
    state.awaiting=previous.awaiting;
    if(previous.awaiting?.kind==='daily_routine')return routinePrompt(state);
    if(previous.awaiting?.kind==='daily_targets_confirm'&&p.targetProposal)return targetProposalPrompt(state,'已保留原数量建议，尚未替你确认。');
    if(missingTarget(state))return targetsPrompt(state,'已保留原选择。');
    if(previous.awaiting?.kind==='daily_review')return dayReview(state,'已保留原选择。');
    if(previous.awaiting?.kind==='daily_selection_adjust')return respond(state,'selection_adjust','已保留原选择。回复“确认调整数量”或“按原数量重新选”。');
    return slotPrompt(state,'已保留原选择。',previous.current);
  }
  if(kind==='daily_routine'){
    if(ack.test(raw)){
      p.routine.confirmed=true;p.version++;
      const early=state.earlyDailyTargets;delete state.earlyDailyTargets;
      if(early){const saved=applyTargets(state,early);if(saved.ok)return {...(missingTarget(state)?targetsPrompt(state,'作息已确认，已沿用你此前明确的数量。'):afterTargets(state,'作息已确认，已沿用你此前明确的景点数量。')),changed:true};if(saved.error)return {...targetsPrompt(state,'作息已确认。'+saved.error),changed:true};}
      return {...targetsPrompt(state,'作息已确认。'),changed:true};
    }
    const edited=applyRoutineEdit(state,raw);if(edited.ok)return {...routinePrompt(state),changed:true};
    return respond(state,'routine',edited.error||'请写需要修改的具体时段，例如“午餐11:30-12:30”。也可回复“使用这份作息”。');
  }
  if(kind==='daily_targets'||kind==='daily_targets_confirm'){
    if(kind==='daily_targets_confirm'&&/^(?:确认|确认数量|使用推荐数量|按这个|好|好的)[。！!\s]*$/.test(raw)){Object.assign(p.targets.defaults,p.targetProposal);for(const[day,values]of Object.entries(p.targetProposalOverrides||{}))Object.assign(p.targets.overrides[day]||={},values);delete p.targetProposal;delete p.targetProposalOverrides;p.version++;return {...afterTargets(state,'数量意向已确认。'),changed:true};}
    if(/轻松|均衡|紧凑/.test(raw)&&!/(?:上午|下午|晚上|晚间)\s*\d/.test(raw)){p.targetProposal=/紧凑/.test(raw)?{AM:2,PM:2,EVENING:0}:{AM:1,PM:1,EVENING:0};p.targetProposalOverrides={};for(const period of PERIODS)if(!Array.from({length:dayCount(state.requirements)},(_,i)=>i+1).some(day=>periodsFor(state,day).includes(period)))p.targetProposal[period]=0;if(p.actualTravelTiming)for(let day=1;day<=dayCount(state.requirements);day++)for(const period of periodsFor(state,day)){const count=Math.min(p.targetProposal[period],Math.floor((activityWindows(state,day)[period]?.minutes||0)/120));if(count!==p.targetProposal[period])(p.targetProposalOverrides[day]||={})[period]=count;}return targetProposalPrompt(state);}
    const updated=applyTargets(state,raw);if(!updated.ok)return updated.error?respond(state,'targets',updated.error):targetsPrompt(state,'请填写已明确时段的景点数量。');
    return {...(missingTarget(state)?targetsPrompt(state):afterTargets(state,'已记录数量意向。')),changed:true};
  }
  if(/(?:修改|调整|重设|改为|改成|目标|数量|个景点|处景点)/.test(raw)){
    const targetEdit=applyTargets(state,raw);if(targetEdit.ok)return {...(missingTarget(state)?targetsPrompt(state):afterTargets(state,'已更新指定时段的数量，其他天数设置保留。')),changed:true};
    if(targetEdit.error)return respond(state,'targets',targetEdit.error);
  }
  const routineEdit=applyRoutineEdit(state,raw);if(routineEdit.ok)return {...routinePrompt(state),changed:true};
  if(routineEdit.error)return respond(state,'routine',routineEdit.error);
  if(/取消必选|不再必选/.test(raw)){
    const removed=(p.requiredSpots||[]).filter(n=>raw.includes(n));if(!removed.length)return respond(state,'review','请明确取消哪一个必选场馆，例如“取消必选某某博物馆”。');
    p.requiredSpots=p.requiredSpots.filter(n=>!removed.includes(n));p.confirmed=false;p.version++;return {...dayReview(state,'已取消这些场馆的必选要求：'+removed.join('、')),changed:true};
  }
  if(/不确认|不要确认|先不确认|暂不确认|别确认/.test(raw))return dayReview(state,'仍保留为待确认意向，没有替你确认。');
  if(kind==='daily_selection_adjust'||p.pendingSelection&&/^(?:确认调整数量|按原数量重新选)[。！!\s]*$/.test(raw)){
    if(/^(?:确认|确认调整|调整数量|确认调整数量|好|好的)[。！!\s]*$/.test(raw)){
      const a=p.pendingSelection;if(!a)return slotPrompt(state,'当前没有待确认的数量调整，请重新选择。');if(!periodsFor(state,a.day).includes(a.period))return dayReview(state,'这组待选景点已超出当前时长，不能确认数量；请改到允许的时段。');p.targets.overrides[a.day]||={};p.targets.overrides[a.day][a.period]=a.names.length;assign(state,a.day,a.period,a.names,'confirmed','用户确认调整数量');delete p.pendingSelection;return {...slotPrompt(state),changed:true};
    }
    if(/取消|按原数量|不调整/.test(raw)){delete p.pendingSelection;return slotPrompt(state,'保留原数量，请重新选择。');}
    return respond(state,'selection_adjust','回复“确认调整数量”或“按原数量重新选”。');
  }
  if(kind==='daily_review'&&/^(?:(?:允许留白|接受留白|不足(?:部分)?留白)[，,；;\s]*)?确认(?:(?:每日)?景点|整套|全部|方案)[。！!\s]*$/.test(raw)){
    if(p.durationConflicts.length)return dayReview(state,'原选景点仍有时段超出当前时长，需调整或撤销，不能直接确认为有效活动。');
    const counts=planCounts(state),short=counts.short.length>0;
    if(counts.over.length)return dayReview(state,'仍有已选数超过目标的时段，不能直接批准旧名单。');
    const visits=Object.values(p.days).flatMap(slots=>Object.values(slots).flatMap(slot=>slot.names||[]));
    if(new Set(visits.map(n=>spotKey(n,p.city))).size<visits.length)return dayReview(state,'存在重复场馆，请换成不同景点后再确认，不能通过重复参观凑数。');
    if(short&&!/允许留白|接受留白|不足.*留白/.test(raw))return dayReview(state,'有候选不足的时段。请补选或明确允许留白。');
    const names=selectedNames(state),missingMandatory=(p.requiredSpots||[]).filter(x=>!names.includes(x));
    if(missingMandatory.length)return respond(state,'review',`原先明确选择的${missingMandatory.join('、')}还未分配。请指定哪天哪段，或明确取消必选，不能悄悄移除。`);
    for(const slots of Object.values(p.days))for(const slot of Object.values(slots))slot.status='confirmed';
    p.allowShortfall=short;p.confirmed=true;p.version++;state.selectedSpots=names;
    return {handled:true,changed:true,resumeRole:'04',reply:'每日景点意向已确认。接下来核对往返交通与实际活动窗口；预约、价格和接待仍需核实。'};
  }
  if(/后面都帮我选|全部帮我选|整套推荐|自动推荐全部/.test(raw)){
    if(p.quantityFirst){
      const demand=scenicDemand(state),progress=searchState(state,demand);
      if(demand.missing>0&&canSupplement(progress)){p.autoFillRequested=true;return supplement(state,`全程目标${demand.total}处，按可用时段尚缺${demand.missing}处，先补查再生成完整组合。`);}
      proposeAll(state);
      if(planCounts(state).short.length)return {...shortagePrompt(state),changed:true};
      return {...dayReview(state,'以下是建议组合，尚未替你确认。'),changed:true};
    }
    for(const slots of Object.values(p.days))for(const key of Object.keys(slots))if(slots[key].status==='proposed')delete slots[key];
    for(let day=1;day<=dayCount(state.requirements);day++)for(const period of periodsFor(state,day))if(targetsFor(state,day)[period]>0&&!['confirmed','needs_choice'].includes(p.days[day]?.[period]?.status))suggest(state,day,period);
    return {...dayReview(state,'以下是建议组合，尚未替你确认。'),changed:true};
  }
  let day=p.current?.day,period=p.current?.period;
  if(p.manualEntry&&new RegExp(`^第\\s*${NUMBER}\\s*天\\s*(?:上午|早上|下午|晚上|晚间|夜间)(?:选|选择|追加|新增|移除|删除|重选|重新选|清空)`).test(raw))p.manualEntry=false;
  const d=!p.manualEntry&&new RegExp(`^第\\s*(${NUMBER})\\s*天`).exec(raw),periodMatch=!p.manualEntry&&(d?/^(上午|早上|下午|晚上|晚间|夜间)/.exec(raw.slice(d[0].length).trim()):/^(上午|早上|下午|晚上|晚间|夜间)(?=选|选择|我选|追加|新增|加上|移除|删去|删除|取消|重选|重新选|清空|[0-9\s、，,]|$)/.exec(raw));
  if(d)day=numberValue(d[1]);if(periodMatch)period=periodKey(periodMatch[1]);
  if(!Number.isInteger(day)||day<1||day>dayCount(state.requirements)||!period)return respond(state,'review','请明确第几天和哪个时段，例如“第2天下午选1、3”。');
  const excluded=!periodsFor(state,day).includes(period),removing=/清空本时段|本时段留白|移除|删去|删除|取消/.test(raw);
  if(excluded&&!removing)return dayReview(state,`第${day}天${PERIOD_LABEL[period]}不属于当前${durationText(state)}，请改选允许时段，或明确修改时长；原选仍保留待调整。`);
  p.current={day,period,count:targetsFor(state,day)[period]};
  if(/按目标帮我选|智能多选|帮我选|推荐组合/.test(raw)){suggest(state,day,period);p.current={day,period,count:targetsFor(state,day)[period]};const names=p.days[day][period].names;return {...respond(state,'choices',`第${day}天${PERIOD_LABEL[period]}建议：${names.join('、')||'当前候选不足，待补充'}。\n这只是建议，回复“确认本时段”，或改选和手填。`,{day,period}),changed:true};}
  if(/^(?:确认本时段|确认这组|就这些|确认)[。！!\s]*$/.test(raw)){
    const slot=p.days[day]?.[period];if(!slot)return slotPrompt(state,'还没有本时段的建议，请先选择。',p.current);
    if(slot.names.length>targetsFor(state,day)[period])return respond(state,'choices','已选数超过当前目标，请减选或明确调整数量后再确认。',{day,period});
    if(slot.names.length<targetsFor(state,day)[period]&&!slot.allowShortfall)return respond(state,'choices',`本时段仅有${slot.names.length}项，少于目标${targetsFor(state,day)[period]}项。可追加手填，或回复“本时段允许留白”。`,{day,period});
    slot.status='confirmed';slot.source='user_confirmed_proposal';p.version++;return {...slotPrompt(state),changed:true};
  }
  if(/本时段允许留白|本时段留白|清空本时段/.test(raw)){assign(state,day,period,/本时段留白|清空/.test(raw)?[]:p.days[day]?.[period]?.names||[],'confirmed','用户允许不足部分留白');p.days[day][period].allowShortfall=true;return {...slotPrompt(state),changed:true};}
  if(/重新选择|重新选|重选/.test(raw)){
    p.days[day]||={};p.days[day][period]={names:[],status:'needs_choice'};p.current={day,period,count:targetsFor(state,day)[period]};p.confirmed=false;p.version++;return {...slotPrompt(state,`已打开第${day}天${PERIOD_LABEL[period]}重新选择。`,p.current),changed:true};
  }
  if(/^(?:自己填写|手动填写|手填)[。！!\s]*$/.test(raw)){p.manualEntry=true;return respond(state,'choices',`请填写第${day}天${PERIOD_LABEL[period]}想去的场馆名称，多个名称用顿号隔开。`,{day,period});}
  if(/^(?:确认数量|确认调整数量|确认每日景点|使用这份作息|保留原选择|继续规划|结束)[。！!\s]*$/.test(raw))return respond(state,'choices','这句是操作指令，没有记为场馆。请先选择本时段候选、手填场馆，或说明要调整的日期和时段。',{day,period});
  let text=p.manualEntry?raw:raw.replace(new RegExp(`^第\\s*${NUMBER}\\s*天`),'').replace(periodMatch?/^(上午|早上|下午|晚上|晚间|夜间)/:/^$/,'');
  const operation=/^\s*(追加|新增|加上|再加|移除|删去|删除|取消)\s*[：:]?/.exec(text)?.[1];
  text=text.replace(/^\s*(?:我选|选择|选|手填|自己填写|手动填写|想去|去|改为|改成|追加|新增|加上|再加|移除|删去|删除|取消)\s*[：:]?/,'').replace(/[。！!]+$/,'').trim();
  let names;
  if(!p.manualEntry&&/^[0-9\s、，,和及与]+$/.test(text)){
    const options=(p.optionIds||[]).map(id=>p.catalog.find(x=>x.id===id)),indexes=(text.match(/\d+/g)||[]).map(Number);
    if(!indexes.length||indexes.some(n=>n<1||n>options.length))return slotPrompt(state,'有序号不在当前候选中，请重新选择。',p.current);names=indexes.map(n=>options[n-1].name);
  }else{
    const options=(p.optionIds||[]).map(id=>p.catalog.find(x=>x.id===id));
    const named=p.catalog.map(x=>x.name).sort((a,b)=>b.length-a.length);
    const splitJoined=chunk=>{
      const first=named.find(name=>chunk.startsWith(name)&&/^[和及与]/.test(chunk.slice(name.length)));
      if(first)return [first,...splitJoined(chunk.slice(first.length+1).trim())];
      const last=named.find(name=>chunk.endsWith(name)&&/[和及与]$/.test(chunk.slice(0,-name.length)));
      if(last)return [...splitJoined(chunk.slice(0,-last.length-1).trim()),last];
      return [chunk];
    };
    const chunks=text.split(/[、,，;；]/).map(x=>x.trim()).filter(Boolean).flatMap(splitJoined);
    names=[];
    for(const chunk of chunks){
      if(!p.manualEntry&&/^\d+$/.test(chunk)){const item=options[Number(chunk)-1];if(!item)return slotPrompt(state,'有序号不在当前候选中，请重新选择。',p.current);names.push(item.name);}
      else names.push(p.catalog.find(x=>spotKey(x.name,p.city)===spotKey(chunk,p.city))?.name||chunk);
    }
    if(!names.length||names.some(n=>n.length<2||n.length>100||/[<>]/.test(n)||/不知道|随便|继续|重新|换一批|不去|不要|取消/.test(n)))return slotPrompt(state,'可以多选当前序号，或直接填写明确场馆名称。',p.current);
  }
  names=[...new Map(names.map(n=>[spotKey(n,p.city),n])).values()];const count=targetsFor(state,day)[period],currentNames=p.days[day]?.[period]?.names||[];
  if(/移除|删去|删除|取消/.test(operation||'')){
    if(names.some(name=>!currentNames.includes(name)))return respond(state,'choices','要移除的名称不在这个时段，请填写本时段已选的完整名称。',{day,period});
    names=currentNames.filter(name=>!names.includes(name));
  }else if(operation)names=[...new Set([...currentNames,...names])];
  const elsewhere=new Set(Object.entries(p.days).flatMap(([d,slots])=>Object.entries(slots).filter(([k])=>(Number(d)!==day||k!==period)&&periodsFor(state,Number(d)).includes(k)).flatMap(([,slot])=>slot.names||[])));
  const repeats=names.filter(n=>[...elsewhere].some(old=>spotKey(old,p.city)===spotKey(n,p.city)));
  if(repeats.length)return slotPrompt(state,`${repeats.join('、')}已安排到其他时段，请换选。不会重复安排或为凑数补参观。`,p.current);
  const totalMinutes=names.reduce((n,name)=>n+(p.catalog.find(x=>x.name===name)?.suggestedMinutes||0),0),capacity=activityWindows(state,day)[period]?.minutes||0;
  if(totalMinutes>capacity&&!excluded)return respond(state,'choices',`这些场馆的建议停留共${totalMinutes}分钟，超过本时段${capacity}分钟，尚未计转场。建议少选一处或改到其他时段，不挤占已确认用餐休息。`,{day,period});
  if(excluded){assign(state,day,period,names,'duration_conflict','原时段超出当前时长，仅执行明确移除，其他原选仍待调整');return {...dayReview(state,'已移除指定景点，其他原选仍保留。'),changed:true};}
  if(names.length>count){p.pendingSelection={day,period,names};return respond(state,'selection_adjust',`第${day}天${PERIOD_LABEL[period]}选了${names.length}个，原目标${count}个。回复“确认调整数量”，或按原数量重新选。`);}
  assign(state,day,period,names,'confirmed',names.length<count?'用户选择少于目标，仍需补充或允许留白':'用户明确选择');p.manualEntry=false;
  return {...slotPrompt(state),changed:true};
}
module.exports={DEFAULT_ROUTINE,PERIODS,PERIOD_LABEL,ensure,validateRoutine,protectedWindows,activityWindows,routineFor,mergeCatalog,gate,preflight,scenicDemand,candidateCoverage,timingPrompt,timingSummary,travelDaysPrompt,handle,applyTargets,targetsFor,missingTarget,nextSlot,selectedNames,availableOptions,isCatalogSelection};
