'use strict';
const {calendar,journeyWindow,journeyDates,minute,dayIndex}=require('./itinerary.cjs');
const daily=require('./daily-planning.cjs');
const {checkEventWindows,parseBoundary,clocksIn}=require('./event-windows.cjs');
const {dayCount}=require('./duration-calendar.cjs');
const {scopeFor,clockAllowed}=require('./duration-scope.cjs');
const sessions=require('./session-plan.cjs');
const {orderedEndpointEvidence}=require('./transport-evidence.cjs');
const {serviceDateEvidence}=require('./transport-date-evidence.cjs');
const {isUsableResourceReceipt}=require('./resource-business-evidence.cjs');
function deadline(r){
  const text=String(r.returnBy||'');if(!text)return null;
  const times=clocksIn(text);
  if(!times.length||times.some(t=>t.status!=='resolved')||new Set(times.map(t=>t.minutes)).size!==1)return null;
  const {minutes,time}=times[0];
  const full=/(\d{4})[年\/-](\d{1,2})[月\/-](\d{1,2})(?:日|号)?/.exec(text),md=/(\d{1,2})月(\d{1,2})(?:日|号)?/.exec(text);
  const dates=journeyDates(r);let date=null,index=null;
  if(full){date=`${full[1]}-${full[2].padStart(2,'0')}-${full[3].padStart(2,'0')}`;const d=new Date(date+'T00:00:00Z');if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==date)return null;index=dayIndex(date,r);}
  else if(md){const matches=dates.filter(d=>d.month===Number(md[1])&&d.day===Number(md[2]));if(matches.length===1){date=matches[0].date;index=matches[0].dayIndex;}}
  else{
    const last=/末日|最后一天|返程当天/.test(text),week=/(?:周|星期)([一二三四五六日天])/.exec(text);
    if(last&&dates.length){date=dates.at(-1).date;index=dates.at(-1).dayIndex;}
    else if(week){const matches=dates.filter(d=>d.weekday===week[1].replace('天','日'));if(matches.length===1){date=matches[0].date;index=matches[0].dayIndex;}}
    else if(dates.length===1&&/^(?:当天|当日)?\s*(?:上午|下午|晚上|傍晚)?\s*\d{1,2}(?::\d{2}|点(?:(?:\d{1,2})分?|半)?)(?:[以之]?前|之前|必须|要|需|[，,。\s])*(?:返校|回校|到校|返回学校)[。！!\s]*$/.test(text.trim())){date=dates[0].date;index=dates[0].dayIndex;}
  }
  return {date,dayIndex:index,minutes,time,resolved:Boolean(date&&(Number.isInteger(index)||journeyWindow(r).datesResolved))};
}
function receiptText(receipt){const p=receipt.payload||receipt;return String(p.summary||'')+'\n'+String(p.markdown||'');}
function moneyPattern(amount,table=false){
  const raw=String(amount);if(!/^\d+(?:\.\d+)?$/.test(raw))return /$a/;
  const n=raw.includes('.')?raw.replace('.','\\.')+'0*':raw+'(?:\\.0+)?';
  return new RegExp(`(?:[¥￥]\\s*${n}(?![0-9.])|(?:^|[^0-9.])${n}\\s*(?:元|块|CNY|人民币${table?'|[|｜]':''}))`);
}
function basicRoutineEvent(e){return /^(?:meal|rest|sleep)$/.test(e.kind||'')&&/^(?:早餐|午餐|晚餐|早饭|午饭|晚饭|午休|睡眠|睡觉|休息)(?:$|[（(])/.test(e.name||'');}
function routineProfile(state,day){
  if(state.dailyPlan?.routine?.confirmed){const routine=state.dailyPlan.routine;return {value:{...routine.value,...routine.dayOverrides?.[day]},confirmed:true};}
  if(state.requirements.planningMode!=='draft')return null;
  const proposed=daily.validateRoutine(state.artifacts?.['03']?.stale?null:state.artifacts?.['03']?.result?.data?.routine);
  return {value:proposed.ok?proposed.value:{...daily.DEFAULT_ROUTINE},confirmed:false};
}
function safeDayNote(raw){
  const parts=String(raw||'').split(/[\n。，,；;]/).map(x=>x.trim()).filter(Boolean),kept=[];
  for(const part of parts){
    if(/开放|闭馆|闭园|免费|免票|免预约|无需预约|不用预约|直接入馆|已预约|已确认接待/.test(part)&&!/待核实|未核实|需核实|待确认|未确认|需确认|拟议|建议|可能/.test(part))kept.push('场馆开放、预约和费用政策仍需核实');else kept.push(part);
  }
  return [...new Set(kept)].join('。');
}
function transportEvidence(leg,receipts,expected={}){
  const declaredCode=String(leg?.train||leg?.name||'').trim();if(!declaredCode)return null;
  const embedded=[...new Set(declaredCode.match(/\b(?:[A-Z]{2}\d{3,4}|[A-Z]\d{1,5})\b/g)||[])],code=embedded.length===1?embedded[0]:declaredCode;
  expected=expected&&typeof expected==='object'?expected:{};
  const fromCity=Object.hasOwn(expected,'fromCity')?expected.fromCity:leg?.from,toCity=Object.hasOwn(expected,'toCity')?expected.toCity:leg?.to;
  if(typeof fromCity!=='string'||typeof toCity!=='string'||!fromCity.trim()||!toCity.trim())return null;
  const price=leg?.price;if(typeof price!=='number'||!Number.isFinite(price)||price<0)return null;
  const escaped=code.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),codePattern=new RegExp('(?:^|[^A-Za-z0-9])'+escaped+'(?![A-Za-z0-9])');
  for(const r of Array.isArray(receipts)?receipts:[]){
    const p=r?.payload||r;if(!p||p.ok!==true||!isUsableResourceReceipt(p,{queryKind:p.queryKind||'transport_leg'})||!(p.links||[]).includes(leg.link))continue;
    // The aggregate link list is only an allowlist. It does not establish
    // which link belongs to a particular train. Require one explicit inline
    // Markdown entry containing both the service facts and this exact target.
    const text=typeof p.markdown==='string'&&p.markdown.trim()?p.markdown:String(p.summary||'');
    const entries=/(?<!!)\[((?:\\.|[^\]\\])*)\]\(\s*(?:<([^>\s]+)>|([^\s)]+))(?:(?:\s+"[^"]*")|(?:\s+'[^']*'))?\s*\)/g;
    for(const m of text.matchAll(entries)){
      const target=m[2]||m[3],label=m[1].replace(/\\([\\`*{}\[\]()#+\-.!_>])/g,'$1');
      if(target!==leg.link||!/^https?:\/\//i.test(target)||!codePattern.test(label))continue;
      const endpoints=orderedEndpointEvidence(label,fromCity,toCity);if(!endpoints.matched)continue;
      const pointMatches=(declared,actual,requested)=>{
        if(declared===undefined||declared===null||declared==='')return true;
        if(typeof declared!=='string')return false;
        const base=requested.trim().replace(/市$/,''),normalize=value=>value.trim().replace(new RegExp('^'+base.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'市'),base).replace(/站$/,'');
        return declared.trim().replace(/市$/,'')===base||normalize(declared)===normalize(actual);
      };
      if(!pointMatches(leg.from,endpoints.fromText,fromCity)||!pointMatches(leg.to,endpoints.toText,toCity))continue;
      const services=[...new Set((label.match(/\b[A-Z]{1,3}\d{1,5}\b/g)||[]).filter(x=>!/^CNY\d/.test(x)))];
      if(services.some(x=>x!==code))continue; // A multi-service search link is not a leg-level mapping.
      if(!moneyPattern(price,true).test(label))continue;
      if([leg.depart,leg.arrive].some(t=>t&&!label.includes(t)))continue;
      if(leg.depart&&leg.arrive&&leg.depart!==leg.arrive&&label.indexOf(leg.depart)>label.indexOf(leg.arrive))continue;
      // Query dates are controller requirements. Explicit conflicting service
      // dates in this exact source entry cannot be downgraded to "unknown".
      const dates=serviceDateEvidence(label,{depart:leg.depart,arrive:leg.arrive,departureDateExact:expected.departureDateExact??null,sourceText:text});if(!dates.valid)continue;
      return {receiptId:r.receiptId||r.receipt_id||p.receiptId||null,quote:label,link:target,serviceCode:code,fromCity,toCity,fromText:endpoints.fromText,toText:endpoints.toText,providerDepartureDateExact:dates.providerDepartureDateExact,arrivalDateExact:dates.arrivalDateExact,...(dates.departureDateBasis?{departureDateBasis:dates.departureDateBasis}:{}),...(dates.arrivalDateBasis?{arrivalDateBasis:dates.arrivalDateBasis}:{}),requestedDepartureDateExact:expected.departureDateExact??null,verification:'provider_reference_not_booking'};
    }
  }
  return null;
}
const transportBacked=(...args)=>transportEvidence(...args)!==null;
function transportSources(option,r,context){
  const window=journeyWindow(r),stored=context?.artifacts?.['04'],receipts=[...(Array.isArray(context?.transportReceipts)?context.transportReceipts:[]),...(!stored?.stale&&Array.isArray(stored?.resourceReceipts)?stored.resourceReceipts:[])];
  // A serialized sourceDates field/marker is never evidence. Revalidate the
  // exact source entry from controller-owned current/stored task receipts.
  const early=context?.preScenicTransport===true||stored?.transportStage==='before_scenic_counts',backDate=early&&r.travelTimeIncluded===true?(r.returnDateExact||null):window.returnDepartureDate;
  return {outbound:transportEvidence(option?.outbound,receipts,{fromCity:r.departCity,toCity:r.destination,departureDateExact:window.outboundDate}),return:transportEvidence(option?.return,receipts,{fromCity:r.destination,toCity:r.departCity,departureDateExact:backDate})};
}
const sourceStamp=(date,time)=>typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&minute(time)!==null?Date.parse(date+'T00:00:00Z')+minute(time)*60000:null;
function transportIssues(option,r,context=null){
  const problems=[],limit=deadline(r),leg=option?.return,source=transportSources(option,r,context),outArrive=sourceStamp(source.outbound?.arrivalDateExact,option?.outbound?.arrive),backDepart=sourceStamp(source.return?.providerDepartureDateExact,leg?.depart),backArrive=sourceStamp(source.return?.arrivalDateExact,leg?.arrive);
  const departure=parseBoundary(r.departureAt,{kind:'departure'}),arrival=parseBoundary(r.arrivalAt,{kind:'arrival'}),window=journeyWindow(r);
  if(r.travelTimeIncluded===true&&(context?.preScenicTransport||context?.artifacts?.['04']?.transportStage==='before_scenic_counts')){
    const last=calendar(r).at(-1)?.date,lastEnd=last?sourceStamp(last,'23:59')+60000:null;
    if(lastEnd!==null&&backArrive!==null&&backArrive>=lastEnd)problems.push('返程实际到达已超出包含往返的全程最后一天，不能采用或按最后一天发车伪装成当日已返校。');
  }
  const violatesBoundary=(actual,boundary,kind)=>{const at=sourceStamp(boundary.date,boundary.time),before=/之前|以前|不晚于|最晚|(?:点|时|:\d{2})(?:\d{1,2}分?|半|一刻|三刻)?\s*前/.test(boundary.raw||''),after=/之后|以后|不早于|最早|(?:点|时|:\d{2})(?:\d{1,2}分?|半|一刻|三刻)?\s*后/.test(boundary.raw||'');return before?actual>at:after?actual<at:kind==='arrival'?actual>at:actual!==at;};
  if(outArrive!==null&&arrival.status==='resolved'&&violatesBoundary(outArrive,arrival,'arrival'))problems.push(`去程来源明确${source.outbound.arrivalDateExact} ${option.outbound.arrive}到达，不符合${arrival.date} ${arrival.time}抵达要求，不能忽略来源日期后采用。`);
  if(backDepart!==null&&departure.status==='resolved'&&violatesBoundary(backDepart,departure,'departure'))problems.push(`返程来源明确${source.return.providerDepartureDateExact} ${leg.depart}出发，不符合${departure.date} ${departure.time}离开要求，不能仅比较钟点后采用。`);
  if(outArrive!==null&&backDepart!==null&&outArrive>=backDepart)problems.push('去程真实来源到达日期时刻晚于或等于返程出发，不能完成目的地活动和转场，不能采用这套交通。');
  if(context){
    const count=dayCount(r),out=option?.outbound,back=option?.return;
    if(r.travelTimeIncluded===true&&count===1&&!Number.isInteger(r.tripDays)){
      const start=minute(out?.depart),end=minute(back?.arrive);
      if(start===null||end===null)problems.push('半天且包含往返的交通组合缺少起止钟点，尚不能核对是否落在已明确的半天内。');
      else if(clockAllowed(context,1,start,end)!==true)problems.push('这套参考交通的起止钟点不在用户明确的半天时段内，不能擅自扩为全天；适用日期与实际接驳仍待核实。');
    }
    if(r.travelTimeIncluded===true&&count>1&&!Number.isInteger(r.tripDays)){
      const start=minute(out?.depart),end=minute(back?.arrive);
      if(scopeFor(context,1).partial&&(start===null||clockAllowed(context,1,start,start+1)!==true))problems.push('去程参考出发钟点未落在首日明确的半天内，不能采用这套组合。');
      if(scopeFor(context,count).partial&&(end===null||clockAllowed(context,count,Math.max(0,end-1),end||1)!==true))problems.push('返程参考到达钟点未落在末日明确的半天内，不能采用这套组合。');
    }
    const fixed=sessions.fixedReview(context,[]).sessions.filter(s=>s.required&&s.interval);
    for(const s of fixed){
      if(outArrive!==null&&outArrive>=s.interval.start)problems.push(`去程来源明确${source.outbound.arrivalDateExact} ${out.arrive}才到达，晚于或等于${s.resolvedDate}“${s.venue}”固定场次${s.start}开始，不能采用这套组合；未推断到达当天。`);
      if(backDepart!==null&&backDepart<=s.interval.end)problems.push(`返程来源明确${source.return.providerDepartureDateExact} ${back.depart}已出发，早于或等于${s.resolvedDate}“${s.venue}”固定场次${s.end}结束，不能采用这套组合；原场次意向保留。`);
      const backStart=minute(back?.depart),outEnd=minute(out?.arrive);
      if(window.returnDepartureDate===s.resolvedDate&&backStart!==null&&backStart<s.endMinutes)problems.push(`返程参考${back.depart}早于${s.resolvedDate}“${s.venue}”固定场次${s.end}结束，不能采用这套组合；班次适用日期与到站接驳仍须核实。`);
      if(window.outboundDate===s.resolvedDate&&outEnd!==null&&outEnd>s.startMinutes)problems.push(`去程参考${out.arrive}到达已晚于${s.resolvedDate}“${s.venue}”固定场次${s.start}开始，不能采用这套组合；适用日期与转场仍须核实。`);
      if(window.returnDepartureDate===s.resolvedDate&&backStart!==null&&backStart===s.endMinutes)problems.push(`返程参考发车与“${s.venue}”固定场次结束同刻，尚无转场和进站时间，不能作为可采用组合。`);
      if(window.outboundDate===s.resolvedDate&&outEnd!==null&&outEnd===s.startMinutes)problems.push(`去程参考到站与“${s.venue}”固定场次开始同刻，尚无出站与转场时间，不能作为可采用组合。`);
    }
  }
  if(leg&&backDepart===null&&departure.status==='resolved'&&window.returnDepartureDate===departure.date){
    const clock=minute(leg.depart);
    if(clock===null)problems.push(`返程出发时刻缺失，尚不能核对你明确的${departure.date} ${departure.time}离开要求。`);
    else if(clock!==departure.minutes)problems.push(`返程参考出发${leg.depart}与你明确的${departure.date} ${departure.time}离开要求不一致，不能擅自改动。`);
  }
  if(!limit||!limit.resolved||!leg)return problems;
  const arrive=minute(leg.arrive),depart=minute(leg.depart);
  const returnDate=window.returnDepartureDate;
  if(returnDate&&limit.date<returnDate||window.activityEndDate&&limit.date<window.activityEndDate)problems.push('返校截止早于实际返程日期或研学结束日期，需要修改日期或返校要求。');
  if(returnDate===limit.date&&arrive!==null&&(arrive>limit.minutes||depart!==null&&arrive<depart))problems.push(`返程参考到达${leg.arrive}已晚于${limit.time}返校截止，且尚未计到校接驳，不能采用这套交通。`);
  if(backArrive!==null&&backArrive>sourceStamp(limit.date,limit.time))problems.push(`返程来源明确${source.return.arrivalDateExact} ${leg.arrive}才到达，已晚于${limit.date} ${limit.time}返校截止，且尚未计到校接驳，不能采用这套交通。`);
  return problems;
}
function sanitizeDays(state,days){
  const overlaid=sessions.overlaySessions(state,days);days=overlaid.days;
  const reserved=sessions.fixedReview(state,[]).sessions.filter(s=>s.required&&s.resolvedDay&&s.interval);
  const known=[...new Set([...(state.selectedSpots||[]),...(state.dailyPlan?.catalog||[]).map(x=>x.name),...(state.artifacts?.['03']?.result?.data?.candidates||[]).map(x=>x.name)].filter(x=>typeof x==='string'&&x))];
  const previous=state.routeProgress?.days||[],seen=new Set();
  for(const day of previous)for(const e of day.events||[])for(const name of require('./venue-identity.cjs').matchingVenueNames(e.name,known))seen.add(name);
  const issues=[...overlaid.issues],out=[],boundaries=checkEventWindows(state.requirements,days),returnLimit=deadline(state.requirements),journey=journeyWindow(state.requirements),source=transportSources(state.recommendedTransport,state.requirements,state),actualArrival=sourceStamp(source.outbound?.arrivalDateExact,state.recommendedTransport?.outbound?.arrive),actualDeparture=sourceStamp(source.return?.providerDepartureDateExact,state.recommendedTransport?.return?.depart);
  for(const day of days){
    const sameDay=new Set(),events=[];
    const reservedTravelDay=require('./transport-activity.cjs').isTravelDay(state,day.day);
    const profile=routineProfile(state,day.day),routine=profile?.value;
    const protectedTimes=routine?daily.protectedWindows(routine):[];
    let pendingActivities=false;
    for(const[eventIndex,rawEvent]of day.events.entries()){
      const e=typeof rawEvent.verification==='string'?{...rawEvent,verification:safeDayNote(rawEvent.verification)}:rawEvent;
      const fixed=sessions.trustedFixedEvent(state,day,e);
      const matches=require('./venue-identity.cjs').matchingVenueNames(e.name,known),repeated=matches.find(name=>seen.has(name)&&!sameDay.has(name));
      const otherFixed=!fixed&&state.requirements.allowRepeatSites!==true&&reserved.find(s=>s.resolvedDay!==day.day&&(e.venue===s.venue||e.name.includes(s.venue)));
      if(otherFixed){issues.push(`第${day.day}天“${e.name}”已预留在第${otherFixed.resolvedDay}天固定场次，未重复提前安排；用户原场馆意向保留。`);continue;}
      if(repeated&&!fixed&&state.requirements.allowRepeatSites!==true){issues.push(`第${day.day}天重复安排“${repeated}”，已撤出该时段并保留待补充，未用新场馆替换。`);continue;}
      const start=minute(e.start),end=minute(e.end),meal=(e.kind==='meal'&&/餐|饭/.test(e.name))||/^(?:用|吃)?(?:早餐|午餐|晚餐|早饭|午饭|晚饭)(?:时间|时段)?$/.test(e.name),sleep=(/^(?:rest|sleep)$/.test(e.kind||'')&&/睡眠|睡觉|休息|午休/.test(e.name))||/^(?:睡眠|睡觉|休息|午休)(?:时间|时段)?$/.test(e.name);
      const transport=/transport|traffic|交通|乘车/.test(e.kind||'');
      if(reservedTravelDay&&!meal&&!sleep&&!transport){issues.push(`第${day.day}天为交通日，全天不安排景点；“${e.name}”意向保留待调整，未挤占用餐休息。`);continue;}
      const actualDate=day.date||calendar(state.requirements).find(d=>d.day===day.day||d.dayIndex===day.day)?.date,activityStart=sourceStamp(actualDate,e.start),activityEnd=sourceStamp(e.endDate||actualDate,e.end);
      if(!state.journeyScope&&!fixed&&!meal&&!sleep&&!transport&&(actualArrival!==null&&activityStart!==null&&activityStart<=actualArrival||actualDeparture!==null&&activityEnd!==null&&activityEnd>=actualDeparture)){
        events.push({...e,start:null,end:null,verification:'供应方明确抵离日期与原活动时刻冲突，已撤回时刻并保留意向；接驳待核实'});matches.forEach(n=>sameDay.add(n));pendingActivities=true;issues.push(`第${day.day}天“${e.name}”不在供应方明确抵离日期窗口内，已保留意向并撤回具体时刻。`);continue;
      }
      if(!state.journeyScope&&transport&&start!==null&&end!==null){
        const claimed=Object.entries({outbound:state.recommendedTransport?.outbound,return:state.recommendedTransport?.return}).find(([,l])=>(l?.train||l?.name)&&e.name.includes(l.train||l.name));
        const proof=claimed&&source[claimed[0]],l=claimed?.[1];
        if(proof&&(proof.providerDepartureDateExact&&actualDate!==proof.providerDepartureDateExact||proof.arrivalDateExact&&(e.endDate||actualDate)!==proof.arrivalDateExact)){
          events.push({...e,start:null,end:null,verification:'交通来源实际出发或到达日期与本行日程不符，已撤回钟点并保留交通意向'});pendingActivities=true;issues.push(`第${day.day}天“${e.name}”不能把来源明确跨日交通压成同日，具体时刻已撤回。`);continue;
        }
      }
      if(!fixed&&!meal&&!sleep&&!transport&&clockAllowed(state,day.day,start,end)===false){
        events.push({...e,start:null,end:null,verification:'原建议时刻超出用户明确的研学时段，已撤回时刻并保留意向，待调整'});matches.forEach(n=>sameDay.add(n));pendingActivities=true;issues.push(`第${day.day}天“${e.name}”超出用户明确的研学时段，已保留意向并撤回时刻。`);continue;
      }
      const boundaryViolation=boundaries.violations.find(v=>v.day===day.day&&v.eventIndex===eventIndex);
      if(boundaryViolation&&!fixed){events.push({...e,start:null,end:null,verification:'原活动时刻不符明确抵达或离开边界，已撤回时刻并保留意向，待重新安排'});matches.forEach(n=>sameDay.add(n));pendingActivities=true;issues.push(`第${day.day}天“${e.name}”的原建议时刻不符明确抵离时间，已保留意向并撤回时刻。`);continue;}
      if(transport&&state.requirements.travelTimeIncluded===false){
        const window=journeyWindow(state.requirements),outbound=state.recommendedTransport?.outbound,back=state.recommendedTransport?.return;
        const outCode=outbound?.train||outbound?.name,backCode=back?.train||back?.name;
        const isOut=outCode&&e.name.includes(outCode)||/去程|出发前往|赴目的地/.test(e.name),isBack=backCode&&e.name.includes(backCode)||/返程|返回出发地|返校交通/.test(e.name);
        const expected=isOut?window.outboundDate:isBack?window.returnDepartureDate:null;
        if(expected&&day.date&&expected!==day.date){issues.push(`第${day.day}天的城际去返程日期不属于本研学日，已移出活动日；真实交通仍单列在${expected}。`);continue;}
      }
      if(transport&&!state.journeyScope&&!state.recommendedTransport&&(start!==null||end!==null)){
        events.push({...e,start:null,end:null,verification:'没有来源对应的交通时刻，已撤回精确时间；实际接驳与交通窗口待核实'});pendingActivities=true;issues.push(`第${day.day}天无来源的精确交通时刻已撤回，交通仍待核实。`);continue;
      }
      if(state.planningPolicy?.unallocated==='leave_blank'&&!fixed&&!matches.length&&!meal&&!sleep&&!transport){issues.push(`第${day.day}天未获用户选择的填充活动已撤出，按要求留白待安排。`);continue;}
      if(routine&&(meal||sleep)&&!matches.length)continue; // Insert the user-confirmed windows below.
      if(!fixed&&routine&&start!==null&&end!==null&&end>start&&protectedTimes.some(w=>Math.max(start,w.start)<Math.min(end,w.end))&&!/transport|traffic|交通|乘车/.test(e.kind||'')){
        if(!profile.confirmed&&matches.some(n=>state.selectedSpots?.includes(n))){
          events.push({...e,start:null,end:null,verification:'原建议时段挤占餐休，已撤回具体时间；保留用户所选场馆意向，待重新安排'});pendingActivities=true;matches.forEach(n=>sameDay.add(n));issues.push(`第${day.day}天已选场馆的具体时间挤占餐休，已撤回时刻但保留意向。`);continue;
        }
        events.push({...e,start:null,end:null,verification:'原时刻挤占用餐休息，已撤回钟点并保留所选活动；需改时段或明确取消'});pendingActivities=true;matches.forEach(n=>sameDay.add(n));
        issues.push(`第${day.day}天“${e.name}”挤占${profile.confirmed?'已确认':'建议保护的'}用餐休息，已撤回钟点并保留意向，需重新安排。`);continue;
      }
      if(!fixed&&state.dailyPlan?.confirmed&&matches.length){
        const slots=state.dailyPlan.days?.[day.day]||{},allowed=Object.values(slots).flatMap(x=>x.names||[]);
        if(matches.some(n=>!allowed.includes(n))){issues.push(`第${day.day}天“${e.name}”不在该日确认名单中，已撤出，其他日期不替换。`);continue;}
        if(start!==null&&end!==null){const windows=daily.activityWindows(state,day.day),fits=Object.entries(slots).some(([period,slot])=>slot.names?.some(n=>matches.includes(n))&&windows[period]&&start>=windows[period].start&&end<=windows[period].end&&end>start);if(!fits){events.push({...e,start:null,end:null,verification:'原时刻不符用户确认时段，已撤回钟点并保留场馆意向，需重新安排'});matches.forEach(n=>sameDay.add(n));pendingActivities=true;issues.push(`第${day.day}天“${e.name}”不在用户确认的时段内，已撤回钟点并保留意向待调整。`);continue;}}
      }
      if(!fixed&&state.dailyPlan?.confirmed&&!matches.length&&!meal&&!sleep&&/博物馆|展览馆|科技馆|纪念馆|实践基地|研学基地|景区|公园|动物园/.test(e.name)){issues.push(`第${day.day}天新增了未确认场馆“${e.name}”，已撤出，等待用户选择。`);continue;}
      if(!fixed&&matches.length&&!state.journeyScope&&!state.recommendedTransport&&!require('./transport-activity.cjs').sameCityTrip(state)&&state.requirements.travelTimeIncluded===true&&(day.day===1||day.day===dayCount(state.requirements))){
        events.push({...e,start:null,end:null,verification:'首末日城际交通未核实，本活动仅保留意向，时段待安排'});pendingActivities=true;
      }else events.push(e);
      for(const name of matches)sameDay.add(name);
    }
    sameDay.forEach(n=>seen.add(n));
    const removed=issues.some(x=>x.startsWith('第'+day.day+'天'));
    if(routine)for(const[key,label]of Object.entries({breakfast:'早餐',lunch:'午餐',dinner:'晚餐',nap:'午休',sleep:'休息'}))if(routine[key]){
      const [start,end]=routine[key].split('-');
      const scope=scopeFor(state,day.day);
      if(scope.partial&&(!profile.confirmed||clockAllowed(state,day.day,minute(start),minute(end))!==true))continue;
      // A daily routine protects a possible window; it is not evidence that
      // the group remains away overnight after its last activity/return day.
      if(key==='sleep'&&minute(end)<minute(start)&&day.day===dayCount(state.requirements)&&(state.requirements.travelTimeIncluded!==false||!day.date||!journey.returnDepartureDate||journey.returnDepartureDate<=day.date))continue;
      if(returnLimit?.resolved&&(day.date===returnLimit.date||day.day===returnLimit.dayIndex)&&(minute(start)>=returnLimit.minutes||minute(end)>returnLimit.minutes||minute(end)<minute(start))){issues.push(`第${day.day}天${label}作息窗口不在明确返校截止前，未自动排入；原作息记录保留。`);continue;}
      if(!profile.confirmed&&events.some(e=>sessions.trustedFixedEvent(state,day,e)&&minute(e.start)!==null&&minute(e.end)!==null&&Math.max(minute(start),minute(e.start))<Math.min(minute(end),minute(e.end)))){issues.push(`第${day.day}天${label}建议与用户固定场次重叠，未自动移动固定场次；餐休需重新确认。`);continue;}
      events.push({start,end,name:label,kind:/sleep|nap/.test(key)?'rest':'meal',verification:profile.confirmed?'用户确认作息；实际可执行性仍须与交通核对':'团队作息建议，尚未经用户确认；交通与实际地点仍待核实'});
    }
    events.sort((a,b)=>(minute(a.start)??1440)-(minute(b.start)??1440));
    const explicitBlank=state.dailyPlan?.confirmed&&daily.PERIODS.every(k=>daily.targetsFor(state,day.day)[k]===0);
    const modelNote=safeDayNote(day.note);
    let note=explicitBlank?'按用户确认的0景点目标留白；用餐、休息及必要交通保留。':[modelNote,removed?'已撤出不符条件的活动，对应时段待补充或调整。':'',pendingActivities?'到达或离开窗口尚不能支持原时段，本日活动仅保留意向，时段待安排。':''].filter(Boolean).join('\n');
    if(state.planningPolicy?.unallocated==='leave_blank'&&!events.some(e=>!basicRoutineEvent(e)&&!/transport|traffic|交通/.test(e.kind||''))&&!explicitBlank)note='活动资料不足，按要求留白待安排；三餐休息采用待确认建议。';
    if(reservedTravelDay)note='交通日：全天不安排景点，保留必要交通、用餐与休息。';
    out.push({...day,events,...(note?{note}:{})});
  }
  const reconciled=require('./itinerary-quality.cjs').reconcileRoutine(state,out);
  return {days:reconciled.days,issues:[...new Set([...issues,...reconciled.issues])]};
}
function quotedPrice(row,receipts){
  const source=row.source;
  if(!source||typeof source!=='object'||typeof source.receiptId!=='string'||typeof source.quote!=='string'||!source.quote||source.quote.length>250)return false;
  const r=receipts.find(x=>x.receiptId===source.receiptId||x.receipt_id===source.receiptId);if(!r)return false;
  const p=r.payload||r;if(p.ok!==true||!isUsableResourceReceipt(p))return false;
  const quote=source.quote,text=receiptText(r),name=row.name||row.itemName;
  if(typeof name!=='string'||!name||!quote.includes(name)||!text.includes(quote))return false;
  const at=text.indexOf(quote),lineStart=Math.max(text.lastIndexOf('\n',at),text.lastIndexOf('。',at))+1,lineEndAt=text.indexOf('\n',at+quote.length),context=text.slice(lineStart,lineEndAt<0?text.length:lineEndAt);
  if(/预算|目标|假设|示例|例如|估算|预估|非(?:实际)?报价|并非.{0,5}报价|待报价|未报价|暂无报价|无报价|查不到|未找到/.test(context))return false;
  const claim=quote.slice(quote.indexOf(name)+name.length).split(/[，,；;。\n]/)[0];
  if(/预算|目标|假设|示例|例如|估算|预估|非(?:实际)?报价|待报价|未报价|暂无报价|无报价|查不到|未找到/.test(claim))return false;
  const perPerson=/人均|每人|单人|每位|每名|每人次|[／/]\s*(?:人|位)|元\s*(?:每|一)\s*人/.test(claim),groupTotal=/全团(?:总|合计|共)?|团体总|整团|总额|总共|合计/.test(claim);
  const nonHumanUnit=/(?:[／/]\s*(?:间|房|辆|车|份|桌|单|套)|每(?:间|房|辆|车|份|桌|单|套)|间夜|房晚)/.test(claim);
  if(row.basis==='per_person'&&(!perPerson||nonHumanUnit))return false;
  if(row.basis==='group_total'&&(!groupTotal||nonHumanUnit))return false;
  if(row.basis==='per_table'||row.basis==='per_table_meal'){
    const rate=require('./cost-quantities.cjs').tablePricing(claim);
    const qualification=quote+'\n'+context;
    if(!['per_table','per_table_meal'].includes(rate.unit)||perPerson||row.basis==='per_table_meal'&&rate.unit!=='per_table_meal'||/仅限|限(?:学生|教师|儿童|成人|工作日|平日|周末|周[一二三四五六日天]|节假日|会员|首单)|(?:工作日|平日|周末|节假日)(?:专享|限定|适用)|凭|持.{0,8}(?:证|券)|满.{0,6}(?:减|免)|优惠券|(?:\d+|[一二两三四五六七八九十百]+)\s*(?:桌|人|位|份)\s*(?:起订|起定|起售|起用)|(?:最低|至少)\s*(?:\d+|[一二两三四五六七八九十百]+)\s*(?:桌|人|位|份)/.test(qualification))return false;
    // A table capacity is not a table price. Mixed per-person/table prices
    // need an unambiguous source excerpt before any confirmed multiplication.
    const amounts=[...claim.matchAll(/(?:[¥￥]\s*)?(\d+(?:\.\d+)?)\s*(?:元|块)/g)].map(m=>Number(m[1]));
    if(!amounts.length||amounts.some(n=>n!==row.amount))return false;
  }
  // A range/floor/conditional promotion cannot be summed as a fixed quote.
  if(/(?:\d|元|块)\s*(?:起|以上|以下|至|到|[-—~～])|起价|最低|不免费|非免费|不免票|未免票/.test(claim))return false;
  if(row.amount===0){
    if(/以下|以上|未满|年满|限|仅|凭|持|儿童|老人|学生/.test(claim))return false;
    return !/[¥￥]\s*[1-9]|[1-9][0-9.]*\s*元/.test(claim)&&(/免费|免票/.test(claim)||moneyPattern(0).test(claim));
  }
  return typeof row.amount==='number'&&Number.isFinite(row.amount)&&row.amount>0&&moneyPattern(row.amount).test(claim);
}
function review(state){
  const conflicts=[],pending=[],unallocated=[];const limit=deadline(state.requirements);
  const window=journeyWindow(state.requirements);
  if(state.requirements.returnBy&&!limit?.resolved)pending.push('返校要求尚不能唯一对应到具体日期和时刻，需要确认后才能查具体返程。');
  if(state.recommendedTransport)conflicts.push(...transportIssues(state.recommendedTransport,state.requirements,state));
  if(state.recommendedTransport&&!state.journeyScope){const source=transportSources(state.recommendedTransport,state.requirements,state);if(!source.outbound?.arrivalDateExact||!source.return?.providerDepartureDateExact||!source.return?.arrivalDateExact)pending.push('供应方实际去程到达、返程出发或返程到达日期仍有缺项，不能把查询日期或模型sourceDates当作实际日期。');}
  if(limit?.resolved&&(window.activityEndDate&&limit.date<window.activityEndDate||window.returnDepartureDate&&limit.date<window.returnDepartureDate))conflicts.push('返校截止早于当前研学结束或实际返程日期，需要修改日期或返校要求。');
  const days=state.artifacts['05']?.result?.data?.days||[];
  const fixed=sessions.fixedReview(state,days);conflicts.push(...fixed.conflicts);pending.push(...fixed.pendingChecks);
  const eventWindows=checkEventWindows(state.requirements,days,{recommendedTransport:state.recommendedTransport});conflicts.push(...eventWindows.conflicts);
  for(const day of days){
    const explicitBlank=state.dailyPlan?.confirmed&&daily.PERIODS.every(k=>daily.targetsFor(state,day.day)[k]===0);
    if(!explicitBlank&&/待补充|待安排/.test(day.note||''))unallocated.push(day.day);
    if(limit?.resolved&&day.day===limit.dayIndex){
      for(const e of day.events||[]){
        const start=minute(e.start),end=minute(e.end);if(basicRoutineEvent(e))continue;
        if(start!==null&&end!==null&&end<start)conflicts.push(`第${day.day}天“${e.name}”跨至次日${e.end}，晚于本日${limit.time}返校截止。`);
        else if(end!==null&&end>limit.minutes||start!==null&&start>limit.minutes)conflicts.push(`第${day.day}天“${e.name}”${end!==null?'结束于'+e.end:'开始于'+e.start}，超过${limit.time}返校截止。`);
      }
    }
  }
  if(!state.recommendedTransport)pending.push(require('./transport-activity.cjs').sameCityTrip(state)?'同城出行的接驳方式、上下车地点和团体用车仍待核实。':'尚无可采用且有来源的完整往返交通组合，不能确认首末日实际可用窗口。');
  else if(state.requirements.returnBy)pending.push('返程参考到站不等于到校，车站至学校的接驳与缓冲仍待核实。');
  if(state.selectedSpots?.length)pending.push(`${state.requirements.groupSize?state.requirements.groupSize+'名师生':'本次师生团体'}的场馆开放、预约名额及讲解接待仍待核实。`);
  if(state.requirements.accessibilityNeeds?.length)pending.push('无障碍条件待逐项核实：'+state.requirements.accessibilityNeeds.join('、')+'；不能仅凭候选名称认定满足。');
  if(state.requirements.dietaryNeeds?.length)pending.push('餐食要求需由实际接待方确认：'+state.requirements.dietaryNeeds.join('、')+'；尚未取得确认。');
  if(state.requirements.pacePreference)pending.push('活动强度需结合实际步行和接驳核对：'+state.requirements.pacePreference);
  if(state.requirements.studentStage)pending.push('研学活动的学段适配与团体接待需确认：'+state.requirements.studentStage);
  const missingSelected=(state.selectedSpots||[]).filter(name=>!days.some(day=>day.events?.some(e=>e.name?.includes(name))));
  if(missingSelected.length)pending.push('以下已选场馆尚未安排，不能默默取消：'+missingSelected.join('、'));
  if(state.recommendedTransport)pending.push('往返参考价格不代表已取得全体师生同车次的余票。');
  const budget=state.artifacts['06']?.result?.data;
  if(budget?.summary?.comparison?.relation==='known_subtotal_above_limit')conflicts.push('已知方案内参考费用小计已超过明确预算上限；尚有缺项，不能按当前预算采用。');
  for(const item of budget?.missing||[])if(typeof item==='string')pending.push(item);
  pending.push(...eventWindows.pendingChecks);
  for(const day of days){
    const profile=routineProfile(state,day.day);if(!profile)continue;
    const windows=daily.protectedWindows(profile.value);
    for(const e of day.events||[]){
      if(basicRoutineEvent(e))continue;
      const start=minute(e.start),end=minute(e.end);if(start===null||end===null){pending.push(`第${day.day}天仍有活动或交通时刻待核实。`);continue;}if(end===start)continue;
      const spans=end<start?[{start,end:1440},{start:0,end}]:[{start,end}];
      const overlapping=windows.filter(w=>spans.some(s=>Math.max(s.start,w.start)<Math.min(s.end,w.end)));
      if(overlapping.length){
        const actual=/^(transport|traffic)$/.test(e.kind||'')&&require('./itinerary-quality.cjs').transportTimeline(state).find(l=>e.name?.includes(l.code)&&sourceStamp(day.date,e.start)===l.start&&sourceStamp(e.endDate||day.date,e.end)===l.end);
        if(actual&&overlapping.every(w=>!['sleep','nap'].includes(w.kind))){pending.push(`第${day.day}天${actual.code}经过用餐窗口，途中用餐需自备或向列车核实；不能当作目的地已订团餐。`);continue;}
        const message=`第${day.day}天“${e.name}”与${profile.confirmed?'已确认':'建议保护的'}用餐或睡眠重叠，须调整交通或作息。`;
        if(!profile.confirmed&&sessions.trustedFixedEvent(state,day,e))pending.push(message);else conflicts.push(message);
      }
    }
  }
  if(unallocated.length){const indexes=[...new Set(unallocated)].sort((a,b)=>a-b),ranges=[];let start=indexes[0],end=start;for(const x of indexes.slice(1)){if(x===end+1)end=x;else{ranges.push(start===end?String(start):start+'—'+end);start=end=x;}}ranges.push(start===end?String(start):start+'—'+end);pending.push(`第${ranges.join('、')}天仍有活动资料不足或时段待安排，共${indexes.length}天；日期条目齐全不表示活动已落实。`);}
  if(state.requirements.planningMode==='draft'&&!state.dailyPlan?.routine?.confirmed)pending.push(Number.isInteger(state.requirements.tripDays)?'草案采用团队三餐睡眠建议，尚需确认；不能用来保证当地接待时段。':'半天所在日期未自动排入全天三餐与过夜，实际餐休窗口仍需确认。');
  pending.push(...require('./itinerary-quality.cjs').report(state,days).issues);
  for(const v of require('./feasibility-evidence.cjs').venueChecks(state))if(v.status==='reference_conflict')pending.push(v.name+'（'+(v.date||'日期待明确')+'）：'+v.issues.join('；')+'。这是来源规则参考，需核实指定日期政策并调整。');
  return {conflicts:[...new Set(conflicts)],pendingChecks:[...new Set(pending)]};
}
module.exports={deadline,transportEvidence,transportBacked,transportIssues,sanitizeDays,quotedPrice,review,routineProfile};
