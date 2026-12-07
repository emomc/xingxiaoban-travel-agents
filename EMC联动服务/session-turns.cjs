'use strict';
// Only the caller's current user message creates user_constraint provenance.
// This module does not inspect model flags, book anything, or mutate state.
const {createHash}=require('node:crypto');
const {numberValue}=require('./requirements.cjs');
const {normalizeSessions}=require('./fixed-sessions.cjs');
const ACTIVITY=/讲座|课程|演出|工作坊|研学场次|固定场次|预约场次|实践课|实验课|手工课|场次/;
const FULL_DATE=/(?<!\d)(\d{4})(?:年(\d{1,2})月(\d{1,2})(?:日|号|(?!\d))|[-/](\d{1,2})[-/](\d{1,2})(?!\d))/g;
const CLOCK=/(?:(上午|下午|中午|早上|晚上|傍晚|凌晨)\s*)?(\d{1,2}[:：]\d{2}|[0-9零〇一二两三四五六七八九十]{1,3}(?:点|时)(?:半|[0-9零〇一二两三四五六七八九十]{1,3}分?)?)/g;
const CHANGE=/改到|改为|改成|更正为|更正|调整到|调整为|换到/;
const clone=value=>JSON.parse(JSON.stringify(value));
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,16);
const text=value=>typeof value==='string'?value:'';
function availabilityStatement(raw){
 return typeof raw==='string'&&/未核实|待核实|尚未确认|待确认|未知|不保证|未确认|还没确认|没有确认/.test(raw)&&/预约|开放|接待|名额|课程|场次/.test(raw)&&!/参加|安排|报名|锁定|指定|取消|更正|改到|改为|改成/.test(raw);
}
function sessionCopy(row){
  const out={};for(const key of ['id','venue','date','day','start','end','endDate','required','description','raw','bookingClaim'])if(['string','number','boolean'].includes(typeof row?.[key]))out[key]=row[key];
  out.rawHistory=Array.isArray(row?.rawHistory)?row.rawHistory.filter(x=>typeof x==='string'):row?.raw?[text(row.raw)]:[];return {...out,source:'user_constraint',providerConfirmation:'unknown'};
}
function validDate(raw){const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(raw||'');if(!m)return false;const d=new Date(raw+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===raw;}
function clockValue(token,inherited=''){
  const raw=token[2],qualifier=token[1]||inherited;let hour,minute;
  if(raw.includes(':')||raw.includes('：'))[hour,minute]=raw.split(/[:：]/).map(Number);
  else {const m=/^([0-9零〇一二两三四五六七八九十]+)(?:点|时)(半|[0-9零〇一二两三四五六七八九十]+分?)?$/.exec(raw);hour=numberValue(m[1]);minute=m[2]==='半'?30:m[2]?numberValue(m[2].replace(/分$/,'')):0;}
  if(!Number.isInteger(hour)||!Number.isInteger(minute)||hour>23||minute>59||hour<0||minute<0)return {invalid:true,raw:token[0]};
  if(/下午|傍晚|晚上/.test(qualifier)){if(hour===0)return {invalid:true,raw:token[0]};if(/晚上/.test(qualifier)&&(hour===12||hour>0&&hour<5))return {ambiguous:true,raw:token[0]};if(hour>0&&hour<12)hour+=12;}
  if(/上午|早上/.test(qualifier)&&hour>=12)return {invalid:true,raw:token[0]};
  if(/中午/.test(qualifier)&&hour===1)hour=13;
  if(/凌晨/.test(qualifier)){if(hour===12)hour=0;else if(hour>6)return {invalid:true,raw:token[0]};}
  return {value:String(hour).padStart(2,'0')+':'+String(minute).padStart(2,'0'),minutes:hour*60+minute,raw:token[0],qualifier};
}
function parseFields(raw,known,{bareVenue=false}={}){
  const fields={},evidence={},ambiguous=[],invalid=[];
  if(/预计|大约|差不多|左右|前后|约(?=\s*\d{1,2}[:：点])/.test(raw))ambiguous.push('time');
  const matches=known.filter(name=>raw.includes(name)).sort((a,b)=>b.length-a.length),venues=matches.filter(name=>!matches.some(other=>other!==name&&other.includes(name)));
  if(venues.length===1){fields.venue=venues[0];evidence.venue=venues[0];}else if(venues.length>1)ambiguous.push('venue');
  if(!venues.length){
    const m=/在\s*[「“"]?([^，,。；;：:<>]{1,80}?)[」”"]?\s*(?:参加|听|观看|报名|上课)/.exec(raw);
    if(m&&!/第[0-9一二两三四五六七八九十]+天|\d[:：]|\d{4}年/.test(m[1])){fields.venue=m[1].trim();evidence.venue=m[1];}
    else {
      const labelled=raw.split(/[，,]/).map(part=>/^(?:在|场馆(?:是|为)?[：:]?|地点(?:是|为)?[：:]?)\s*[「“"]?([^<>，,。；;：:]{1,80}?)[」”"]?$/.exec(part.trim())).filter(Boolean).map(match=>match[1].trim());
      if(labelled.length===1&&!/参加|取消|出发|抵达|返校|午餐|晚餐|早餐|开放|开馆|第.+天|\d{4}年|\d{1,2}月\d{1,2}[日号]/.test(labelled[0])){fields.venue=labelled[0];evidence.venue=labelled[0];}
      else if(labelled.length>1)ambiguous.push('venue');
      else if(bareVenue&&raw.trim().length>=2&&raw.trim().length<=100&&!/日期|时间|开始|结束|第.+天|\d[:：]|\d{4}年|参加|取消|改为|改到|继续|不知道|随便|未定|上午|下午|往返|预算|人数|出发|返校|[<>\n]/.test(raw)){fields.venue=raw.trim();evidence.venue=raw.trim();}
    }
  }
  const dates=[...raw.matchAll(FULL_DATE)].map(m=>({value:`${m[1]}-${(m[2]||m[4]).padStart(2,'0')}-${(m[3]||m[5]).padStart(2,'0')}`,raw:m[0],index:m.index})),times=[...raw.matchAll(CLOCK)],ranges=[];
  for(let i=0;i<times.length-1;i++){
    const a=times[i],b=times[i+1],between=raw.slice(a.index+a[0].length,b.index),betweenDates=dates.filter(d=>d.index>a.index&&d.index<b.index);
    const connector=betweenDates.reduce((value,d)=>value.replace(d.raw,''),between).trim();
    if(!/^[-—–－~～至到\s]+$/.test(connector))continue;
    const start=clockValue(a),end=clockValue(b,a[1]||'');if(start.invalid||end.invalid)invalid.push('time');else if(start.ambiguous||end.ambiguous)ambiguous.push('time');else ranges.push({start:start.value,end:end.value,raw:raw.slice(a.index,b.index+b[0].length),startRaw:a[0],endRaw:b[0],crossDates:betweenDates});i++;
  }
  const uniqueRanges=[...new Map(ranges.map(r=>[r.start+'|'+r.end,r])).values()];
  if(uniqueRanges.length===1){const range=uniqueRanges[0];fields.start=range.start;fields.end=range.end;evidence.start=range.startRaw;evidence.end=range.endRaw;}
  else if(uniqueRanges.length>1)ambiguous.push('time');
  else if(times.length===1){const value=clockValue(times[0]);if(value.invalid)invalid.push('time');else if(value.ambiguous)ambiguous.push('time');else if(/结束|散场|下课/.test(raw)){fields.end=value.value;evidence.end=times[0][0];}else{fields.start=value.value;evidence.start=times[0][0];}}
  const cross=dates.length===2&&uniqueRanges.length===1&&uniqueRanges[0].crossDates.length===1&&dates[0].index<times[0]?.index;
  if(cross){fields.date=dates[0].value;fields.endDate=dates[1].value;evidence.date=dates[0].raw;evidence.endDate=dates[1].raw;}
  else {const unique=[...new Set(dates.map(x=>x.value))];if(unique.length===1){fields.date=unique[0];evidence.date=dates[0].raw;}else if(unique.length>1)ambiguous.push('date');}
  if(dates.some(d=>!validDate(d.value)))invalid.push('date');
  const days=[...raw.matchAll(/第\s*([0-9零〇一二两三四五六七八九十百]+)\s*天/g)].map(m=>({value:numberValue(m[1]),raw:m[0]})),uniqueDays=[...new Set(days.map(x=>x.value))];
  if(uniqueDays.length===1&&Number.isSafeInteger(uniqueDays[0])&&uniqueDays[0]>0){fields.day=uniqueDays[0];evidence.day=days[0].raw;}else if(uniqueDays.length>1)ambiguous.push('date');
  const description=/(?:参加|观看|报名|去听|听)(?:一场|一节|一次)?\s*([^，,。；;]{1,60})/.exec(raw),kind=ACTIVITY.exec(raw);
  if(description){const phrase=description[1].split(/必须|必选|一定要|已预约|已经预约|已经预订/)[0].trim(),activity=ACTIVITY.exec(phrase);if(activity){fields.description=phrase.slice(0,activity.index+activity[0].length);evidence.description=fields.description;}}
  if(!fields.description&&kind){fields.description=kind[0];evidence.description=kind[0];}
  if(/不必参加|无需必选|不是必选|改为可选/.test(raw)){fields.required=false;evidence.required=/(不必参加|无需必选|不是必选|改为可选)/.exec(raw)[0];}
  else if(/必须参加|必选|一定要参加|不得遗漏|不能取消/.test(raw)){fields.required=true;evidence.required=/(必须参加|必选|一定要参加|不得遗漏|不能取消)/.exec(raw)[0];}
  const claim=/(?:已经|已|我已|我们已|听说已)[^，,。；;]{0,18}(?:预约|预订|订票)[^，,。；;]{0,18}/.exec(raw);if(claim){fields.bookingClaim=claim[0];evidence.bookingClaim=claim[0];}
  const partialDate=/\d{1,2}月\d{1,2}(?:日|号)|\d{1,2}(?:日|号)|周[一二三四五六日天末]|明天|后天|下周/.exec(raw);if(partialDate&&!fields.date)evidence.partialDate=partialDate[0];
  return {fields,evidence,ambiguous:[...new Set(ambiguous)],invalid:[...new Set(invalid)],dateMention:dates.length>0||days.length>0||Boolean(partialDate)||/日期/.test(raw),timeMention:times.length>0||/时刻|时间|上午|下午|晚上|几点/.test(raw),timeEndpoint:times.length===1?/结束|散场|下课/.test(raw)?'end':/开始|开场|起始/.test(raw)?'start':null:null,partialDate:partialDate?.[0]||null};
}
// Offsets always address the original message (UTF-16, end exclusive).  Only
// adjacent, otherwise pure session fragments may join an activity clause.
// Trip-wide dates, party sizes, budgets, meals and transport are hard barriers.
function contextKind(raw,known,{bareVenue=false}={}){
  if(availabilityStatement(raw))return 'suffix';
  if(/^(?:(?:我们|我|这场(?:课程|讲座|活动)?|该场(?:课程|讲座|活动)?|场次)\s*)?(?:已经|已)(?:经)?(?:预约|预订|订票)[^，,。；;\n]*$/.test(raw))return 'suffix';
  if(/^(?:这场|该场|场次|请|一定要|我们|我|\s)*(?:必须参加|必选|一定要参加|不得遗漏|不能取消|不必参加|无需必选|不是必选|改为可选)[。!！\s]*$/.test(raw))return 'suffix';
  if(/返校|回校|出发|抵达|到达|离开|去程|返程|航班|高铁|火车|交通|乘车|午餐|早餐|晚餐|午休|睡觉|睡眠|住宿|休息|人均|预算|总人数|人数|名师生|名学生|开放|开馆|闭馆|营业/.test(raw))return null;
  const parsed=parseFields(raw,known,{bareVenue});let rest=raw;
  rest=rest.replace(FULL_DATE,'').replace(/第\s*[0-9零〇一二两三四五六七八九十百]+\s*天/g,'').replace(CLOCK,'')
    .replace(/\d{1,2}月\d{1,2}(?:日|号)|\d{1,2}(?:日|号)|\d{4}年|周[一二三四五六日天末]|明天|后天|下周/g,'');
  if(parsed.fields.venue)rest=rest.replace(parsed.fields.venue,'');
  // A standalone explicitly labelled venue can precede the participation clause.
  if(!parsed.fields.venue&&/^(?:在|场馆(?:是|为)?[：:]?|地点(?:是|为)?[：:]?)\s*[「“"]?[^<>，,。；;：:\d]{1,80}[」”"]?$/.test(rest))return 'venue';
  rest=rest.replace(/(?:开始日期|结束日期|开始时间|结束时间|起止时间|开始|结束|散场|下课|开场|起始|时间|日期|时刻|场馆|地点|那场|这一场|这场|该场|就选|采用|就是|是|为|在|从|到|至|或|和|及|的|请|预计|大约|差不多|左右|前后|约|上午|下午|中午|早上|晚上|傍晚|凌晨|[「」“”"\s：:—–－~～-])/g,'');
  if(!rest&&Object.keys(parsed.fields).length)return parsed.fields.venue?'venue':parsed.dateMention?'date':parsed.timeMention?'time':'context';
  if(!rest&&(/\d{4}年/.test(raw)||parsed.dateMention||parsed.timeMention))return parsed.dateMention?'date':'time';
  return bareVenue&&parsed.fields.venue?'venue':null;
}
function sessionSegments(message,known,pending){
  const clauses=[];for(const m of message.matchAll(/[^，,；;。\n]+/g)){
    const lead=m[0].length-m[0].trimStart().length,body=m[0].trim();if(!body)continue;
    const context=contextKind(body,known,{bareVenue:pending.length===1&&pending[0].missing?.includes('venue')});
    clauses.push({start:m.index+lead,end:m.index+lead+body.length,raw:body,kind:context||(ACTIVITY.test(body)?'activity':null)});
  }
  const out=[];let current=null,buffer=[];
  const combine=parts=>({start:parts[0].start,end:parts.at(-1).end,raw:message.slice(parts[0].start,parts.at(-1).end)});
  const flush=()=>{if(current){out.push(combine([...current,...buffer]));current=null;}else for(const row of buffer)out.push(combine([row]));buffer=[];};
  let previousEnd=0;
  for(const clause of clauses){
    if(/[；;。\n]/.test(message.slice(previousEnd,clause.start)))flush();previousEnd=clause.end;
    if(!clause.kind){flush();continue;}
    if(clause.kind==='activity'){
      if(current){out.push(combine(current));current=null;}
      current=[...buffer,clause];buffer=[];continue;
    }
    if(current&&clause.kind==='suffix'){current.push(...buffer,clause);buffer=[];continue;}
    if(current){
      const parsed=parseFields(combine(current).raw,known),f=parsed.fields;
      const supplements=clause.kind==='time'&&(!f.start||!f.end)||clause.kind==='date'&&!parsed.dateMention||clause.kind==='venue'&&!f.venue;
      if(supplements){current.push(...buffer,clause);buffer=[];continue;}
    }
    buffer.push(clause);
  }
  flush();return out;
}
function targets(sessions,raw,parsed){
  const exactIds=sessions.filter(s=>s.id&&raw.includes(s.id));if(exactIds.length)return exactIds;
  let rows=sessions,has=false;const f=parsed.fields;
  if(f.venue){rows=rows.filter(s=>s.venue===f.venue);has=true;}
  if(f.day){rows=rows.filter(s=>s.day===f.day);has=true;}
  if(f.date){rows=rows.filter(s=>s.date===f.date);has=true;}
  if(f.start){rows=rows.filter(s=>s.start===f.start);has=true;}
  const fullDescriptions=sessions.filter(s=>s.description&&raw.includes(s.description));
  if(fullDescriptions.length){rows=rows.filter(s=>fullDescriptions.some(d=>d.id===s.id));has=true;}
  else if(f.description&&f.description!=='场次'&&f.description!=='固定场次'){rows=rows.filter(s=>text(s.description).includes(f.description));has=true;}
  return has?rows:ACTIVITY.test(raw)&&sessions.length===1?sessions:[];
}
function referenceTargets(sessions,raw,parsed){
  if(parsed.ambiguous.length||parsed.invalid.length)return [];
  const f=parsed.fields;
  return targets(sessions,raw,parsed).filter(s=>['venue','date','day','start','end','endDate'].every(k=>f[k]===undefined||f[k]===s[k]));
}
function isVenuePreferenceCancellation(raw,known){
  if(!/(?:取消\s*必选|不再\s*必选|撤销\s*必选|移出\s*必选)/.test(raw))return false;
  // Activity words can be part of a venue's actual name.  Removing that venue
  // from a day's mandatory selection does not cancel its separately recorded
  // course, even when the selection names a day or a clock.
  let outside=raw,matched=false;
  for(const venue of known.slice().sort((a,b)=>b.length-a.length))if(outside.includes(venue)){outside=outside.split(venue).join('');matched=true;}
  return matched&&!ACTIVITY.test(outside);
}
function sameReferencedPending(p,s){
  const f=p.fields||{};
  return p.operation==='add'&&f.start===s.start&&f.end===s.end&&typeof f.description==='string'&&typeof s.description==='string'&&(f.description===s.description||s.description.includes(f.description))&&['venue','date','day','endDate'].every(k=>f[k]===undefined||f[k]===s[k]);
}
function questionsFor(pending){
  const out=[],add=q=>{if(q&&!out.includes(q)&&out.length<2)out.push(q);};
  for(const p of pending){
    const label=p.fields?.description||'固定场次';
    if(p.targetIds?.length>1)add(`你要${p.operation==='cancel'?'取消':'更正'}哪一场${label}？请说明场馆、日期或原时刻，其他场次先保留。`);
    if(p.ambiguous?.includes('venue'))add('你提到了多个场馆，这次固定场次选哪座？');
    if(p.ambiguous?.includes('date'))add('你给了多个日期或日序，这场固定活动采用哪一个？');
    if(p.ambiguous?.includes('time'))add('你给了多个或有歧义的时段，这场活动具体采用哪个起止时间？');
    if(p.invalid?.includes('date'))add('这个场次日期无效，请填写实际完整年月日或第几天。');
    if(p.invalid?.includes('time'))add('这个场次时刻无效，请填写明确的开始与结束时间，例如14:00-15:30。');
    if(p.missing?.includes('venue'))add(`这场${label}在哪座场馆？可以直接填写场馆原名。`);
    if(p.missing?.includes('date'))add(p.partialDate?`你说的“${p.partialDate}”尚未明确到完整年月日，也可以说明本次行程第几天。`:`这场${label}是哪年哪月哪日，或本次行程第几天？`);
    if(p.missing?.includes('time'))add(`这场${label}几点开始、几点结束？可以直接回复14:00-15:30。`);
    if(p.missing?.includes('endDate'))add('跨午夜场次在哪个完整年月日结束？不会自动补成次日。');
  }
  return out;
}
function interpretSessionTurn(state={},message){
  const sessions=(Array.isArray(state.fixedSessions)?state.fixedSessions:Array.isArray(state.sessions)?state.sessions:[]).filter(s=>s?.source==='user_constraint').map(sessionCopy),original=JSON.stringify(sessions),oldPending=Array.isArray(state.pendingFixedSessions)?state.pendingFixedSessions.filter(p=>p?.source==='user_constraint').map(clone):[],pending=oldPending.filter(p=>!(availabilityStatement(p.raw)&&!['venue','date','day','start','end'].some(k=>p.fields?.[k]))).map(clone),pendingBefore=JSON.stringify(oldPending),pruned=pending.length!==oldPending.length,evidence=[],consumedSpans=[];
  const finish=handled=>({handled:handled||pruned,sessions,pending,questions:handled||pruned?questionsFor(pending):[],changed:JSON.stringify(sessions)!==original||JSON.stringify(pending)!==pendingBefore,sessionsChanged:JSON.stringify(sessions)!==original,evidence,consumedSpans});
  if(typeof message!=='string'||!message.trim()||/^[\[{]/.test(message.trim()))return finish(false);
  const raw=message,known=[...new Set([...(Array.isArray(state.selectedSpots)?state.selectedSpots:[]),...(state.dailyPlan?.catalog||[]).map(x=>x.name),...sessions.map(x=>x.venue),...pending.map(x=>x.fields?.venue)].filter(x=>typeof x==='string'&&x))];
  if(!/确认参加|明确参加|决定参加|确定参加|必须参加|定下来|就按.{0,20}安排|我要参加|我们要参加/.test(raw)&&/(?:模型|大模型|AI)(?:输出|结果|data)\s*[：:]/i.test(raw))return finish(false);
  const segments=sessionSegments(raw,known,pending);let handled=false;
  for(const segment of segments){
    const chunk=segment.raw,claim=()=>{handled=true;if(!consumedSpans.some(s=>s.start===segment.start&&s.end===segment.end))consumedSpans.push({start:segment.start,end:segment.end,raw:message.slice(segment.start,segment.end)});};
    if(availabilityStatement(chunk))continue;
    if(isVenuePreferenceCancellation(chunk,known))continue;
    if(/不要取消|别取消|不必取消|不用取消/.test(chunk)&&ACTIVITY.test(chunk)){claim();evidence.push({action:'keep',raw:chunk,source:'user_message'});continue;}
    const clearlyAdopted=/确认参加|明确参加|决定参加|确定参加|必须参加|定下来|就按.{0,20}安排|我要参加|我们要参加/.test(chunk);
    if(!clearlyAdopted&&/建议|推荐|可选|可以考虑|是否参加|要不要参加|如果|或许|不妨|可以参加|可参加/.test(chunk))continue;
    const change=[...chunk.matchAll(new RegExp(CHANGE.source,'g'))].find(m=>!/(?:总人数|人数|预算|费用|交通(?:方式)?|目的地|出发(?:地|日期|时间)?|返校(?:时间|日期)?|天数|时长|研学天数|出行(?:日期|时间))[^，,；;]{0,12}$/.test(chunk.slice(0,m.index))),cancel=/(?:取消|删掉|删除|撤掉|不参加|不用安排)/.test(chunk)&&ACTIVITY.test(chunk),isUpdate=Boolean(change)&&ACTIVITY.test(chunk),hasActivity=ACTIVITY.test(chunk);
    let parsed=parseFields(chunk,known),operation=cancel?'cancel':isUpdate?'update':'add',targetRows=[],targetIds=[],fields={},history=[chunk],pendingEntry=null,selectionOnly=false;
    const referencing=/保留|保持|沿用|照旧|原有|原来|既有|已记录|不调整|不更改|不修改/.test(chunk)||/^\s*(?:请)?(?:保持|保留|沿用)/.test(raw);
    const explicitlyNew=[...chunk.matchAll(/新增|新加|再加|增加|另加|另安排|再安排|再参加/g)].some(m=>!/(?:不|没有|不是)(?:再)?\s*$/.test(chunk.slice(Math.max(0,m.index-6),m.index)))||/(?:另一|另外一|再一)(?:场|节|次)/.test(chunk);
    if(hasActivity&&!cancel&&!isUpdate&&!explicitlyNew&&referencing){
      const matches=referenceTargets(sessions,chunk,parsed);
      if(matches.length===1){
        const match=matches[0];handled=true;
        const activity=ACTIVITY.exec(chunk),positions=[activity?.index,...[...chunk.matchAll(CLOCK)].map(m=>m.index),...(parsed.fields.venue&&chunk.includes(parsed.fields.venue)?[chunk.indexOf(parsed.fields.venue)]:[]),...[...chunk.matchAll(/第\s*[0-9零〇一二两三四五六七八九十百]+\s*天/g)].map(m=>m.index),...[...chunk.matchAll(FULL_DATE)].map(m=>m.index)].filter(Number.isInteger);
        const referenceStart=segment.start+Math.min(...positions),kindEnd=activity.index+activity[0].length,referenceEnd=segment.start+kindEnd+(chunk[kindEnd]==='程'&&activity[0].endsWith('课')?1:0);
        if(!consumedSpans.some(s=>s.start===referenceStart&&s.end===referenceEnd))consumedSpans.push({start:referenceStart,end:referenceEnd,raw:message.slice(referenceStart,referenceEnd)});
        if(typeof parsed.fields.required==='boolean'&&parsed.fields.required!==match.required){const index=sessions.findIndex(s=>s.id===match.id);sessions[index]=sessionCopy({...match,required:parsed.fields.required,rawHistory:[...(match.rawHistory||[]),chunk]});}
        // Clear an old incomplete duplicate only after the user explicitly
        // says this was a reference, not an additional activity.
        if(/(?:不|没有|不是)(?:再)?(?:新增|新加|增加|再加)(?:一场|一节|一次)?(?:课程|讲座|活动|场次|手工课)/.test(raw))for(let i=pending.length-1;i>=0;i--)if(sameReferencedPending(pending[i],match))pending.splice(i,1);
        evidence.push({action:'keep',sessionId:match.id,raw:chunk,source:'user_message'});continue;
      }
    }
    if((cancel||isUpdate)){
      const selector=change?chunk.slice(0,change.index):chunk,selectorFields=parseFields(selector,known);targetRows=targets(sessions,selector,selectorFields);targetIds=targetRows.map(x=>x.id);parsed=parseFields(change?chunk.slice(change.index+change[0].length):chunk,known);
      if(change&&!parsed.timeEndpoint&&parsed.fields.start&&!parsed.fields.end&&/开始|开场|起始|结束|散场|下课/.test(selector)){
        parsed.timeEndpoint=/结束|散场|下课/.test(selector)?'end':'start';if(parsed.timeEndpoint==='end'){parsed.fields.end=parsed.fields.start;delete parsed.fields.start;parsed.evidence.end=parsed.evidence.start;delete parsed.evidence.start;}
      }
      if(!targetRows.length){claim();pending.push({id:'pending-'+hash(chunk),operation,source:'user_constraint',targetIds:[],fields:parsed.fields,raw:chunk,history:[chunk],missing:[],ambiguous:[],invalid:[],question:'未找到这场已记录活动，请说明原场馆和原日期时段。'});evidence.push({action:'pending',operation,raw:chunk,source:'user_message',reason:'target_not_found'});continue;}
      if(targetRows.length>1){claim();pending.push({id:'pending-'+hash(chunk),operation,source:'user_constraint',targetIds,fields:parsed.fields,raw:chunk,history:[chunk],missing:[],ambiguous:[],invalid:[]});evidence.push({action:'pending',operation,raw:chunk,source:'user_message',targetIds});continue;}
      if(cancel){sessions.splice(sessions.findIndex(x=>x.id===targetRows[0].id),1);claim();evidence.push({action:'cancel',sessionId:targetRows[0].id,raw:chunk,source:'user_message'});continue;}
      fields={...targetRows[0],...parsed.fields};history=[...(targetRows[0].rawHistory||[]),chunk];
      if(parsed.dateMention&&!parsed.fields.date&&!parsed.fields.day){delete fields.date;delete fields.day;}
      if(parsed.timeMention&&!(parsed.fields.start&&parsed.fields.end)&&!parsed.timeEndpoint){if(!parsed.fields.start)delete fields.start;delete fields.end;}
    }else if(pending.length){
      const candidates=pending.length===1?pending:pending.filter(p=>{if(parsed.fields.venue&&p.fields?.venue&&parsed.fields.venue!==p.fields.venue)return false;if(parsed.fields.day&&p.fields?.day&&parsed.fields.day!==p.fields.day)return false;return true;});
      let bare=pending.length===1&&pending[0].missing?.includes('venue')?parseFields(chunk,known,{bareVenue:true}):parsed;
      if(pending.length===1&&/^\s*\d{4}年\s*$/.test(chunk)&&pending[0].partialDate){bare=parseFields(chunk.trim()+pending[0].partialDate,known);bare.evidence.date={previousRaw:pending[0].partialDate,currentRaw:chunk};}
      if(candidates.length===1&&candidates[0].missing?.includes('endDate')&&bare.fields.date&&!/开始日期|开始那天|改期/.test(chunk)){bare.fields.endDate=bare.fields.date;delete bare.fields.date;bare.evidence.endDate=bare.evidence.date;delete bare.evidence.date;}
      const supplement=Object.keys(bare.fields).length||hasActivity||bare.dateMention||bare.timeMention||/^\s*\d{4}年\s*$/.test(chunk);
      if(candidates.length===1&&supplement){
        pendingEntry=candidates[0];operation=pendingEntry.operation;targetIds=pendingEntry.targetIds||[];parsed=bare;history=[...(pendingEntry.history||[pendingEntry.raw]),chunk];
        if(targetIds.length>1||operation!=='add'&&!targetIds.length){const narrowed=targets(targetIds.length?sessions.filter(s=>targetIds.includes(s.id)):sessions,chunk,parsed);if(narrowed.length!==1){claim();continue;}targetRows=narrowed;targetIds=[narrowed[0].id];selectionOnly=true;if(operation==='cancel'){sessions.splice(sessions.findIndex(x=>x.id===narrowed[0].id),1);pending.splice(pending.indexOf(pendingEntry),1);claim();evidence.push({action:'cancel',sessionId:narrowed[0].id,raw:chunk,source:'user_message'});continue;}fields={...narrowed[0],...pendingEntry.fields};}
        else fields={...(operation==='update'?sessions.find(s=>s.id===targetIds[0])||{}:{}),...pendingEntry.fields,...parsed.fields};
        pending.splice(pending.indexOf(pendingEntry),1);
      }else if(!hasActivity){if(candidates.length>1&&supplement){claim();evidence.push({action:'pending',raw:chunk,source:'user_message',reason:'multiple_pending'});}continue;}
    }
    if(!hasActivity&&!pendingEntry&&!isUpdate)continue;
    if(!cancel&&!isUpdate&&!pendingEntry&&!explicitlyNew&&!/参加|安排|报名|预约|锁定|定好|必选|必须|指定|确认|去听|听讲座|观看/.test(chunk))continue;
    claim();fields={...fields,...(!selectionOnly?parsed.fields:{} )};
    const missing=[];if(!fields.venue)missing.push('venue');if(!fields.date&&!fields.day)missing.push('date');if(!fields.start||!fields.end)missing.push('time');if(!fields.description)missing.push('description');
    if(fields.start&&fields.end&&fields.end<fields.start&&!fields.endDate)missing.push('endDate');
    const candidate={...fields,id:operation==='update'?targetIds[0]:fields.id||'fixed-'+hash([fields.venue,fields.date||fields.day,fields.start,fields.end,fields.description]),source:'user_constraint',providerConfirmation:'unknown',required:fields.required===true,raw:history.join('\n'),rawHistory:history};
    const validated=normalizeSessions([candidate]),invalid=[...parsed.invalid];if(validated.conflicts.length&&!invalid.length)invalid.push('time');
    if(missing.length||parsed.ambiguous.length||invalid.length){
      pending.push({id:pendingEntry?.id||'pending-'+hash(chunk),operation,source:'user_constraint',targetIds,fields:candidate,raw:history[0],history,missing,ambiguous:parsed.ambiguous,invalid,partialDate:parsed.partialDate||pendingEntry?.partialDate});evidence.push({action:'pending',operation,raw:chunk,source:'user_message',fields:parsed.evidence});continue;
    }
    if(operation==='update'){const index=sessions.findIndex(s=>s.id===targetIds[0]);if(index>=0)sessions[index]=sessionCopy(candidate);}
    else if(!sessions.some(s=>s.id===candidate.id))sessions.push(sessionCopy(candidate));
    evidence.push({action:operation==='update'?'update':'add',sessionId:candidate.id,raw:chunk,source:'user_message',fields:parsed.evidence});
  }
  const result=finish(handled);if(handled&&result.pending.some(p=>p.question))result.questions=[...new Set([...result.questions,...result.pending.map(p=>p.question).filter(Boolean)])].slice(0,2);return result;
}
module.exports={interpretSessionTurn};
