'use strict';
// Explicit per-stop quantity intentions. No dates, room nights, meals, suppliers
// or city assignment are inferred from the trip length or the group size.
const {createHash}=require('node:crypto');
const quantities=require('./cost-quantities.cjs');
const {numberValue}=require('./requirements.cjs');
const clone=x=>JSON.parse(JSON.stringify(x));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,16);
const esc=x=>x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const NUM='[+负-]?(?:[0-9]+(?:\\.[0-9]+)?|[零〇一二两三四五六七八九十百千万]+)';
const ORD=/第\s*([0-9零〇一二两三四五六七八九十百]+)\s*站/g;
const KINDS=['lodging','dining','transport'];
const COUNT_FIELDS=new Set(['roomCount','nightCount','mealCount','tableCount','tableMealCount','personCount','vehicleCount','tripCount']);
const FIELDS=new Set(['needed','checkIn','checkOut','roomType',...COUNT_FIELDS,'tableScope','tableMealScope','tripCountScope']);
const LABEL={roomCount:'房间数',nightCount:'住宿晚数',mealCount:'用餐次数',tableCount:'桌数',tableMealCount:'桌餐总数',personCount:'每餐人数',vehicleCount:'车辆数',tripCount:'车辆趟数'};
const stops=state=>(state.journeyStops||[]).filter(s=>s?.source==='user_constraint');
const empty=groupSize=>({version:1,groupSizeSnapshot:Number.isSafeInteger(groupSize)?groupSize:null,lodging:{},dining:{},transport:{},pending:{}});
const quantityIntent=raw=>new RegExp(`${NUM}\\s*(?:间(?:房|客房|标间|双床房|大床房)?|晚|桌(?:餐|次)?|餐|顿|辆|趟)(?![\\p{L}]*元)`,'u').test(raw)||/(?:房间数|房数|晚数|桌数|餐次数|餐数|桌餐总数|桌次总数|车辆数|车数|趟数|每餐人数|房型|入住日期|退房日期)|取消住宿|不用住宿|不需要住宿|取消团餐|不需要团餐|团餐不用了|不住酒店|取消酒店|取消包车|(?:取消|不选|不用)[^，,。；;]{0,80}(?:酒店|宾馆|民宿|餐馆|餐厅|饭店)/.test(raw);
const merchantIntent=raw=>/(?:选定|选择|采用|就选|就用|选用|选|订|换成|改成|改为).*(?:酒店|宾馆|旅馆|民宿|餐馆|餐厅|饭店|团餐|住宿|用餐)|(?:住宿|酒店|餐饮|团餐|用餐)\s*(?:选|改|换)/.test(raw);
const quantityConfirmation=raw=>/住宿数量|餐饮数量|(?:确认|沿用).{0,10}数量|数量不变/.test(raw);
const barrier=/人数(?:改|为|是|[:：])|总人数|人均|预算|出发(?:日|时间|地)?|返校|研学方向|方向(?:改|为|是|[:：])|交通方式|全程(?:改|研学|游玩)/;
function mask(message,spans){let out=message;for(const p of spans.slice().sort((a,b)=>b.start-a.start))out=out.slice(0,p.start)+' '.repeat(p.end-p.start)+out.slice(p.end);return out;}
function selectedName(selection){return selection?.source==='user_text'&&selection.status==='confirmed'&&selection.names?.length===1?selection.names[0]:null;}
function scopedContext(state,id){
 const stop=stops(state).find(s=>s.id===id),entry=state.journeyExecution?.stops?.[id]||{},compatible=stop&&(!entry.city||entry.city===stop.city);
 const specs=(state.awaiting?.questionSpecs||[]).filter(q=>q.stopId===id||q.field?.startsWith('journeyCosts.'+id+'.')).map(q=>({...clone(q),field:q.field?.replace('journeyCosts.'+id+'.','')}));
 return {requirements:clone(state.requirements||{}),costQuantities:compatible&&entry.costQuantities?clone(entry.costQuantities):empty(state.requirements?.groupSize),costSelections:compatible&&entry.costSelections?clone(entry.costSelections):{},awaiting:specs.length?{...clone(state.awaiting),questionSpecs:specs}:state.awaiting?.stopId===id?clone(state.awaiting):null};
}
function scopeFor(state,raw){
 const rows=stops(state),orders=[...raw.matchAll(ORD)].map(m=>numberValue(m[1])),ids=[...new Set(orders.flatMap(n=>rows.filter(s=>s.order===n).map(s=>s.id)))];
 if(orders.length)return ids.length===1&&new Set(orders).size===1?{id:ids[0],raw:raw.match(ORD)?.join('、'),explicit:true}:{id:null,raw,explicit:true,reason:orders.some(n=>!rows.some(s=>s.order===n))?'missing_stop':'ambiguous_stop'};
 const cities=rows.filter(s=>typeof s.city==='string'&&new RegExp(`(?:^|[，,\\s]|在|到)${esc(s.city)}(?:市)?(?:这(?:一)?站|的)?\\s*(?=住|入住|退房|住宿|酒店|餐饮|用餐|团餐|每餐|房|晚数|桌|餐数|选|取消|改|换)`).test(raw));
 return cities.length===1?{id:cities[0].id,raw:raw,explicit:true}:cities.length>1?{id:null,raw,explicit:true,reason:'ambiguous_stop'}:{id:null,explicit:false};
}
function merchantSelections(state,id,raw){
 const entry=state.journeyExecution?.stops?.[id]||{},known=(entry.budget?.result?.data?.items||[]).filter(x=>typeof x?.name==='string'),changes=[];
 let body=raw.replace(ORD,'').replace(/^[\s：:]+/,'');const stop=stops(state).find(s=>s.id===id);if(stop?.city)body=body.replace(new RegExp(`^(?:在|到)?${esc(stop.city)}(?:这(?:一)?站|的)?\\s*`),'');
 if(/不要选|别选|不选|不采用|不确认|不是|模型|AI输出|建议|推荐|考虑|备选|或许|如果/.test(body)&&!/明确采用|确认采用|决定采用/.test(body))return changes;
 const m=/(?:(住宿|酒店|餐饮|团餐|用餐)\s*)?(?:选定|选择|采用|就选|就用|选用|选|订|换成|改成|改为)\s*[「“"]?(.+?)[」”"]?(?=纳入方案|作为本城|用于本城|[，,。；;]|\s*(?:房数|房间数|住\s*[0-9一二两三四五六七八九十]|[0-9一二两三四五六七八九十]+\s*间)|$)/.exec(body);
 if(!m)return changes;const name=m[2].trim().replace(/的(?:住宿|酒店|用餐|餐饮)方案$/,'').trim();if(!name||name.length>120||/[<>]|或|还是|、/.test(name))return changes;
 const row=known.find(x=>x.name===name),category=String(row?.category||'');
 const explicit=m[1],fromCategory=/住宿|酒店|lodging|accommodation/i.test(category)?'lodging':/餐饮|用餐|团餐|dining|meal/i.test(category)?'dining':/车辆|包车|接驳|用车|local_transport/i.test(category)?'transport':null;
 const kind=explicit?(/住宿|酒店/.test(explicit)?'lodging':'dining'):fromCategory||(/酒店|宾馆|旅馆|民宿/.test(name)?'lodging':/餐馆|餐厅/.test(name)?'dining':/车辆|包车|接驳|用车/.test(name)?'transport':null);
 changes.push({kind,name,raw:m[0],...(!kind?{ambiguous:true}:{})});return changes;
}
function questionRows(state){
 const out=[];
 for(const p of state.pendingJourneyQuantities||[])out.push({field:'journeyQuantities.'+p.id,kind:'quantity',stopId:p.stopId||null,question:p.question,raw:p.raw});
 for(const stop of stops(state)){const q=state.journeyExecution?.stops?.[stop.id]?.costQuantities;for(const p of Object.values(q?.pending||{}))out.push({...clone(p),field:'journeyCosts.'+stop.id+'.'+p.field,stopId:stop.id,question:`第${stop.order}站${stop.city||''}：${p.question}`});}
 return out.slice(0,2);
}
function projectJourneyCosts(state,id){
 const local=scopedContext(state,id),q=local.costQuantities;
 for(const kind of KINDS)for(const [field,record] of Object.entries(q[kind]||{}))if(!FIELDS.has(field)||record?.source!=='user_text'||record.stopId!==id)delete q[kind][field];
 for(const kind of KINDS){const s=local.costSelections[kind];if(s?.source!=='user_text'||s.stopId!==id)delete local.costSelections[kind];}
 return {costQuantities:q,costSelections:local.costSelections,questions:questionRows(state).filter(p=>p.stopId===id)};
}
function applyJourneyQuantityTurn(state,message){
 const none={handled:false,changed:false,controlMessage:message,consumedSpans:[],questions:[],evidence:[]};
 if(typeof message!=='string'||!message.trim()||/^[\[{]/.test(message.trim()))return none;
 if(/(?:模型|大模型|AI)(?:输出|结果|data)\s*[：:]/i.test(message)&&!/确认采用|明确采用|决定采用/.test(message))return none;
 if(/上次|去年|以前/.test(message)&&!/这次|本次|现在|改|沿用/.test(message))return none;
 if(stops(state).length<2&&!/先.{1,100}再|第.{1,12}站.{1,100}第.{1,12}站/.test(message))return none;
 const before=JSON.stringify([state.journeyExecution?.stops,state.pendingJourneyQuantities]),spans=[],evidence=[],pending=clone(state.pendingJourneyQuantities||[]);let handled=false;
 const claim=segment=>{handled=true;if(!spans.some(p=>p.start===segment.start&&p.end===segment.end))spans.push({start:segment.start,end:segment.end,raw:message.slice(segment.start,segment.end)});};
 const addPending=(segment,reason,stopId=null)=>{const previous=spans.at(-1),old=previous&&pending.find(p=>p.raw===previous.raw&&p.reason===reason&&p.stopId===stopId);if(old&&/^[，,\s]+$/.test(message.slice(previous.end,segment.start))){pending.splice(pending.indexOf(old),1);spans.pop();segment={start:previous.start,end:segment.end,raw:message.slice(previous.start,segment.end)};}
  const id=hash([segment.raw,reason,stopId]),question=reason==='missing_stop'?'请先明确这些房晚或餐次数属于实际第几站，当前站序尚未找到。':reason==='ambiguous_stop'?'这些住宿或餐次数对应多个站点，请按“第几站”分别填写，其他站数量保留。':reason==='merchant_choice'?'这一站的住宿或用餐具体选哪一家？多个备选不会合并成已选商家。':reason==='merchant_kind'?'这家商家在本站用于住宿还是用餐？请明确用途，未按名称猜分类。':'这些住宿或餐次数属于哪一站？请说明第几站或已确认的城市。';if(!pending.some(p=>p.id===id))pending.push({id,source:'user_text',reason,stopId,raw:segment.raw,question});claim(segment);};
 const save=(id,segment,scopeRaw)=>{
  const stop=stops(state).find(s=>s.id===id);if(!stop){addPending(segment,'missing_stop');return;}
  state.journeyExecution??={};state.journeyExecution.stops??={};const entry=state.journeyExecution.stops[id]??={city:stop.city},local=scopedContext(state,id),old=clone(local.costQuantities),merchants=merchantIntent(segment.raw)?merchantSelections(state,id,segment.raw):[];
  if(merchants.some(m=>m.ambiguous)){addPending(segment,'merchant_kind',id);return;}
  if(merchantIntent(segment.raw)&&/(?:选择|选|采用).*(?:或|还是|、)/.test(segment.raw)){addPending(segment,'merchant_choice',id);return;}
  if(/取消|不选|不用/.test(segment.raw)&&!/不要取消|别取消|不取消/.test(segment.raw))for(const kind of KINDS){const name=selectedName(local.costSelections[kind]);if(name&&segment.raw.includes(name)||kind==='lodging'&&/取消住宿|不住酒店|取消酒店/.test(segment.raw)||kind==='dining'&&/取消团餐|团餐不用了/.test(segment.raw))delete local.costSelections[kind];}
  for(const change of merchants)local.costSelections[change.kind]={names:[change.name],source:'user_text',status:'confirmed',stopId:id,raw:segment.raw};
  // A bare explicit “2晚” in a lodging quantity fragment means a night count,
  // not a new stay-duration/day value. The original fragment remains evidence.
  let input=segment.raw.replace(new RegExp(`(${NUM})\\s*晚`,'g'),(part,n,offset)=>/(?:住|晚数)\s*$/.test(segment.raw.slice(0,offset))?part:'住'+part);
  quantities.applyQuantityTurn(local,input);
  for(const kind of KINDS)for(const [field,record] of Object.entries(local.costQuantities[kind]||{})){
   const previous=old[kind]?.[field],touched=JSON.stringify(record)!==JSON.stringify(previous)||record.raw&&input.includes(record.raw)&&quantityIntent(segment.raw),name=selectedName(local.costSelections[kind]);
   if(touched){record.stopId=id;record.scopeSource='explicit_user_stop';record.scopeRaw=scopeRaw||segment.raw;if(!segment.raw.includes(record.raw||''))record.raw=segment.raw;if(name){record.selectionName=name;record.selectionSource='user_selected_merchant';}}
   else if(merchants.some(m=>m.kind===kind)&&COUNT_FIELDS.has(field)&&record.selectionName!==name){
    if(/数量不变|沿用.*数量|这些数量|都用于|均用于/.test(segment.raw)){record.stopId=id;record.selectionName=name;record.selectionSource='user_selected_merchant';}
    else {record.status='needs_reconfirmation';local.costQuantities.pending[kind+'.'+field]={field:'costQuantities.'+kind+'.'+field,kind:'quantity',type:'reconfirmation',raw:segment.raw,question:`原${LABEL[field]||field}${record.value}是否用于本站已选的${name}？请明确确认或重新填写。`};}
   }
  }
  entry.costQuantities=local.costQuantities;entry.costSelections=local.costSelections;
  for(let i=pending.length-1;i>=0;i--){const p=pending[i],explicitResolved=p.reason==='missing_stop'&&scopeFor(state,p.raw).id===id,merchantResolved=merchants.length&&p.stopId===id&&/merchant_kind|merchant_choice/.test(p.reason);if(p.raw===segment.raw||p.stopId===id&&/missing_stop|ambiguous_stop|unknown_stop/.test(p.reason)||explicitResolved||merchantResolved)pending.splice(i,1);}
  evidence.push({source:'user_message',stopId:id,raw:segment.raw,scopeRaw:scopeRaw||segment.raw});claim(segment);
 };
 // A scoped question can be answered by an explicit stop selector, but never
 // borrow a bare number that might be a person count or another active question.
 let answer=scopeFor(state,message);const cityAnswer=stops(state).filter(s=>s.city===message.trim().replace(/[。！!]$/,''));if(!answer.explicit&&cityAnswer.length===1)answer={id:cityAnswer[0].id,explicit:true,raw:message};
 const onlySelector=/^(?:第\s*[0-9零〇一二两三四五六七八九十百]+\s*站|[\p{L}· ]{2,40})(?:[。！!])?$/u.test(message.trim()),otherQuestion=state.awaiting&&!['cost_quantities','journey_quantities'].includes(state.awaiting.kind)&&!(state.awaiting.questionSpecs||[]).some(q=>/^journeyCosts\.|^journeyQuantities\./.test(q.field||''));
 if(pending.length===1&&pending[0].reason==='merchant_kind'&&pending[0].stopId&&/^(?:用于)?(?:住宿|住酒店|酒店|餐饮|用餐|团餐)[。！!\s]*$/.test(message)&&!otherQuestion){const p=clone(pending[0]),purpose=/住宿|住酒店|酒店/.test(message)?'住宿':'用餐',synthetic=p.raw.replace(/选定|选择|采用|选/,purpose+'选');save(p.stopId,{raw:synthetic,start:0,end:message.length},p.raw+'\n'+message);for(const kind of KINDS){const selection=state.journeyExecution?.stops?.[p.stopId]?.costSelections?.[kind];if(selection?.raw===synthetic)selection.raw=p.raw+'\n'+message;}if(evidence.length)evidence[evidence.length-1]={...evidence.at(-1),raw:message,previousRaw:p.raw};}
 else if(onlySelector&&answer.id&&pending.length===1&&!otherQuestion){const p=pending[0];save(answer.id,{raw:p.raw,start:0,end:message.length},message);const at=pending.findIndex(x=>x.id===p.id);if(at>=0)pending.splice(at,1);spans.length=0;spans.push({start:0,end:message.length,raw:message});handled=true;}
 else if((state.awaiting?.questionSpecs||[]).length===1&&/^journeyCosts\./.test(state.awaiting.questionSpecs[0].field||'')&&new RegExp(`^\\s*(?:${NUM}|是|是的|确定|确认(?:数量)?|数量不变|都不变)\\s*[。！!]?\\s*$`).test(message)){const spec=state.awaiting.questionSpecs[0],id=spec.stopId||spec.field.split('.')[1];if(stops(state).some(s=>s.id===id))save(id,{raw:message,start:0,end:message.length},'当前唯一逐站数量问题');}
 else {
  let context=null,lastEnd=0;
  for(const m of message.matchAll(/[^，,。；;\n]+/g)){
   if(/[。；;\n]/.test(message.slice(lastEnd,m.index)))context=null;lastEnd=m.index+m[0].length;
   const lead=m[0].length-m[0].trimStart().length;let body=m[0].trim(),start=m.index+lead,scope=scopeFor(state,body);if(scope.explicit)context=scope;
   const stopChange=/改为|改成|换成/.exec(body),qtyAt=new RegExp(`住\\s*${NUM}|${NUM}\\s*(?:间|晚|桌|餐)|房数|晚数|桌数|餐数`).exec(body);
   if(stopChange&&qtyAt&&stopChange.index<qtyAt.index&&!merchantIntent(body)){start+=qtyAt.index;body=body.slice(qtyAt.index);}
   const main=barrier.exec(body);if(main){body=body.slice(0,main.index).trimEnd();if(!quantityIntent(body)&&!merchantIntent(body)&&!quantityConfirmation(body)){context=null;continue;}}
   if(!body||!quantityIntent(body)&&!merchantIntent(body)&&!quantityConfirmation(body))continue;const segment={raw:body,start,end:start+body.length},target=scope.explicit?scope:context;
   if(target?.id)save(target.id,segment,target.raw);else addPending(segment,target?.reason||'unknown_stop');
  }
 }
 // A changed headcount invalidates saved per-stop counts without altering any
 // user's count. It does not invent a replacement or copy another city's data.
 for(const stop of stops(state)){const entry=state.journeyExecution?.stops?.[stop.id];if(!entry?.costQuantities)continue;const local=scopedContext(state,stop.id);quantities.applyQuantityTurn(local,'');entry.costQuantities=local.costQuantities;}
 state.pendingJourneyQuantities=pending;const changed=before!==JSON.stringify([state.journeyExecution?.stops,state.pendingJourneyQuantities]);
 return {handled,changed,controlMessage:mask(message,spans),consumedSpans:spans,questions:questionRows(state),evidence,verification:'user_quantity_intent_only'};
}
module.exports={applyJourneyQuantityTurn,projectJourneyCosts};
