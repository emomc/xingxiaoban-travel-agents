'use strict';
const {dayCount}=require('./duration-calendar.cjs');

// Calendar dates are kept separate by what happens on them. No clock, current
// year, journey duration, or supplier guess is used to resolve a user's date.
const DAY=86400000;
const DATE_FIELDS={activity:'activityStartDate',return:'returnDate'};
const EXACT_FIELDS={activityStartDate:'activityStartDateExact',returnDate:'returnDateExact'};
const LABELS={activityStartDate:'第一研学日',returnDate:'实际返程出发日',arrivalAt:'抵达目的地时间',departureAt:'离开目的地时间'};
const NEG=/(?:不是|不在|不选|不要|别|取消|不再|不准备|不打算)\s*$/;
const literal=value=>String(value||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function exactDate(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
  const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value?value:null;
}
function addDays(value,n){const v=exactDate(value);if(!v||!Number.isSafeInteger(n))return null;return new Date(Date.parse(v+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);}
function dateInfo(raw){
  const full=/(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})(?:日|号)?/.exec(raw||'');
  if(full){const value=`${full[1]}-${full[2].padStart(2,'0')}-${full[3].padStart(2,'0')}`;return {exact:exactDate(value),valid:Boolean(exactDate(value)),partial:null};}
  const md=/(\d{1,2})月(\d{1,2})(?:日|号)?/.exec(raw||'');
  if(md){const month=Number(md[1]),day=Number(md[2]);return {exact:null,valid:month>=1&&month<=12&&day>=1&&day<=[31,29,31,30,31,30,31,31,30,31,30,31][month-1],partial:'year'};}
  const day=/^(?:(?:这|本|下|下下)个?月)?(\d{1,2})(?:号|日)/.exec(raw||'');
  if(day)return {exact:null,valid:Number(day[1])>=1&&Number(day[1])<=31,partial:/月/.test(day[0])?'relative':'month'};
  return {exact:null,valid:true,partial:'relative'};
}
function clockIn(raw){
  const number=value=>{if(/^\d+$/.test(value))return Number(value);const digits={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};if(value.includes('十')){const[a,b]=value.split('十');return (a?digits[a]:1)*10+(b?digits[b]:0);}return value.length===1?digits[value]:null;};
  const pattern=/(?:(上午|早上|早晨|中午|下午|傍晚|晚上|晚间|凌晨)\s*)?([0-9零〇一二两三四五六七八九十]{1,3})(?::(\d{2})|点(?:([0-9零〇一二两三四五六七八九十]{1,3})分?|半)?)/g;
  const matches=[...String(raw||'').matchAll(pattern)].filter(m=>!NEG.test(String(raw).slice(Math.max(0,m.index-10),m.index)));
  if(!matches.length)return null;
  if(matches.length>1&&/或者|还是|或/.test(raw)&&!/改成|改为|更正|而是/.test(raw))return {valid:true,ambiguous:true,minute:null};
  const m=/改成|改为|更正|而是/.test(raw)?matches.at(-1):matches[0];let hour=number(m[2]),minute=m[3]?Number(m[3]):m[4]?number(m[4]):/半/.test(m[0])?30:0;
  if(!Number.isInteger(hour)||!Number.isInteger(minute))return {valid:false};
  if(hour>23||minute>59)return {valid:false};
  if(hour===12&&/晚上|晚间/.test(m[1]||''))return {valid:true,ambiguous:true,minute:null,raw:m[0]};
  if(/下午|傍晚|晚上|晚间/.test(m[1]||'')&&hour<12)hour+=12;
  if(/凌晨/.test(m[1]||'')&&hour===12)hour=0;
  return {valid:true,minute:hour*60+minute,raw:m[0]};
}
function contextRole(state){
  const map={activityStartDate:'activity',activityStartDateExact:'activity',returnDate:'return',returnDateExact:'return',arrivalAt:'arrival',departureAt:'leave',travelDate:'outbound',travelDateExact:'outbound'};
  const roles=[...new Set((state.awaiting?.questionSpecs||[]).map(q=>map[q.field]).filter(Boolean))];
  return roles.length===1?roles[0]:roles.length>1?'ambiguous':null;
}
function roleFor(before,after,clause,state){
  const r=state.requirements||{},activity=/第一(?:个)?(?:研学|游玩|活动)日|首个研学日|研学(?:首日|第一天|开始|起始)|(?:开始|正式开始)(?:为期[^，,。；;]{0,8})?研学|游玩开始|活动开始/;
  const home=/返校|回校|回学校|到校|返回学校/;
  const origin=literal(r.departCity),destination=literal(r.destination);
  const homeArrival=origin&&new RegExp(`(?:到达|抵达|到|返回|回)${origin}`);
  const originLeave=origin&&new RegExp(`离开${origin}`);
  const arrival=/(?:到达|抵达|抵达目的地|到站|落地)/;
  const destinationArrival=destination&&new RegExp(`到${destination}`);
  const returnStart=/返程|回程|返回出发地|离开目的地/;
  const destinationLeave=destination&&new RegExp(`离开${destination}`);
  const outward=/出发|启程|动身|去程/;
  const prefix=before.slice(-40);
  if(/(?:返程|回程)(?:的)?(?:到达|抵达|到站|落地)(?:日|日期|时间|时刻)?(?:是|为|改为|改成|更正为|[:：\s])*$/.test(prefix))return 'home';
  if(/(?:返程|回程)(?:的)?(?:出发|启程|动身)?(?:日|日期|时间|时刻)?(?:是|为|改为|改成|更正为|[:：\s])*$/.test(prefix))return 'return';
  // A date immediately followed by an event label belongs to that event; a
  // previous date's suffix must not steal the next event in a compact sentence.
  const suffix=after.replace(/^\s*(?:为|是|开始于|改成|改为|更正为|之前|以前|前|当天|的)?\s*/,'');
  if(/^.{0,15}(?:出发|启程)\s*(?:返程|回程)/.test(suffix))return 'return';
  const suffixMarkers=[];
  for(const[role,pattern]of [['home',home],['home',homeArrival],['outbound',originLeave],['activity',activity],['return',returnStart],['return',destinationLeave],['arrival',arrival],['arrival',destinationArrival],['outbound',outward]]){
    if(!pattern)continue;const m=pattern.exec(suffix.slice(0,28));if(m)suffixMarkers.push({role,index:m.index});
  }
  if(suffixMarkers.length)return suffixMarkers.sort((a,b)=>a.index-b.index)[0].role;
  const markers=[];
  for(const[role,pattern]of[['home',home],['activity',activity],['return',returnStart],['arrival',arrival],['outbound',outward]])for(const m of prefix.matchAll(new RegExp(pattern.source,'g')))markers.push({role,index:m.index});
  if(destinationLeave)for(const m of prefix.matchAll(new RegExp(destinationLeave.source,'g')))markers.push({role:'return',index:m.index});
  if(originLeave)for(const m of prefix.matchAll(new RegExp(originLeave.source,'g')))markers.push({role:'outbound',index:m.index});
  if(homeArrival)for(const m of prefix.matchAll(new RegExp(homeArrival.source,'g')))markers.push({role:'home',index:m.index});
  if(destinationArrival)for(const m of prefix.matchAll(new RegExp(destinationArrival.source,'g')))markers.push({role:'arrival',index:m.index});
  if(markers.length)return markers.sort((a,b)=>b.index-a.index)[0].role;
  if(/研学从/.test(prefix)&&/^\s*(?:开始|起)/.test(after))return 'activity';
  return contextRole(state)||'outbound';
}
function dateRoleSpans(message,state={}){
  const datePattern=/(?:\d{4}[年/-]\d{1,2}[月/-]\d{1,2}(?:日|号)?|\d{1,2}月\d{1,2}(?:日|号)?|(?:(?:这|本|下|下下)个?月)?(?<![\d第])\d{1,2}(?:号|日)(?!游)|(?:下下|下|这|本)?(?:周|星期|礼拜)(?:[一二三四五六日天]|末)|大后天|后天|明天|今天|明早|明晚|今晚|(?:下|这|本)个?月(?:底|初|中旬|下旬|上旬)?|月底|暑假|寒假|国庆|五一)/g;
  const timePattern=/^\s*(?:(?:上午|早上|早晨|中午|下午|傍晚|晚上|晚间|凌晨)\s*)?(?:[0-9零〇一二两三四五六七八九十]{1,3}(?::\d{2}|点(?:(?:[0-9零〇一二两三四五六七八九十]{1,3})分?|半)?))/;
  const rows=[],tokens=[...String(message||'').matchAll(datePattern)];
  for(const [tokenIndex,m]of tokens.entries()){
    if(/(?:研学|游玩|持续|为期|共|安排|净玩|纯玩)\s*$/.test(message.slice(Math.max(0,m.index-8),m.index))&&/^\d{1,2}日$/.test(m[0]))continue;
    const suffix=timePattern.exec(message.slice(m.index+m[0].length)),end=m.index+m[0].length+(suffix?suffix[0].length:0);
    const clauseStart=Math.max(message.lastIndexOf('，',m.index-1),message.lastIndexOf(',',m.index-1),message.lastIndexOf('；',m.index-1),message.lastIndexOf(';',m.index-1),message.lastIndexOf('。',m.index-1),message.lastIndexOf('\n',m.index-1))+1;
    const next=/[，,。；;\n]/.exec(message.slice(end)),clauseEnd=Math.min(next?end+next.index:message.length,tokens[tokenIndex+1]?.index??message.length);
    const before=message.slice(clauseStart,m.index),after=message.slice(end,clauseEnd),multiple=tokens.some(x=>x.index>=clauseStart&&x.index<m.index);
    const clause=message.slice(multiple?m.index:clauseStart,clauseEnd).trim();
    let role=roleFor(before,after,clause,state);
    if(rows.length&&/^(?:\s*)(?:而是|改成|改为|更正为|应为|是|或者|或是|还是)/.test(before)&&!/返程|回程|到达|抵达|研学开始|第一研学日|出发|启程|动身|去程/.test(before+after))role=rows.at(-1).role;
    const negated=NEG.test(before)||/^\s*(?:不|别|不要)(?:在)?(?:返程|回程|到达|抵达|开始研学)/.test(after);
    rows.push({start:m.index,end,role,raw:message.slice(m.index,end),dateRaw:m[0],clause,negated,...dateInfo(m[0])});
  }
  return rows;
}
function extractTravelDates(state,message){
  const rows=dateRoleSpans(message,state),facts={},clear=new Set(),clarifications=[],handled=new Set(),unknownFields=[];
  const addIssue=(field,raw,question,kind,keepRaw=false)=>{clarifications.push({field,raw,question,kind,keepRaw});if(!keepRaw)clear.add(field);if(EXACT_FIELDS[field])clear.add(EXACT_FIELDS[field]);};
  const localRows=[...rows];
  // A short year/month reply is only attached when there is one unambiguous
  // pending calendar field. It never borrows the server's current month/year.
  const pending=state.pendingClarifications||{},newPending=Object.keys(pending).filter(k=>EXACT_FIELDS[k]&&/date_|missing_|partial_date/.test(pending[k].kind||''));
  const otherPending=Object.keys(pending).filter(k=>['travelDate','returnBy'].includes(k)&&/partial|date|year|month/.test(pending[k].kind||''));
  const short=/^\s*((?:\d{4}年)?\d{1,2}月|\d{4}年)\s*[。！!]?\s*$/.exec(message);
  if(short&&newPending.length===1&&!otherPending.length){
    const field=newPending[0],old=pending[field].raw,role=field==='returnDate'?'return':'activity';
    let joined=null;
    if(/^\d{4}年$/.test(short[1])&&/^\d{1,2}月\d{1,2}/.test(old))joined=short[1]+old;
    else if(/月$/.test(short[1])&&/^\d{1,2}(?:日|号)/.test(old))joined=short[1]+old;
    if(joined)localRows.push({role,raw:joined,dateRaw:joined,clause:joined,negated:false,...dateInfo(joined)});
  }
  for(const[role,field]of Object.entries(DATE_FIELDS)){
    const matching=localRows.filter(x=>x.role===role),usable=matching.filter(x=>!x.negated);if(!matching.length)continue;handled.add(field);
    if(!usable.length){addIssue(field,matching[0].raw,`已撤回这个${LABELS[field]}。请说明实际日期。`,'date_retracted');continue;}
    const bad=usable.find(x=>!x.valid),unique=[...new Set(usable.map(x=>x.raw))];
    if(bad){addIssue(field,bad.raw,`“${bad.raw}”不是有效的${LABELS[field]}，请重新填写完整年月日。`,'date_invalid');continue;}
    if(unique.length>1&&!/改为|改成|更正|而是/.test(message)){addIssue(field,unique.join('、'),`${LABELS[field]}出现多个日期“${unique.join('、')}”，本次采用哪一个？`,'date_alternatives');continue;}
    const row=usable.at(-1);facts[field]=row.raw;
    if(row.exact)facts[EXACT_FIELDS[field]]=row.exact;
    else{
      const question=row.partial==='year'?`${LABELS[field]}“${row.raw}”是哪一年？请补充年份或完整年月日。`:row.partial==='month'?`${LABELS[field]}“${row.raw}”是几月几号、哪一年？请填写完整年月日。`:`请把${LABELS[field]}“${row.raw}”明确到年月日；我不会自行换算相对日期。`;
      addIssue(field,row.raw,question,row.partial==='year'?'date_missing_year':row.partial==='month'?'partial_date':'date_relative',true);
    }
    if(role==='return'&&clockIn(row.raw)){
      if(clockIn(row.raw).valid)facts.departureAt=row.clause;
      else addIssue('departureAt',row.clause,'离开时刻无效，请填写明确的离开目的地日期或时刻。','date_invalid');
    }
  }
  const arrivals=localRows.filter(x=>x.role==='arrival'&&!x.negated),arrivalValues=[...new Set(arrivals.map(x=>x.clause))];
  if(!arrivals.length&&localRows.some(x=>x.role==='arrival'&&x.negated))addIssue('arrivalAt',localRows.find(x=>x.role==='arrival'&&x.negated).clause,'已撤回这个抵达时间，请说明实际安排。','date_retracted');
  else if(arrivals.some(x=>!x.valid||clockIn(x.raw)?.valid===false))addIssue('arrivalAt',arrivals.find(x=>!x.valid||clockIn(x.raw)?.valid===false).clause,'抵达日期或时刻无效，请重新填写。','date_invalid');
  else if(arrivalValues.length>1&&!/改为|改成|更正|而是/.test(message))addIssue('arrivalAt',arrivalValues.join('、'),'出现多个抵达日期或时刻，请确认抵达目的地的安排。','date_alternatives');
  else if(arrivalValues.length)facts.arrivalAt=arrivalValues.at(-1);
  for(const clause of message.split(/[，,。；;\n]/).map(x=>x.trim()).filter(Boolean)){
    const hasDate=rows.some(x=>clause.includes(x.raw));
    const arrivalLabel=/到达|抵达|到站|落地/.test(clause)||state.requirements?.destination&&new RegExp('到'+literal(state.requirements.destination)).test(clause);
    const leaveLabel=/离开目的地|返程|回程/.test(clause)||state.requirements?.destination&&new RegExp('离开'+literal(state.requirements.destination)).test(clause);
    const clock=clockIn(clause),negated=/(?:不是|不要|取消|不再)(?:.*)(?:到达|抵达|返程|回程|离开)/.test(clause);
    if(!hasDate&&negated&&(arrivalLabel||leaveLabel)&&clock){addIssue(arrivalLabel?'arrivalAt':'departureAt',clause,'已撤回这个时间，请说明实际的抵达或离开安排。','date_retracted');continue;}
    if(!hasDate&&arrivalLabel&&clock&&!/返校|到校|回学校|回校/.test(clause)&&!negated){
      if(clock&&!clock.valid)addIssue('arrivalAt',clause,'抵达时刻无效，请填写明确的抵达目的地日期或时刻。','date_invalid');
      else if(clock.ambiguous)addIssue('arrivalAt',clause,'抵达时刻还不能唯一确定，请填写明确的日期和24小时制时刻。','date_alternatives');
      else facts.arrivalAt=clause;
    }
    if(!hasDate&&leaveLabel&&clock&&!negated){
      if(clock&&!clock.valid)addIssue('departureAt',clause,'离开时刻无效，请填写明确的离开目的地日期或时刻。','date_invalid');
      else if(clock.ambiguous)addIssue('departureAt',clause,'离开时刻还不能唯一确定，请填写明确的日期和24小时制时刻。','date_alternatives');
      else facts.departureAt=clause;
    }
    for(const[field,label]of[['activityStartDate',/第一(?:个)?研学日|研学开始|研学首日/],['returnDate',/返程日期|回程日期|实际返程/],['arrivalAt',/抵达时间|到达时间/],['departureAt',/离开时间|返程时刻/]]){
      if(label.test(clause)&&/未定|没定|不确定|不知道|取消|清空/.test(clause)&&!handled.has(field)){clear.add(field);unknownFields.push(field);if(EXACT_FIELDS[field])clear.add(EXACT_FIELDS[field]);}
    }
  }
  return {facts,clearFields:[...clear].filter(k=>facts[k]===undefined),clarifications,unknownFields,consumedSpans:rows.filter(x=>x.role!=='outbound')};
}
function validateTravelWindow(r){
  const from=exactDate(r.travelDateExact),explicitTo=exactDate(r.returnDateExact),activity=exactDate(r.activityStartDateExact),days=dayCount(r)||null;
  const derivedTo=from&&days&&r.travelTimeIncluded===true?addDays(from,days-1):null;
  const arrivalFull=typeof r.arrivalAt==='string'?dateInfo(r.arrivalAt):null,leaveFull=typeof r.departureAt==='string'?dateInfo(r.departureAt):null;
  const to=explicitTo||(r.travelTimeIncluded===true?leaveFull?.exact:null)||derivedTo,activityEnd=activity&&days&&r.travelTimeIncluded===false?addDays(activity,days-1):null;
  const conflicts=[],missing=[];
  const conflict=(field,message)=>conflicts.push({field,message,question:message+' 请确认实际日期、天数或往返口径。'});
  for(const[field,label]of [['travelDateExact','去程出发日'],['returnDateExact','实际返程出发日'],['activityStartDateExact','第一研学日']])if(r[field]&&!exactDate(r[field]))conflict(field.replace(/Exact$/,''),`${label}“${String(r[field])}”不是合法的完整年月日。`);
  if(!from)missing.push('travelDateExact');if(!to)missing.push('returnDateExact');
  if(r.travelTimeIncluded===false&&!activity)missing.push('activityStartDateExact');
  if(from&&explicitTo&&explicitTo<from)conflict('returnDate','实际返程出发日早于去程出发日。');
  if(r.travelTimeIncluded===true&&to&&derivedTo&&to>derivedTo)conflict('returnDate',`按含往返${r.tripDays}天及${from}出发，行程末日为${derivedTo}，明确返程出发${to}已超出全程。`);
  if(from&&activity&&activity<from)conflict('activityStartDate','第一研学日早于实际去程出发日。');
  if(to&&activity&&activity>to)conflict('activityStartDate','第一研学日晚于实际返程出发日。');
  if(to&&activityEnd&&activityEnd>to)conflict('returnDate',`净研学${r.tripDays}天从${activity}开始，应覆盖至${activityEnd}，但明确返程${to}更早。`);
  if(arrivalFull?.exact&&from&&arrivalFull.exact<from)conflict('arrivalAt','明确抵达日期早于去程出发日期。');
  if(arrivalFull?.exact&&activity&&arrivalFull.exact>activity)conflict('activityStartDate','第一研学日早于明确抵达目的地日期。');
  if(leaveFull?.exact&&to&&leaveFull.exact!==to)conflict('departureAt','明确离开日期与实际返程出发日不一致。');
  if(leaveFull?.exact&&activityEnd&&leaveFull.exact<activityEnd)conflict('departureAt','明确离开目的地日期早于净研学最后一天。');
  if(arrivalFull?.exact&&leaveFull?.exact&&arrivalFull.exact===leaveFull.exact){const a=clockIn(r.arrivalAt),d=clockIn(r.departureAt);if(a?.valid&&d?.valid&&!a.ambiguous&&!d.ambiguous&&a.minute>d.minute)conflict('departureAt','同一天的明确离开时刻早于抵达时刻。');}
  return {ok:conflicts.length===0,conflicts,missing,window:{from,to,activityStart:activity,activityEnd}};
}
function transportWindow(r){const checked=validateTravelWindow(r);return checked.ok&&checked.window.from&&checked.window.to?{from:checked.window.from,to:checked.window.to}:null;}
module.exports={extractTravelDates,validateTravelWindow,transportWindow,dateRoleSpans,exactDate,addDays};
