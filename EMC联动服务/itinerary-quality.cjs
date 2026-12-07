'use strict';
// Read-only reconciliation shared by the controller and every document view.
// User selections, meal clocks and commercial quantities are never mutated.
const {exactDate}=require('./travel-dates.cjs');
const unique=xs=>[...new Set(xs.filter(x=>typeof x==='string'&&x.trim()))];
const minute=x=>typeof x==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x)?Number(x.slice(0,2))*60+Number(x.slice(3)):null;
const stamp=(d,t)=>exactDate(d)&&minute(t)!==null?Date.parse(d+'T00:00:00Z')+minute(t)*60000:null;
const activity=e=>!['meal','rest','sleep','transport','traffic'].includes(e.kind)&&! /^(早餐|午餐|晚餐|休息|午休|睡眠)(?:$|[（(])/.test(e.name||'');
const data=(s,id)=>s.artifacts?.[id]&&!s.artifacts[id].stale?s.artifacts[id].result?.data||{}:{};
function transportTimeline(state){
 if(state.journeyStops?.length||state.journeyScope)return [];
 const t=state.recommendedTransport,a=state.artifacts?.['04'];if(!t||!a||a.stale)return [];
 const {transportEvidence}=require('./guardrails.cjs');
 return ['outbound','return'].flatMap(key=>{
  const leg=t[key],proof=transportEvidence(leg,a.resourceReceipts||[],{fromCity:key==='outbound'?state.requirements?.departCity:state.requirements?.destination,toCity:key==='outbound'?state.requirements?.destination:state.requirements?.departCity});
  const start=proof&&stamp(proof.providerDepartureDateExact,leg?.depart),end=proof&&stamp(proof.arrivalDateExact,leg?.arrive);
  return start!==null&&end!==null&&end>start?[{key,start,end,departureDate:proof.providerDepartureDateExact,arrivalDate:proof.arrivalDateExact,code:proof.serviceCode,leg,proof}]:[];
 });
}
function reconcileRoutine(state,days){
 const timeline=transportTimeline(state),issues=[];
 const result=(Array.isArray(days)?days:[]).map(day=>({...day,events:(day.events||[]).map(e=>{
  if(!['meal','rest','sleep'].includes(e.kind)||!/^(早餐|午餐|晚餐|早饭|午饭|晚饭|午休|休息|睡眠)(?:$|[（(])/.test(e.name||''))return {...e};
  const start=stamp(day.date,e.start);let end=stamp(e.endDate||day.date,e.end);if(start!==null&&end!==null&&end<start)end+=86400000;
  if(start===null||end===null)return {...e};
  const base=e.name.replace(/[（(].*$/,''),overlap=timeline.find(l=>start<l.end&&end>l.start),isMeal=e.kind==='meal';
  const routineKey={早餐:'breakfast',早饭:'breakfast',午餐:'lunch',午饭:'lunch',晚餐:'dinner',晚饭:'dinner',午休:'nap',休息:'sleep',睡眠:'sleep'}[base],common=state.dailyPlan?.routine?.value?.[routineKey];
  if(common&&common!==e.start+'-'+e.end)e={...e,routineException:true,verification:e.verification||`第${day.day}天单日餐休意向，与通用作息不同，须按本日记录核对。`};
  if(overlap){
   if(start>=overlap.start&&end<=overlap.end){
    const message=`第${day.day}天${base}处于${overlap.code}途中；${isMeal?'需自备餐或另核实列车供餐，不代表已订餐':'席别与实际休息条件待核实'}。`;
    issues.push(message);return {...e,name:base+(isMeal?'（途中用餐建议）':'（途中休息意向）'),routineException:true,verification:message};
   }
   const message=`第${day.day}天${base}原作息${e.start}—${e.end}与${overlap.code}交通边界冲突，原作息保留，实际用餐或休息时刻需重新确认。`;
   issues.push(message);return {...e,start:null,end:null,name:base+'（交通日时间待确认）',routineException:true,verification:message};
  }
  const boarding=timeline.find(l=>l.departureDate===day.date&&start<l.start&&end>l.start-90*60000);
  if(isMeal&&boarding){
   const message=`第${day.day}天${base}与${boarding.code}出发前90分钟的接驳、候车建议缓冲重叠；建议提前或自备用餐，具体时刻需确认，90分钟不是实际接驳耗时。`;
   issues.push(message);return {...e,start:null,end:null,name:base+'（出发前用餐待确认）',routineException:true,verification:message};
  }
  const back=timeline.find(l=>l.key==='return'&&l.arrivalDate===day.date&&start>=l.end);
  if(isMeal&&back){const message=`第${day.day}天${base}在返抵${state.requirements?.departCity||'出发地'}后，建议自行安排；不计为目的地团餐或已确认餐次。`;issues.push(message);return {...e,name:base+'（返抵后自行安排建议）',routineException:true,verification:message};}
  return {...e};
 })}));
 return {days:result,issues:unique(issues)};
}
function selectionReview(state,days=data(state,'05').days||[]){
 const expected=unique([...(state.selectedSpots||[]),...(state.dailyPlan?.requiredSpots||[]),...Object.values(state.dailyPlan?.days||{}).flatMap(slots=>Object.values(slots).filter(x=>x.status==='confirmed').flatMap(x=>x.names||[]))]);
 const candidates=(Array.isArray(days)?days:[]).flatMap(d=>(d.events||[]).filter(activity).map(e=>({day:d.day,event:e})));
 const matched=name=>candidates.filter(({event})=>String(event.venue||event.name||'').includes(name)&&!expected.some(other=>other!==name&&other.includes(name)&&String(event.venue||event.name||'').includes(other)));
 const missing=expected.filter(n=>!matched(n).length),untimed=expected.filter(n=>matched(n).length&&matched(n).every(x=>minute(x.event.start)===null||minute(x.event.end)===null));
 const issues=[];if(missing.length)issues.push('以下已选景点未排入时间轴，原选择仍保留，需补排、改时段或由你明确取消：'+missing.join('、')+'。');
 if(untimed.length)issues.push('以下景点仅保留参观意向，具体钟点尚未确认：'+untimed.join('、')+'。');
 return {expected,missing,untimed,ready:missing.length===0&&untimed.length===0,issues};
}
function venueLocation(state,name){
 const rows=[...(state.dailyPlan?.catalog||[]),...(data(state,'03').candidates||[])];
 const row=rows.find(x=>x.name===name&&x.locationReceiptId&&typeof x.location==='string');
 return row?row.location:'';
}
function transfers(state,days=data(state,'05').days||[]){
 const rows=[],known=unique([...(state.selectedSpots||[]),...(state.dailyPlan?.catalog||[]).map(x=>x.name)]),seen=new Set();
 for(const day of Array.isArray(days)?days:[]){
  const sites=(day.events||[]).filter(activity).flatMap(e=>{const names=known.filter(n=>String(e.venue||e.name||'').includes(n));const name=names.sort((a,b)=>b.length-a.length)[0];return name?[{name,e}]:[];});
  for(let i=1;i<sites.length;i++){
   const a=sites[i-1],b=sites[i];if(a.name===b.name)continue;const key=day.day+'\0'+a.name+'\0'+b.name;if(seen.has(key))continue;seen.add(key);
   const fromAddress=venueLocation(state,a.name),toAddress=venueLocation(state,b.name),district=x=>(x.match(/([\u4e00-\u9fa5]{2,5}(?:区|县))/)||[])[1]||'',crossArea=Boolean(district(fromAddress)&&district(toAddress)&&district(fromAddress)!==district(toAddress));
   const finish=minute(a.e.end),start=minute(b.e.start),gap=finish!==null&&start!==null&&start>=finish?start-finish:null;
   rows.push({day:day.day,from:a.name,to:b.name,fromAddress,toAddress,crossArea,gapMinutes:gap,status:'pending',text:`第${day.day}天${a.name} → ${b.name}${crossArea?'（来源地址分属不同区县，建议重新核对分组）':''}；${gap===null?'活动时刻待明确':`两活动间隔${gap}分钟，包含其间用餐等安排，不等于可用车程`}；实际路线、用车耗时和团体上下车缓冲待核实，不能保证可衔接。`});
  }
 }
 return rows;
}
function lodgingProposal(state){
 const timeline=transportTimeline(state),out=timeline.find(l=>l.key==='outbound'),back=timeline.find(l=>l.key==='return');
 if(!out||!back||out.arrivalDate>=back.departureDate)return null;
 const nights=(Date.parse(back.departureDate+'T00:00:00Z')-Date.parse(out.arrivalDate+'T00:00:00Z'))/86400000;
 const counts=require('./cost-quantities.cjs').confirmedQuantities(state,'lodging');
 return {checkIn:out.arrivalDate,checkOut:back.departureDate,nights,confirmed:false,roomType:typeof counts.roomType==='string'?counts.roomType:null,roomCount:Number.isSafeInteger(counts.roomCount)?counts.roomCount:null,confirmedNightCount:Number.isSafeInteger(counts.nightCount)?counts.nightCount:null,text:`住宿日期建议：${out.arrivalDate}入住、${back.departureDate}退房，共${nights}晚（按交通日期推导，尚待确认，不作为计费数量）；房型、房间数、早餐、团体接待与指定日期报价逐项核实。`};
}
function learningCards(state,days=data(state,'05').days||[]){
 const direction=typeof state.requirements?.studyDirection==='string'?state.requirements.studyDirection.trim():'',expected=selectionReview(state,days).expected;
 return expected.map(name=>({name,question:`${direction&&direction!=='综合比较'?'围绕“'+direction+'”，':''}${name}有哪些可观察、可比较的展品、现象或文化线索？`,task:'自主观察建议：记录3条发现，比较2个对象，提出1个有证据支持的解释；操作类体验须另核实场馆项目和适龄要求。',output:'观察记录或小组展示（建议成果）',verification:'系统建议的研学任务，不代表场馆提供课程、工具或动手体验服务。'}));
}
function lodgingCards(state,budget=data(state,'06')){
 const proposal=lodgingProposal(state),selection=state.costSelections?.lodging,chosen=selection?.source==='user_text'&&selection.status==='confirmed'&&selection.names?.length===1?selection.names[0]:null,counts=require('./cost-quantities.cjs').confirmedQuantities(state,'lodging');
 const receipts=(state.artifacts?.['06']?.stale?[]:state.artifacts?.['06']?.resourceReceipts||[]).map(x=>x.payload||x).filter(x=>x.ok===true);
 const seen=new Set();return (budget?.items||[]).filter(x=>/住宿|酒店|lodging|accommodation/.test(x.category||'')&&typeof x.name==='string'&&x.name.trim()).map(row=>{
  const selected=chosen===row.name,entries=receipts.flatMap(p=>String(p.markdown||p.summary||'').split(/\r?\n/).filter(line=>line.includes(row.name))),entry=entries.find(line=>/地址[：:]/.test(line))||entries[0]||'',field=key=>{const match=new RegExp(key+'[：:]\\s*([^；;\\n]+)').exec(entry);return match?match[1].replace(/\[[^\]]*\]\([^)]*\)/g,'').trim():'';};
  const address=field('地址'),roomType=selected&&counts.roomType||field('房型')||'待核实',breakfast=/不含早餐|无早餐/.test(entry)?'来源标注不含早餐，适用套餐待核实':/含早餐|含早/.test(entry)?'来源标注含早餐，人数与套餐待核实':'待核实';
  const key=row.name+'\0'+row.amount+'\0'+roomType;if(seen.has(key))return null;seen.add(key);
  return {name:row.name,selected,address:address||'待核实',roomType,roomCount:selected&&Number.isSafeInteger(counts.roomCount)?counts.roomCount:null,nightCount:selected&&Number.isSafeInteger(counts.nightCount)?counts.nightCount:null,breakfast,dates:proposal?proposal.checkIn+'入住 / '+proposal.checkOut+'退房（日期建议待确认）':'入住退房待确认',quote:typeof row.amount==='number'?row.amount+'元（供应方参考单价，计价单位及指定日期适用性见费用表）':'待报价',verification:'团体接待与实际可订房量待核实，不代表已预订'};
 }).filter(Boolean);
}
function report(state,days=data(state,'05').days||[]){
 const routine=reconcileRoutine(state,days),selection=selectionReview(state,routine.days),routes=require('./feasibility-evidence.cjs').routeChecks(state,routine.days),lodging=lodgingProposal(state);
 return {days:routine.days,selection,transfers:routes,lodging,learning:learningCards(state,routine.days),issues:unique([...routine.issues,...selection.issues,...routes.map(x=>x.text)])};
}
function modelProjection(state,request){
 const view=report(state),routes=view.transfers.filter(x=>!request||x.day>=request.fromDay&&x.day<=request.toDay);
 return {selection:view.selection,lodging:view.lodging,transfers:routes.slice(0,12),transferCount:routes.length,issues:view.issues.slice(0,12),policy:'选择是用户意向，未排入的场馆不可静默取消。交通日重新核对餐休；转场没有来源不能编耗时。住宿晚数仅建议，数量必须确认。研学任务是自主设计建议，不声称场馆提供课程。'};
}
module.exports={transportTimeline,reconcileRoutine,selectionReview,transfers,lodgingProposal,lodgingCards,learningCards,report,modelProjection};
