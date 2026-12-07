'use strict';
// Compare explicit local calendar dates and clock times only. No current date,
// day-index calendar expansion, transport-date inference or state mutation.
const LABELS={arrival:'抵达目的地',departure:'离开目的地'};
const DATE=/(?<!\d)(\d{4})(?:年(\d{1,2})月(\d{1,2})(?:日|号)?|[-/](\d{1,2})[-/](\d{1,2}))(?!\d)/g;
const QUALIFIER='凌晨|早上|清晨|上午|中午|下午|傍晚|晚上|夜间|夜里|午夜';
const NUMBER='[0-9零〇一二两三四五六七八九十]{1,3}';
const ACTION={arrival:/抵达|到达|到站|落地|抵港|到目的地/,departure:/离开|离境|离港|返程|回程/};
const OTHER=/早餐|午餐|晚餐|开门|开放|闭馆|集合|参观|讲座|课程|出发|启程|动身|返校|到校|离开|返程|回程|抵达|到达|落地/;
function exactDate(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
  const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value?value:null;
}
function datesIn(raw){return [...raw.matchAll(DATE)].map(m=>{const date=`${m[1]}-${(m[2]||m[4]).padStart(2,'0')}-${(m[3]||m[5]).padStart(2,'0')}`;return {raw:m[0],date,valid:Boolean(exactDate(date))};});}
function number(raw){
  if(/^\d+$/.test(raw))return Number(raw);const digits={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
  if(raw in digits)return digits[raw];const m=/^([一二两三四五]?)[十]([零一二两三四五六七八九]?)$/.exec(raw);return m?(m[1]?digits[m[1]]:1)*10+(m[2]?digits[m[2]]:0):null;
}
function clock(qualifier,hour,minute){
  if(!Number.isInteger(hour)||!Number.isInteger(minute)||hour<0||hour>23||minute<0||minute>59)return {status:'invalid',reason:'时刻不是有效的24小时制钟点。'};
  if(/下午/.test(qualifier)){if(hour===0)return {status:'invalid',reason:'下午与零点的表述冲突，请用24小时制确认。'};if(hour<12)hour+=12;}
  else if(/傍晚|晚上|夜间|夜里/.test(qualifier)){
    if(hour===12||hour>0&&hour<5)return {status:'pending',reason:'晚间十二点或凌晨钟点存在跨日歧义，请写明对应年月日和24小时制时刻。'};
    if(hour>0&&hour<12)hour+=12;
  }else if(/中午/.test(qualifier)){if(hour===1||hour===2)hour+=12;else if(hour!==11&&hour!==12)return {status:'invalid',reason:'中午与该钟点表述冲突，请确认24小时制时刻。'};}
  else if(/上午|早上|清晨/.test(qualifier)&&hour>=12)return {status:'invalid',reason:'上午与该24小时制钟点表述冲突，请确认。'};
  else if(/凌晨/.test(qualifier)){if(hour===12)hour=0;else if(hour>6)return {status:'invalid',reason:'凌晨与该钟点表述冲突，请确认。'};}
  else if(/午夜/.test(qualifier)&&hour!==0)return {status:'pending',reason:'午夜的所属日期仍有歧义，请明确年月日和00:00。'};
  return {status:'resolved',minutes:hour*60+minute,time:String(hour).padStart(2,'0')+':'+String(minute).padStart(2,'0')};
}
function clocksIn(raw){
  const found=[];
  for(const m of raw.matchAll(new RegExp(`(?:(${QUALIFIER})\\s*)?(?<!\\d)(\\d{1,2})[:：](\\d{2})(?:[:：](\\d{2}))?(?!\\d)`,'g'))){
    const parsed=m[4]&&Number(m[4])!==0?{status:'pending',reason:'请把此边界明确到可比较的分钟时刻，不自动舍入秒数。'}:clock(m[1]||'',Number(m[2]),Number(m[3]));found.push({...parsed,raw:m[0]});
  }
  for(const m of raw.matchAll(new RegExp(`(?:(${QUALIFIER})\\s*)?(${NUMBER})(?:点|时)(?:(半|一刻|三刻)|(${NUMBER})分?)?`,'g'))){
    found.push({...clock(m[1]||'',number(m[2]),m[3]?{半:30,一刻:15,三刻:45}[m[3]]:m[4]?number(m[4]):0),raw:m[0]});
  }
  return found;
}
function parseBoundary(value,{kind='arrival'}={}){
  if(!LABELS[kind])throw new RangeError('kind must be arrival or departure');
  const raw=typeof value==='string'?value.trim():'',base={kind,raw,date:null,time:null,minutes:null,source:'explicit_user_boundary'};
  const pending=(code,reason)=>({...base,status:'pending',code,reason}),invalid=reason=>({...base,status:'invalid',code:'invalid_boundary',reason});
  if(!raw)return pending('not_provided',`${LABELS[kind]}的完整日期时刻未提供。`);
  const clauses=raw.split(/[，,。；;\n]/).map(x=>x.trim()).filter(Boolean),marked=clauses.some(x=>ACTION[kind].test(x)),candidates=[];
  let dateContext=null,unresolved=null,hadRelevant=false;
  for(const clause of clauses){
    const dates=datesIn(clause),times=clocksIn(clause),remainder=dates.length===1?clause.replace(dates[0].raw,'').replace(/抵达日期|到达日期|离开日期|返程日期|[：:\s]/g,''):clause;
    if(dates.length===1&&!times.length&&!remainder){if(!dates[0].valid)return invalid('边界中的年月日不是有效日期。');dateContext=dates[0];continue;}
    const relevant=ACTION[kind].test(clause)||!marked&&!OTHER.test(clause);
    if(!relevant)continue;hadRelevant=true;
    if(/不是|不再|取消|不要|撤回/.test(clause)){unresolved||=pending('withdrawn_boundary',`${LABELS[kind]}时刻被否定或撤回，尚不能作为活动边界。`);continue;}
    if(kind==='departure'&&ACTION.arrival.test(clause)&&!/离开|返程出发|回程出发/.test(clause)){unresolved=pending('unrelated_clock','到达钟点不能作为离开目的地钟点。');continue;}
    if(/左右|前后|大约|约莫|约(?=\s*[0-9一二两三四五六七八九十])|差不多|大概|不确定|可能|预计|点多|时多/.test(clause)){unresolved=pending('imprecise_boundary',`${LABELS[kind]}只是大致时间，未补成具体钟点。`);continue;}
    if(dates.some(x=>!x.valid))return invalid('边界中的年月日不是有效日期。');
    if(times.some(x=>x.status==='invalid'))return invalid(times.find(x=>x.status==='invalid').reason);
    if(times.some(x=>x.status==='pending')){unresolved=pending('ambiguous_clock',times.find(x=>x.status==='pending').reason);continue;}
    const uniqueDates=[...new Set(dates.map(x=>x.date))],uniqueTimes=[...new Set(times.map(x=>x.minutes))];
    if(uniqueDates.length>1||uniqueTimes.length>1){unresolved=pending('ambiguous_boundary',`${LABELS[kind]}存在多个日期或钟点，不能自动取其中一个。`);continue;}
    const date=uniqueDates[0]||dateContext?.date;
    if(!date){unresolved=pending('missing_full_date',`${LABELS[kind]}缺少明确的完整年月日；未沿用出发日、当前年月或总天数推算。`);continue;}
    if(!times.length){unresolved=pending('missing_clock',`${LABELS[kind]}没有明确到钟点；“上午、下午、半天”等未自动换成时刻。`);continue;}
    candidates.push({date,time:times[0].time,minutes:times[0].minutes});
  }
  const unique=[...new Map(candidates.map(x=>[x.date+'T'+x.time,x])).values()];
  if(unique.length>1)return pending('ambiguous_boundary',`${LABELS[kind]}存在多个明确时间，请先确认采用哪一个。`);
  if(unresolved&&unresolved.code!=='withdrawn_boundary')return unresolved;
  if(unique.length===1)return {...base,...unique[0],status:'resolved',code:'explicit_boundary',reason:'仅按用户明确的完整年月日和钟点核对。'};
  return unresolved||pending(hadRelevant?'missing_full_datetime':'unrelated_clock',hadRelevant?`${LABELS[kind]}的完整日期或具体钟点仍待明确。`:'原话中的其他活动、出发或用餐时刻未当作目的地边界。');
}
const minute=raw=>{const m=/^(\d{1,2}):(\d{2})$/.exec(typeof raw==='string'?raw:'');return m&&Number(m[1])<24&&Number(m[2])<60?Number(m[1])*60+Number(m[2]):null;};
const stamp=(date,minutes)=>Date.parse(date+'T00:00:00Z')+minutes*60000;
function dayDate(day){const raw=typeof day.date==='string'?day.date:typeof day.day==='string'?day.day:'';const matches=datesIn(raw);return matches.length===1&&matches[0].raw===raw.trim()&&matches[0].valid?matches[0].date:null;}
function checkEventWindows(requirements={},days=[],{recommendedTransport=null}={}){
  const boundaries={arrival:parseBoundary(requirements.arrivalAt,{kind:'arrival'}),departure:parseBoundary(requirements.departureAt,{kind:'departure'})},conflicts=[],pending=[],violations=[];
  const issue=(code,field,message,extra={})=>{violations.push({code,field,message,...extra});conflicts.push(message);};
  for(const[kind,b]of Object.entries(boundaries))if(b.status!=='resolved'&&b.code!=='not_provided')pending.push(b.reason);
  const arrival=boundaries.arrival.status==='resolved'?boundaries.arrival:null,departure=boundaries.departure.status==='resolved'?boundaries.departure:null;
  if(arrival&&departure&&stamp(arrival.date,arrival.minutes)>stamp(departure.date,departure.minutes))issue('boundary_order_conflict','departureAt','明确离开目的地时间早于抵达时间，请先更正这两个边界。');
  const t=recommendedTransport;
  if(t?.outbound?.arrive&&!exactDate(t.outbound.arrivalDate))pending.push('参考去程仅有抵达钟点，缺明确抵达年月日；未从出发日或总天数补齐。');
  if(t?.return?.depart&&!exactDate(t.return.departureDate))pending.push('参考返程仅有离开钟点，缺明确离开年月日；未从总天数推定返程日期。');
  if(!arrival&&!departure)return {boundaries,conflicts:[...new Set(conflicts)],pendingChecks:[...new Set(pending)],violations};
  for(const day of Array.isArray(days)?days:[])for(const[index,event]of (Array.isArray(day.events)?day.events:[]).entries()){
    const basicRoutine=/^(?:meal|rest|sleep)$/.test(event?.kind||'')&&/^(?:早餐|午餐|晚餐|早饭|午饭|晚饭|午休|休息|睡眠)(?:$|[（(])/.test(event?.name||'');
    const transport=/^(?:transport|traffic|move)$/.test(event?.kind||'')&&/去程|返程|回程|交通|接驳|乘|车站|机场|航班|铁路|火车|途中/.test(event?.name||'');
    if(basicRoutine||transport)continue;
    const date=dayDate(day),name=typeof event?.name==='string'?event.name:'活动',extra={day:day.day,date,eventIndex:index,eventName:name};
    if(!date){pending.push(`第${day.day||'?'}天“${name}”没有明确年月日，未按天数序号推日期核对。`);continue;}
    const start=minute(event.start),end=minute(event.end),endDate=event.endDate?exactDate(event.endDate):date;
    const unknownOvernight=start!==null&&end!==null&&end<start&&!event.endDate;
    if(unknownOvernight)pending.push(`${date}“${name}”的跨午夜结束日期未明确，未擅自补到次日。`);
    const startAt=start!==null?stamp(date,start):null,endAt=end!==null&&endDate&&!unknownOvernight?stamp(endDate,end):null;
    if(start===null||end===null)pending.push(`${date}“${name}”的活动起止钟点仍待核实。`);
    if(event.endDate&&!endDate)pending.push(`${date}“${name}”的结束日期无效，未用于窗口核对。`);
    if(arrival&&(date<arrival.date||startAt!==null&&startAt<stamp(arrival.date,arrival.minutes)||startAt===null&&endAt!==null&&endAt<stamp(arrival.date,arrival.minutes)))issue('activity_before_arrival','arrivalAt',`${date}“${name}”早于明确抵达边界${arrival.date} ${arrival.time}，需要调整活动时段。`,extra);
    if(departure&&(date>departure.date||startAt!==null&&startAt>stamp(departure.date,departure.minutes)||endAt!==null&&endAt>stamp(departure.date,departure.minutes)))issue('activity_after_departure','departureAt',`${date}“${name}”晚于明确离开边界${departure.date} ${departure.time}，需要调整活动时段。`,extra);
  }
  return {boundaries,conflicts:[...new Set(conflicts)],pendingChecks:[...new Set(pending)],violations};
}
module.exports={parseBoundary,checkEventWindows,clocksIn};
