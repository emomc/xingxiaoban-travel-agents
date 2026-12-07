'use strict';
// Controller-only single-leg candidates. Never manufacture a round trip,
// arrival date, group inventory, booking, transfer buffer or automatic choice.
const {createHash}=require('node:crypto');
const {exactDate}=require('./travel-dates.cjs');
const {hasOrderedEndpoints}=require('./transport-evidence.cjs');
const {serviceDateEvidence}=require('./transport-date-evidence.cjs');
const {isUsableResourceReceipt}=require('./resource-business-evidence.cjs');
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const clean=(x,max=160)=>typeof x==='string'?x.replace(/[\r\n\u0000-\u001f<>]/g,' ').trim().slice(0,max):'';
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,24);
const escaped=x=>String(x).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const clock=x=>typeof x==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x)?x:null;
const minute=x=>clock(x)?Number(x.slice(0,2))*60+Number(x.slice(3)):null;
const sameCity=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.trim().replace(/市$/,'')===b.trim().replace(/市$/,'');
const cityBase=x=>String(x||'').trim().replace(/市$/,'');
const cityIn=(text,city)=>String(text).includes(cityBase(city));
const META=['kind','legId','signature','tripId','conditionRevision','fromCity','toCity','departureDateExact'];
function legTarget(journeyTask){
 const j=journeyTask,l=j?.leg,t=j?.target;
 if(!object(j)||!['transport_leg','transport'].includes(j.kind)||!object(l)||!object(t)||typeof j.tripId!=='string'||!j.tripId||!Number.isSafeInteger(j.conditionRevision)||j.conditionRevision<0||typeof j.legId!=='string'||j.legId!==l.id||typeof j.signature!=='string'||!j.signature||j.signature!==l.signature||l.source!=='user_constraint'||!exactDate(l.dateExact)||!sameCity(l.from,t.fromCity)||!sameCity(l.to,t.toCity)||t.departureDateExact!==l.dateExact||sameCity(l.from,l.to))return null;
 return {kind:'transport_leg',legId:j.legId,signature:j.signature,tripId:j.tripId,conditionRevision:j.conditionRevision,fromCity:l.from,toCity:l.to,departureDateExact:l.dateExact};
}
function safeLink(value){
 if(typeof value!=='string'||value.length>4096||/[\s<>]/.test(value))return false;
 try{const u=new URL(value),h=u.hostname.toLowerCase();return /^https?:$/.test(u.protocol)&&!u.username&&!u.password&&h!=='localhost'&&!h.endsWith('.localhost')&&!h.includes(':')&&!/^127\.|^10\.|^192\.168\.|^169\.254\.|^0\./.test(h)&&!/^172\.(?:1[6-9]|2\d|3[01])\./.test(h)&&![...u.searchParams.keys()].some(k=>/scope.?token|task.?context|api.?key|auth|secret|password|cookie/i.test(k));}catch{return false;}
}
function entries(payload){
 const text=typeof payload.markdown==='string'&&payload.markdown.trim()?payload.markdown:String(payload.summary||''),rows=[];
 for(const m of text.matchAll(/(?<!!)\[((?:\\.|[^\]\\])*)\]\(\s*(?:<([^>\s]+)>|([^\s)]+))(?:(?:\s+"[^"]*")|(?:\s+'[^']*'))?\s*\)/g)){
  const quote=m[1].replace(/\\([\\`*{}\[\]()#+\-.!_>])/g,'$1'),link=m[2]||m[3];if(quote.length<=2000&&safeLink(link))rows.push({quote,link});
 }return rows;
}
function priceIn(text,price){const n=String(price).replace('.','\\.')+(Number.isInteger(price)?'(?:\\.0+)?':'0*');return new RegExp('(?:[¥￥]\\s*'+n+'(?![0-9.])|(?:^|[^0-9.])'+n+'\\s*(?:元|块|CNY|人民币))').test(text);}
function modeOf(code,quote){if(/^[GDKTZCYLS]\d{1,5}$/i.test(code))return 'rail';if(/^[A-Z0-9]{2}\d{3,4}$/i.test(code))return 'air';if(/包车|大巴|客运|巴士|公路|自驾/.test(quote))return 'road';if(/高铁|动车|火车|铁路|普速/.test(quote))return 'rail';if(/航空|航班|飞机|机票/.test(quote))return 'air';return null;}
function modesOf(text){return [['rail',/高铁|动车|火车|铁路|普速/],['air',/航空|航班|飞机|机票/],['road',/包车|大巴|客运|巴士|公路|自驾/]].filter(([,pattern])=>pattern.test(text||'')).map(([mode])=>mode);}
function datedTime(quote,time,kind){
 const date='(\\d{4})[年/-](\\d{1,2})[月/-](\\d{1,2})(?:日|号)?',word=kind==='arrival'?'到达|抵达|落地|到站':'出发|发车|起飞|发站';
 const patterns=[new RegExp(date+'\\s*'+escaped(time)+'\\s*(?:'+word+')'),new RegExp('(?:'+word+')\\s*'+date+'\\s*'+escaped(time))];
 // A date immediately preceding the departure clock in a displayed time
 // range is explicit supplier text, not an inferred same-day arrival.
 if(kind==='departure')patterns.push(new RegExp(date+'\\s*'+escaped(time)+'(?=\\s*(?:[—–~～-]|至))'));
 for(const pattern of patterns){const m=pattern.exec(quote);if(m){const value=m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0');if(exactDate(value))return value;}}return null;
}
function unitOf(quote,mode){const vehicle=/(?:整车|每车|车\/趟|元\/车)/.test(quote),person=/每人|单人|人均|元\/人|每位/.test(quote),ticket=/成人票|每张|元\/张/.test(quote);if(vehicle&&(person||ticket))return null;if(vehicle)return 'vehicle_trip';if(person)return 'per_person_trip';if(ticket)return 'per_ticket';if(mode==='road'&&/包车/.test(quote))return 'vehicle_trip';return null;}
function normalizeLegCandidates({journeyTask,receipts=[],modelOptions=[]}={}){
 const target=legTarget(journeyTask),options=[],rejections=[],pendingChecks=[];
 if(!target)return {options,rejections:['本段交通任务绑定或明确日期无效，未采用任何模型候选。'],pendingChecks:['需要用户明确本段起终城市及实际出发年月日。']};
 const leg=journeyTask.leg,eligible=receipts.filter(row=>{const p=row?.payload||row;return p?.ok===true&&isUsableResourceReceipt(p,{queryKind:p.queryKind||'transport_leg'})&&object(p.resourceTarget)&&META.every(k=>p.resourceTarget[k]===target[k])&&typeof(row.receiptId||p.receiptId)==='string';});
 if(!eligible.length)pendingChecks.push('本段没有同legId、signature、行程和条件版本的成功供应方回执，不能采用无来源班次。');
 const requested=modesOf(leg.mode),excluded=modesOf((leg.hardConditions?.leg_excludedModes||[]).join(' ')),seen=new Set();
 for(const raw of Array.isArray(modelOptions)?modelOptions.slice(0,30):[]){
  if(options.length>=3)break;
  const code=clean(raw?.train||raw?.serviceCode||raw?.name,80),rawName=clean(raw?.name||code,100),name=/已购票|已出票|已订|已预约|预约成功|已确认|保证|锁定/.test(rawName)?code+'参考方案':rawName,depart=clock(raw?.depart),arrive=clock(raw?.arrive),price=raw?.price,link=raw?.link;
  if(!object(raw)||raw.outbound||raw.return||!code||!depart||!arrive||typeof price!=='number'||!Number.isFinite(price)||price<0||!Number.isSafeInteger(Math.round(price*100))||Math.abs(price*100-Math.round(price*100))>1e-7||!safeLink(link)){rejections.push('候选不是完整的单腿班次、时刻、数值报价和安全原链接，未采用。');continue;}
  if(raw.from&&!cityIn(raw.from,leg.from)||raw.to&&!cityIn(raw.to,leg.to)){rejections.push('候选起终点与本段城市不一致，未混入其他腿。');continue;}
  let proof;
  for(const receipt of eligible){const p=receipt.payload||receipt;if(!(p.links||[]).includes(link))continue;for(const entry of entries(p)){
    if(entry.link!==link||!/^[^\n]*$/.test(entry.quote)||!new RegExp('(?:^|[^A-Za-z0-9])'+escaped(code)+'(?![A-Za-z0-9])').test(entry.quote)||!priceIn(entry.quote,price)||!entry.quote.includes(depart)||!entry.quote.includes(arrive)||depart!==arrive&&entry.quote.indexOf(depart)>entry.quote.indexOf(arrive)||/预算|示例|假设|估算|预计费用/.test(entry.quote))continue;
    const codes=[...new Set(entry.quote.match(/\b[A-Z]{1,3}\d{1,5}\b/g)||[])].filter(x=>!/^CNY\d/.test(x));if(codes.some(x=>x!==code))continue;
    if(depart===arrive&&(entry.quote.match(new RegExp(escaped(depart),'g'))||[]).length<2)continue;
    // A task-bound search may return unrelated hits. The excerpt itself must
    // prove ordered endpoints; request cities are never a substitute for them.
    // Allow a short station/airport suffix, not arbitrary text spanning a
    // different route, date, fare, stopover or explanation.
    if(!hasOrderedEndpoints(entry.quote,leg.from,leg.to))continue;
    const dates=serviceDateEvidence(entry.quote,{depart,arrive,departureDateExact:leg.dateExact});if(!dates.valid)continue;
    const {providerDepartureDateExact,arrivalDateExact}=dates;
    proof={receiptId:receipt.receiptId||p.receiptId,quote:entry.quote,link,providerDepartureDateExact,arrivalDateExact};break;
  }if(proof)break;}
  if(!proof){rejections.push('班次、时刻、报价与对应链接未在同一成功回执的同条原文中匹配，未采用。');continue;}
  const mode=modeOf(code,proof.quote);if(excluded.includes(mode)||requested.length&&!requested.includes(mode)){rejections.push('供应方候选方式不符合本段已表达的交通偏好或排除项，未采用。');continue;}
  const unit=unitOf(proof.quote,mode),from=raw.from&&proof.quote.includes(raw.from)?clean(raw.from,80):leg.from,to=raw.to&&proof.quote.includes(raw.to)?clean(raw.to,80):leg.to;
  const option={legId:target.legId,signature:target.signature,tripId:target.tripId,conditionRevision:target.conditionRevision,name,train:code,from,to,fromCity:leg.from,toCity:leg.to,depart,arrive,price,unit,departureDateExact:leg.dateExact,providerDepartureDateExact:proof.providerDepartureDateExact,arrivalDateExact:proof.arrivalDateExact,dateVerification:proof.providerDepartureDateExact?'provider_explicit':'query_date_only',link,mode,status:'recommendation_only',verification:'provider_reference_not_booking',groupInventoryConfirmed:false,bookingActionsPerformed:false,source:{receiptId:proof.receiptId,quote:proof.quote,resourceTarget:{...target}}};
  option.ref=digest(option);if(seen.has(option.ref))continue;seen.add(option.ref);options.push(option);
  if(!unit)pendingChecks.push('部分本段报价缺计价单位，不能当人均票价或全团总价。');
  if(!proof.providerDepartureDateExact)pendingChecks.push('本段候选适用日期未在班次原文明确；查询日期是用户要求，不等于供应方已确认适用。');
  if(!proof.arrivalDateExact)pendingChecks.push('本段实际到达日期未明确，不能按到达钟点推断同日或跨日。');
 }
 if(!options.length)pendingChecks.push('本段尚无可采用的有来源单腿候选；可补充条件重查或明确先保留未知。');
 pendingChecks.push('本段团体余量、进出站/机场手续、行李和场馆转场仍待核实；选择仅为意向，未购票。');
 return {options,rejections:[...new Set(rejections)],pendingChecks:[...new Set(pendingChecks)]};
}
function choices(entry){
 if(!object(entry)||entry.stale===true)return [];const rows=(Array.isArray(entry.options)?entry.options:[]).filter(o=>object(o)&&typeof o.ref==='string'&&o.status==='recommendation_only'&&o.source?.receiptId&&safeLink(o.link));
 const keys=new Set(rows.map(o=>JSON.stringify([o.legId,o.signature,o.tripId,o.conditionRevision])));if(keys.size!==1)return [];
 return rows.filter(o=>(!entry.legId||o.legId===entry.legId)&&(!entry.signature||o.signature===entry.signature));
}
function legChoicePrompt(entry){const rows=choices(entry);if(!rows.length)return '本段尚无可确认的有来源候选；可补充条件重查，或明确回复“本段交通待核实先出草案”。';return ['请确认本段交通意向',...rows.map((o,i)=>`${i+1}．${clean(o.name)}｜${o.from}→${o.to}｜${o.depart}—${o.arrive}｜参考${o.price}元（${o.unit||'计价单位待核实'}）\n到达日期：${o.arrivalDateExact||'待核实'}；链接：${o.link}`),'回复序号或完整方案名；可明确回复“本段交通待核实先出草案”。候选没有默认选中，选择不等于购票或确认团体余量。'].join('\n');}
function handleLegChoice(entry,message){
 const text=typeof message==='string'?message.trim().replace(/[。！!]+$/,''):'';const rows=choices(entry),ask=()=>({handled:true,reply:legChoicePrompt(entry),questions:['请明确选择本段方案序号或完整名称，或明确交通待核实。']});
 if(/不要|别选|不(?:选|坐|乘|用|确认|采用|是)|拒绝|取消|暂不选/.test(text))return {handled:true,reply:'本段尚未确认或更换交通意向。',questions:['请明确希望采用的方案或需要修改的条件。']};
 if(/^(?:本段|这段)?交通待核实[，,\s]*先出草案$/.test(text))return {handled:true,deferred:true,reply:'本段交通保留待核实，不带入未确认班次或报价。'};
 const match=/^(?:(?:选择|选|采用|确认|就选|就用|方案)\s*)?(?:第\s*)?([0-9]+|[一二三四五六七八九十])\s*(?:号|个|项|方案)?$/.exec(text);let selected;
 if(match){const n={一:1,二:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10}[match[1]]||Number(match[1]);selected=rows[n-1];if(!selected)return ask();}
 else if(/^(?:确认|确定|好的|可以|就这个|确认方案)$/.test(text)){if(rows.length!==1)return ask();selected=rows[0];}
 else{const name=text.replace(/^(?:选择|选|采用|确认|就选|就用)\s*/,'');const found=rows.filter(o=>o.name===name);if(found.length===1)selected=found[0];else if(/日期|预算|人数|目的地|出发地|返校|修改|改成|改为|改到|换一批|重新查|重查|交通方式/.test(text))return {handled:false,reply:''};else return ask();}
 return {handled:true,selected,reply:`已记录本段“${selected.name}”交通意向，来源票价、实际适用日期、团体余量和跨腿衔接仍须核实；未购票。`};
}
function reviewLegConnections(entries=[]){
 const rows=Array.isArray(entries)?entries:[],conflicts=[],pendingChecks=[];
 for(let i=0;i<rows.length;i++){const entry=rows[i],selected=entry?.selected;
  if(!selected){pendingChecks.push(`第${i+1}段交通尚未选定或明确待核实，不能认定整程交通可行。`);continue;}
  if(entry.signature&&selected.signature!==entry.signature){pendingChecks.push(`第${i+1}段选择已不对应当前条件，旧方案未作为整程依据。`);continue;}
  if(!exactDate(selected.arrivalDateExact))pendingChecks.push(`第${i+1}段实际到达日期未知，未推断为出发当天或次日。`);
  if(i+1<rows.length){const next=rows[i+1]?.selected;if(!next)continue;if(!sameCity(selected.toCity,next.fromCity)){conflicts.push(`第${i+1}段终城与下一段出发城不一致。`);continue;}
   if(!exactDate(selected.arrivalDateExact)||!exactDate(next.departureDateExact)||minute(selected.arrive)===null||minute(next.depart)===null)pendingChecks.push(`第${i+1}与${i+2}段日期先后或转场仍待核实。`);
   else if(selected.arrivalDateExact>next.departureDateExact||selected.arrivalDateExact===next.departureDateExact&&minute(selected.arrive)>minute(next.depart))conflicts.push(`第${i+1}段到达晚于下一段出发，不能同时采用。`);
   else pendingChecks.push(`第${i+1}与${i+2}段的进出站、转场及手续耗时未核实，未填默认缓冲分钟。`);
  }
 }
 pendingChecks.push('逐腿参考班次仍缺团体余量、进出站与实际接驳核实，不能据此保证整程可行。');
 return {conflicts:[...new Set(conflicts)],pendingChecks:[...new Set(pendingChecks)],verification:conflicts.length?'conflict':'pending'};
}
module.exports={legTarget,normalizeLegCandidates,handleLegChoice,legChoicePrompt,reviewLegConnections};
