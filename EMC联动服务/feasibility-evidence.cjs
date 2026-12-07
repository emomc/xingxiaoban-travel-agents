'use strict';
const {createHash}=require('node:crypto'),{namedEntries,linksIn}=require('./venue-sources.cjs');
const {isUsableResourceReceipt}=require('./resource-business-evidence.cjs');
const quality=()=>require('./itinerary-quality.cjs');
const minute=x=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x||'')?Number(x.slice(0,2))*60+Number(x.slice(3)):null;
function signature(state){return createHash('sha256').update(JSON.stringify({destination:state.requirements?.destination,departCity:state.requirements?.departCity,groupSize:state.requirements?.groupSize,studentStage:state.requirements?.studentStage,dates:[state.requirements?.travelDateExact,state.requirements?.activityStartDateExact,state.requirements?.returnDateExact],duration:state.durationSpec||state.requirements?.tripDays,spots:state.selectedSpots,choices:state.dailyPlan?.days,routine:state.dailyPlan?.routine,days:state.artifacts?.['05']?.stale?null:state.artifacts?.['05']?.result?.data?.days,transport:state.recommendedTransport?.ref})).digest('hex');}
function routeKey(pair){return createHash('sha256').update(JSON.stringify([pair.day,pair.from,pair.to])).digest('hex').slice(0,24);}
function sources(state,extra=[]){return [...Object.values(state.artifacts||{}).filter(x=>!x.stale).flatMap(x=>x.resourceReceipts||[]),...(state.feasibility?.signature===signature(state)?state.feasibility.policyReceipts||[]:[]),...extra].filter(r=>isUsableResourceReceipt(r));}
function publicVenues(state){const names=[...new Set([...(state.selectedSpots||[]),...(state.dailyPlan?.catalog||[]).map(x=>x.name)])];return names.filter(name=>sources(state).some(r=>{const p=r.payload||r;return namedEntries(String(p.markdown||p.summary||''),names).some(e=>e.name===name&&linksIn(e.raw,p.links||[]).length);}));}
function routeChecks(state,days){
 const valid=state.feasibility?.signature===signature(state),stored=valid?state.feasibility.routes||{}:{},routine=state.dailyPlan?.routine;
 return quality().transfers(state,days).map(pair=>{
  const result=stored[routeKey(pair)];if(!result||result.status!=='reference'||!Number.isFinite(result.durationSeconds)||result.durationSeconds<=0)return {...pair,reason:result?.reason||'not_queried',map:result||null};
  const day=(days||state.artifacts?.['05']?.result?.data?.days||[]).find(d=>d.day===pair.day),a=day?.events?.find(e=>e.name?.includes(pair.from)),b=day?.events?.find(e=>e.name?.includes(pair.to)),end=minute(a?.end),start=minute(b?.start),protectedSpans=[];
  if(end!==null&&start!==null&&start>=end){for(const w of require('./daily-planning.cjs').protectedWindows({...routine?.value,...routine?.dayOverrides?.[pair.day]})){const left=Math.max(end,w.start),right=Math.min(start,w.end);if(right>left)protectedSpans.push([left,right]);}}
  protectedSpans.sort((a,b)=>a[0]-b[0]);const merged=[];for(const span of protectedSpans){if(merged.length&&span[0]<=merged.at(-1)[1])merged.at(-1)[1]=Math.max(merged.at(-1)[1],span[1]);else merged.push([...span]);}
  const protectedMinutes=merged.reduce((n,x)=>n+x[1]-x[0],0),available=pair.gapMinutes===null?null:Math.max(0,pair.gapMinutes-protectedMinutes),referenceMinutes=Math.ceil(result.durationSeconds/60),conflict=available!==null&&referenceMinutes>available;
  return {...pair,status:conflict?'reference_conflict':'reference',map:result,availableMinutes:available,protectedMinutes,referenceMinutes,text:`第${pair.day}天${pair.from} → ${pair.to}：OSRM驾车参考${referenceMinutes}分钟，约${(result.distanceMeters/1000).toFixed(1)}公里${available===null?'；活动钟点待明确':`；扣除餐休${protectedMinutes}分钟后，转场可用间隔${available}分钟`}${conflict?'；地图参考耗时已超过该间隔，需改时段或分组':''}。不含实时路况；团体上下车、停车与大巴通行仍待核实。`};
 });
}
function policyFor(entry,{date,start,end,groupSize}){
 const body=entry.raw,lines=body.split(/\r?\n/),weekday=/^\d{4}-\d{2}-\d{2}$/.test(date||'')?new Date(date+'T00:00:00Z').getUTCDay():null,issues=[];
 const dayLabel=weekday===null?'':'日一二三四五六'[weekday];
 const weekly=dayLabel&&new RegExp('(?:每)?周'+dayLabel+'(?:全天)?(?:固定)?闭馆|闭馆(?:日|时间)?[：:]\\s*(?:每)?周'+dayLabel).test(body);
 if(weekly){issues.push(/节假日.{0,15}(?:除外|另行|不闭|正常)|遇.{0,10}节假日/.test(body)?'常规周闭馆规则与该日期星期重合，节假日例外待核实':'该日期星期与供应方常规闭馆规则冲突，需核实并调整');}
 const closure=/(\d{4}-\d{2}-\d{2})\s*(?:至|到|—|~|～)\s*(\d{4}-\d{2}-\d{2})[^\n。]{0,30}(?:暂停开放|临时闭馆|闭馆)/.exec(body);
 if(date&&closure&&date>=closure[1]&&date<=closure[2])issues.push('该日期处于供应方明确的临时闭馆区间');
 const opening=lines.find(l=>/(?:(?:开放|营业)(?:时间)?|全天)\s*[：:]/.test(l)),spans=opening?[...opening.matchAll(/([0-2]?\d:[0-5]\d)\s*[-—至~～]\s*([0-2]?\d:[0-5]\d)/g)].map(m=>[minute(m[1].padStart(5,'0')),minute(m[2].padStart(5,'0'))]).filter(x=>x.every(v=>v!==null)&&x[1]>x[0]):[];
 const begin=minute(start),finish=minute(end);if(spans.length&&begin!==null&&finish!==null&&!spans.some(([a,b])=>begin>=a&&finish<=b))issues.push('建议参观钟点不在供应方所列开放区间内');
 const capacity=/(?:团体|团队)(?:单批|每批|每场)?(?:接待)?(?:人数)?(?:不超过|限|上限|最多)[：:]?\s*(\d+)\s*人/.exec(body);if(capacity&&Number.isSafeInteger(groupSize)&&groupSize>Number(capacity[1]))issues.push(`人数${groupSize}超过供应方所列单批上限${capacity[1]}，需确认分批接待`);
 const unknown=/待核实|未(?:提供|公布|查询|获取|取得|确认)|未知|不详|暂无|无对应|资料不足|缺少|待补充/;
 const reservation=lines.find(l=>!unknown.test(l)&&/(?:(?:需|须|支持|免费|提前|至少|无须|无需|免|不需|不接受|不接待|凭|实名).{0,20}(?:预约|接待)|(?:预约|接待).{0,20}(?:需|须|提前|通过|电话|实名|名额|上限))/.test(l));
 const hasRule=Boolean(spans.length||reservation||capacity||closure||/(?:每)?周[日一二三四五六](?:全天)?(?:固定)?闭馆|闭馆(?:日|时间)?[：:]\s*(?:每)?周[日一二三四五六]/.test(body)||opening&&!unknown.test(opening)&&/全天开放|24小时/.test(opening));
 return {issues,hasRule,openingText:spans.length?opening.trim().slice(0,220):null,reservationText:reservation?.trim().slice(0,220)||null,policyDateScope:'provider_reference_not_booking_confirmation'};
}
function venueChecks(state,extra=[]){
 const days=state.artifacts?.['05']?.stale?[]:state.artifacts?.['05']?.result?.data?.days||[],names=quality().selectionReview(state,days).expected,receipts=sources(state,extra),checks=[];
 for(const name of names){const visits=days.flatMap(d=>(d.events||[]).filter(e=>!['meal','rest','sleep','traffic','transport'].includes(e.kind)&&e.name?.includes(name)).map(e=>({date:d.date,day:d.day,start:e.start,end:e.end})));if(!visits.length)visits.push({date:null,day:null,start:null,end:null});
  for(const visit of visits){const entries=receipts.flatMap(r=>{const p=r.payload||r;return namedEntries(String(p.markdown||p.summary||''),names).filter(e=>e.name===name).map(entry=>({entry,p,links:linksIn(entry.raw,p.links||[])}));}).filter(x=>x.links.length&&/开放|营业|预约|闭馆|接待/.test(x.entry.raw));
   if(!entries.length){checks.push({name,...visit,status:'pending',issues:['缺少该场馆对应的开放与团体预约来源'],sourceLinks:[]});continue;}
   const rules=entries.map(x=>({...policyFor(x.entry,{...visit,groupSize:state.requirements?.groupSize}),links:x.links,queriedAt:x.p.queriedAt||null})).filter(x=>x.hasRule);
   if(!rules.length){checks.push({name,...visit,status:'pending',issues:['对应资料未提供可核对的开放或团体预约规则'],sourceLinks:[]});continue;}
   const issues=[...new Set(rules.flatMap(x=>x.issues))];checks.push({name,...visit,status:issues.length?'reference_conflict':'reference',issues,openingText:rules.find(x=>x.openingText)?.openingText||null,reservationText:rules.find(x=>x.reservationText)?.reservationText||null,sourceLinks:[...new Set(rules.flatMap(x=>x.links))],queriedAt:rules.find(x=>x.queriedAt)?.queriedAt||null,note:'供应方规则参考；指定日期调整、预约名额与团体接待尚未确认'});
  }
 }
 return checks;
}
module.exports={signature,routeKey,sources,publicVenues,routeChecks,venueChecks,policyFor};
