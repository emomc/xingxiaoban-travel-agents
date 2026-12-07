'use strict';

// Day fractions are activity-duration intentions, not a number of hours or a
// transport window. In particular 0.5 is never rewritten as one full day.
const clone=value=>JSON.parse(JSON.stringify(value));
const NUM='[0-9]+(?:\\.[0-9]+)?|[零〇一二两三四五六七八九十百千万]+';
const NEG=/(?:不是|不玩|不去|不要|不安排|不用|取消|并非|不再是|不再玩)\s*$/;
function number(raw){
  if(/^\d+(?:\.\d+)?$/.test(raw))return Number(raw);
  if(!/^[零〇一二两三四五六七八九十百千万]+$/.test(raw)||/[百千万][一二两三四五六七八九]$/.test(raw))return null;
  const d={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};if(!/[十百千万]/.test(raw))return raw.length===1?d[raw]:null;
  let out=0,part=0,last=0;for(const c of raw){if(c in d)last=d[c];else{const u={十:10,百:100,千:1000,万:10000}[c];if(u===10000){out+=(part+last)*u;part=0;}else part+=(last||1)*u;last=0;}}return out+part+last;
}
function fractionToken(raw){
  if(/^(?:一(?:个|整个)?)?(?:上午|下午)$/.test(raw))return {value:0.5,originalValue:raw,portion:raw.includes('上午')?'AM':'PM'};
  if(/^半(?:天|日)(?:游)?$/.test(raw))return {value:0.5,originalValue:raw};
  const m=new RegExp(`^(${NUM})\\s*(?:天|日)(半)?(?:游)?$`).exec(raw);if(!m)return null;
  const value=number(m[1]),ambiguousFraction=Boolean(m[2]&&value!==null&&!Number.isInteger(value));return {value:value===null||ambiguousFraction?null:value+(m[2]?0.5:0),originalValue:m[2]?raw:m[1],ambiguousFraction};
}
function relevant(prefix,suffix,clause,raw){
  if(/(?:第|每)\s*$/.test(prefix)||/[年月\/-]\s*$/.test(prefix))return false;
  if(/去年|上次|以前|曾经|过去/.test(clause)&&!/这次|本次|现在|改为|改成|更正/.test(clause))return false;
  const station=[...prefix.matchAll(/第\s*[0-9一二两三四五六七八九十百]+\s*站|本站|该站|这一站|这站/g)].at(-1);
  if(station&&!/(?:但(?:是)?|而)(?:本次)?全程|整个行程|本次行程|全程总(?:时长|天数)/.test(prefix.slice(station.index+station[0].length)))return false;
  const positives=[...prefix.matchAll(/研学|游玩|净玩|纯玩|出游|旅游|旅行|活动|行程|全程|总时长|总共|一共|只玩|玩|改成|改为|更正为/g)],negativeSubjects=[...prefix.matchAll(/车程|路程|交通耗时|往返耗时|乘车|坐车|课程|上课|培训|住宿|住店|住/g)],p=positives.at(-1)?.index??-1,n=negativeSubjects.at(-1)?.index??-1;
  if(n>p||/^\s*(?:的)?(?:往返)?(?:车程|路程|课程|上课|住宿|住店)/.test(suffix))return false;
  if(p<0&&/日$/.test(raw)&&/^\s*(?:出发|启程|动身|返校|到校|入住|退房|起)/.test(suffix))return false;
  if(/第\s*[0-9一二两三四五六七八九十]+\s*(?:天|日)/.test(prefix)&&!/(?:总时长|整个行程|总共|一共|总计)\s*$/.test(prefix))return false;
  if(/^(?:其中|剩下|最后|那)?半(?:天|日)/.test(raw)&&/安排|放在|在上午|在下午/.test(suffix))return false;
  const alternativePrefix=new RegExp(`^(?:半(?:天|日)|(?:${NUM})\\s*(?:天|日)?(?:半)?)\\s*(?:或|或者|还是)\\s*$`).test(prefix);
  return p>=0||alternativePrefix||/(?:不是|不要|不玩|不安排).{0,20}(?:而是|是|改为|改成|要)\s*$/.test(prefix)||/游$/.test(raw)||/^\s*(?:的)?(?:师生)?(?:(?:文化|科技|生态|劳动|红色|实践|历史|综合)?研学|游玩|出游|旅游|旅行|行程|活动)/.test(suffix)||/^(?:我们|我|这次|本次|想|计划|只用|用|安排|时长|时间|共|总共|一共|总计|是|为|确认|确定|选择|选|就按|按|就|上午|下午|不是|不玩|不要|取消|并非|不安排|更正为|改为|改成|\s)*$/.test(prefix);
}
function durationRows(message){
  const rows=[],pattern=new RegExp(`(?:${NUM})\\s*(?:天|日)(?:半)?(?:游)?|半(?:天|日)(?:游)?|一(?:个|整个)?(?:上午|下午)`,'g');
  for(const clause of message.split(/[，,。；;\n]/).map(x=>x.trim()).filter(Boolean))for(const m of clause.matchAll(pattern)){
    const prefix=clause.slice(0,m.index),suffix=clause.slice(m.index+m[0].length);if(!relevant(prefix,suffix,clause,m[0]))continue;
    const parsed=fractionToken(m[0]);if(parsed)rows.push({raw:m[0],...parsed,clause,negated:NEG.test(prefix)||/^\s*(?:不行|不玩|不要|不安排|不合适)/.test(suffix)});
  }
  // A shared unit in “0.5或1.5天” applies to both alternatives; recognizing only
  // the final token would silently choose the second duration.
  const shared=new RegExp(`(${NUM})\\s*(?:或|或者|还是)\\s*(${NUM})\\s*(天|日)`,'g');
  for(const m of message.matchAll(shared)){
    const prefix=message.slice(0,m.index).split(/[，,。；;\n]/).at(-1),suffix=message.slice(m.index+m[0].length).split(/[，,。；;\n]/)[0];
    if(!relevant(prefix,suffix,m[0],m[0]))continue;
    for(const raw of [m[1],m[2]])if(!rows.some(x=>x.value===number(raw)))rows.unshift({raw,value:number(raw),originalValue:raw,clause:m[0],negated:NEG.test(prefix)});
  }
  return rows;
}
function portions(message){
  const out=[];for(const clause of message.split(/[，,。；;\n]/))for(const m of clause.matchAll(/上午|下午/g)){
    const before=clause.slice(0,m.index),after=clause.slice(m.index+m[0].length);
    if(NEG.test(before)||/^\s*(?:不去|不玩|不安排|不要|不行|取消)/.test(after)||/^\s*(?:[0-9一二两三四五六七八九十]+(?:[:：][0-9]{2}|点(?:半)?)\s*)?(?:出发|启程|动身|返校|到校|发车|乘车|上课|课程)/.test(after))continue;
    const value=m[0]==='上午'?'AM':'PM';if(!out.includes(value))out.push(value);
  }return out;
}
function allocation(message,spec){
  const raw=[];
  for(const clause of message.split(/[，,。；;\n]/).map(x=>x.trim())){
    const m=/第\s*([0-9一二两三四五六七八九十]+)\s*(?:天|日)\s*(?:只用|只安排|安排|的)?\s*(上午|下午)/.exec(clause);
    if(m&&(/半天|半日/.test(clause)||/^第\s*[0-9一二两三四五六七八九十]+\s*(?:天|日)\s*(上午|下午)$/.test(clause)))raw.push({day:number(m[1]),portion:m[2]==='上午'?'AM':'PM',raw:m[0]});
    const last=/(?:最后|末日)(?:一)?(?:个)?半(?:天|日)\s*(?:安排在|在|安排|是|为)?\s*(上午|下午)/.exec(clause);if(last)raw.push({day:spec.calendarDayCount,portion:last[1]==='上午'?'AM':'PM',raw:last[0]});
    const first=/(?:第一天|首日)(?:只用|只安排|安排)?\s*(?:半(?:天|日))\s*(?:在|是|为)?\s*(上午|下午)/.exec(clause);if(first)raw.push({day:1,portion:first[1]==='上午'?'AM':'PM',raw:first[0]});
  }
  return raw;
}
function build(row,previous,message){
  const value=row.value,count=Math.ceil(value),fraction=value-Math.floor(value),half=fraction===0.5;
  const spec={raw:row.raw,originalValue:row.originalValue,value,unit:'day',calendarDayCount:count,hasPartialDay:fraction!==0,partialPortion:'unknown',partialDayIndex:null,days:[],evidence:[row.raw]};
  const questions=[];
  if(fraction!==0&&!half){questions.push({field:'durationSpec',question:`已保留“${row.raw}”的原数值${value}天；请明确具体游玩时段，目前不能把它改成半天或全天。`});}
  const p=portions(message);if(row.portion&&!p.includes(row.portion))p.push(row.portion);
  if(!p.length&&previous?.value===value&&['AM','PM'].includes(previous.partialPortion)&&!/(?:时段|上午|下午).{0,8}(?:未定|没定|不确定|取消|清空)/.test(message))p.push(previous.partialPortion);
  if(half&&count===1){
    spec.partialDayIndex=1;if(p.length===1)spec.partialPortion=p[0];
    spec.days=[{day:1,portion:spec.partialPortion,dayFraction:0.5,intentOnly:true,start:null,end:null}];
    if(p.length!==1)questions.push({field:'partialPortion',question:p.length>1?'这个半天选择上午还是下午？我不会同时把两个时段都算作已选。':'这个半天想安排在上午还是下午？也可以先保留时段未定。'});
  }else if(half){
    const assignments=allocation(message,spec);
    if(!assignments.length&&previous?.value===value&&Number.isInteger(previous.partialDayIndex)&&previous.partialDayIndex>=1&&previous.partialDayIndex<=count&&p.length===1)assignments.push({day:previous.partialDayIndex,portion:p[0],raw:previous.evidence?.at(-1)||previous.raw});
    const unique=[...new Set(assignments.map(x=>x.day+':'+x.portion))];
    if(unique.length===1&&assignments[0].day>=1&&assignments[0].day<=count){spec.partialDayIndex=assignments[0].day;spec.partialPortion=assignments[0].portion;spec.evidence.push(assignments[0].raw);}
    else if(p.length===1)spec.partialPortion=p[0];
    for(let day=1;day<=count;day++)spec.days.push({day,portion:spec.partialDayIndex===null?'unknown':day===spec.partialDayIndex?spec.partialPortion:'FULL',dayFraction:spec.partialDayIndex===null?null:day===spec.partialDayIndex?0.5:1,intentOnly:true,start:null,end:null});
    if(spec.partialDayIndex===null||spec.partialPortion==='unknown')questions.push({field:'durationDays',question:unique.length>1?'半天的日期或上午/下午出现了互斥安排，请确认采用哪一项。':`已记录${value}天；其中半天放在第几天、上午还是下午？其余日程先不默认排满。`});
  }else if(fraction===0){
    for(let day=1;day<=count;day++)spec.days.push({day,portion:'FULL',dayFraction:1,intentOnly:true,start:null,end:null});
  }else for(let day=1;day<=count;day++)spec.days.push({day,portion:'unknown',dayFraction:null,intentOnly:true,start:null,end:null});
  return {spec,questions};
}
function parseDuration(message,previousDurationSpec=null){
  const previous=previousDurationSpec&&typeof previousDurationSpec==='object'&&Number.isFinite(previousDurationSpec.value)?clone(previousDurationSpec):null;
  if(typeof message!=='string'||!message.trim())return {durationSpec:previous,changed:false,status:'unchanged',questions:[]};
  const ranges=new RegExp(`(${NUM})\\s*(?:天|日)?\\s*(?:到|至|—|~|～|-)\\s*(${NUM})\\s*(?:天|日)`,'g');
  for(const m of message.matchAll(ranges)){
    const prefix=message.slice(0,m.index).split(/[，,。；;\n]/).at(-1),suffix=message.slice(m.index+m[0].length).split(/[，,。；;\n]/)[0];
    if(relevant(prefix,suffix,m[0],m[0]))return {durationSpec:previous,changed:false,status:'needs_clarification',questions:[{field:'durationSpec',question:`游玩时长“${m[0]}”仍是范围，请明确采用哪个数值；不会自动取上限。`}],proposal:{range:m[0]}};
  }
  for(const m of message.matchAll(/-\d+(?:\.\d+)?\s*(?:天|日)/g)){
    const prefix=message.slice(0,m.index).split(/[，,。；;\n]/).at(-1),suffix=message.slice(m.index+m[0].length).split(/[，,。；;\n]/)[0];
    if(relevant(prefix,suffix,m[0],m[0]))return {durationSpec:previous,changed:false,status:'needs_clarification',questions:[{field:'durationSpec',question:`“${m[0]}”不是合法的正数出游时长，请重新填写。`}],proposal:{raw:m[0],value:Number.parseFloat(m[0])}};
  }
  const explicitPortion=previous?.hasPartialDay&&/(?:这|该|原来(?:的)?)?半(?:天|日)\s*(?:改为|改成|改到|调整为|调整到|安排在|放在|是|为)\s*(上午|下午)/.exec(message);
  if(explicitPortion&&!/不要|取消|不改|别改|还是|或者|或/.test(message)){
    const {spec,questions}=build({raw:previous.raw,originalValue:previous.originalValue,value:previous.value},previous,message);spec.evidence=[...new Set([...(previous.evidence||[previous.raw]),explicitPortion[0]])];
    return {durationSpec:spec,changed:JSON.stringify(spec)!==JSON.stringify(previous),status:questions.length?'needs_clarification':'ready',questions};
  }
  const rows=durationRows(message),positive=rows.filter(x=>!x.negated),negative=rows.filter(x=>x.negated),correction=/改成|改为|更正|调整为|不是.{0,30}(?:而是|是)/.test(message);
  if(!positive.length){
    const bare=/^\s*(?:就|只用|只玩|玩|研学|活动)?\s*(上午|下午)\s*[。！!]?\s*$/.exec(message)||/^(?:不是|不玩)(?:上午|下午)(?:[，,\s]*)(?:而是|是)(上午|下午)[。！!\s]*$/.exec(message),partialAnswer=previous?.hasPartialDay&&bare;
    if(bare&&!previous){const row={raw:bare[1],originalValue:bare[1],value:0.5,portion:bare[1]==='上午'?'AM':'PM'};const {spec,questions}=build(row,null,message);return {durationSpec:spec,changed:true,status:questions.length?'needs_clarification':'ready',questions};}
    if(partialAnswer){const {spec,questions}=build({raw:previous.raw,originalValue:previous.originalValue,value:previous.value},previous,message);spec.evidence=[...new Set([...(previous.evidence||[previous.raw]),bare[1]])];return {durationSpec:spec,changed:JSON.stringify(spec)!==JSON.stringify(previous),status:questions.length?'needs_clarification':'ready',questions};}
    if(previous?.hasPartialDay&&previous.calendarDayCount>1&&allocation(message,previous).length){const {spec,questions}=build({raw:previous.raw,originalValue:previous.originalValue,value:previous.value},previous,message);spec.evidence=[...new Set([...(previous.evidence||[previous.raw]),...spec.evidence])];return {durationSpec:spec,changed:JSON.stringify(spec)!==JSON.stringify(previous),status:questions.length?'needs_clarification':'ready',questions};}
    if(negative.length){const retract=!previous||negative.some(x=>x.value===previous.value);return {durationSpec:retract?null:previous,changed:Boolean(previous&&retract),status:'needs_clarification',questions:[{field:'durationSpec',question:'已忽略被否定的时长，本次实际想安排多久？'}],proposal:{negated:negative.map(x=>({raw:x.raw,value:x.value}))}};}
    return {durationSpec:previous,changed:false,status:'unchanged',questions:[]};
  }
  const invalid=positive.find(x=>!Number.isFinite(x.value)||x.value<=0||x.value>10000||x.ambiguousFraction);
  if(invalid)return {durationSpec:previous,changed:false,status:'needs_clarification',questions:[{field:'durationSpec',question:`“${invalid.raw}”还不能作为有效出游时长，请确认原数值和单位；不会自动取整。`}],proposal:{raw:invalid.raw,value:invalid.value}};
  const distinct=[...new Set(positive.map(x=>x.value))];
  if(distinct.length>1&&!correction)return {durationSpec:previous,changed:false,status:'needs_clarification',questions:[{field:'durationSpec',question:'出现了多个游玩时长，本次选择哪一个？'}],proposal:{candidates:positive.map(x=>({raw:x.raw,value:x.value}))}};
  const row=correction?positive.at(-1):positive[0],{spec,questions}=build(row,previous,message);
  return {durationSpec:spec,changed:JSON.stringify(spec)!==JSON.stringify(previous),status:questions.length?'needs_clarification':'ready',questions};
}
module.exports={parseDuration};
