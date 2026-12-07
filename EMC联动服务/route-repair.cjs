'use strict';
const {matchingVenueNames} = require('./venue-identity.cjs');
const {selectionReview} = require('./itinerary-quality.cjs');
const clean = text => String(text || '').trim().replace(/[。！!\s]+$/u, '');
function unresolvedNames(state) {
  return [...new Set([...selectionReview(state).missing,...(state.awaiting?.unresolved || []),...(state.routeRepairProposal?.adjustments||[]).map(x=>x.name)])];
}
function cancellationIntent(state, message) {
  if (!['route_repair', 'route_repair_cancel', 'route_repair_proposal'].includes(state.awaiting?.kind)) return null;
  const text = clean(message), review = selectionReview(state);
  const missing = unresolvedNames(state);
  // A question, negation or cancellation of the whole trip has another scope.
  if (/[?？]|能不能|可不可以|不要取消|别取消|不取消|取消(?:行程|研学|规划|全部行程)/.test(text)) return null;
  const named = matchingVenueNames(text, review.expected);
  const remainder = named.reduce((value, name) => value.replaceAll(name, ''), text);
  if (named.length && /^(?:(?:请|麻烦|你|帮我|把|就|仅|只)\s*)*(?:取消|删掉|删除|不去)[、，,\s]*(?:(?:这个|这些|这处|景点|场馆|和|与|以及)[、，,\s]*)*(?:吧|好了|就行|就好)?$/.test(remainder)) return {names: named};
  if (/^(?:(?:请|麻烦|你|帮我|就|仅|只)\s*)*取消(?:所有|全部)?(?:未排入|没排入|未排进|没排进)(?:的)?(?:景点|场馆)$/.test(text)) return {names: missing};
  if (text === '取消无法安排的景点') return {names: missing};
  if (text === '取消需要缩短的景点') return {names: [...new Set((state.routeRepairProposal?.adjustments||[]).map(x=>x.name))]};
  if (!/^(?:(?:请|麻烦|你|帮我|就|仅|只)\s*)*(?:取消|删掉|删除)(?:它|这个|这处|这一处)?(?:吧|好了|就行|就好)?$/.test(text)) return null;
  if (missing.length === 1) return {names: missing};
  if (missing.length > 1) return {question: '尚未排入的景点有：' + missing.join('、') + '。要取消哪一处？请说“取消＋景点名”，或选择“取消未排入景点”取消这些未排入项；其他已选景点保留。'};
  return {question: '当前没有未排入的景点。要取消哪一处？请说“取消＋景点名”。'};
}
function applyCancellation(state, names) {
  const removed = [...new Set(names)], remove = new Set(removed);
  state.selectedSpots = (state.selectedSpots || []).filter(n => !remove.has(n));
  const plan = state.dailyPlan;
  if (plan) {
    plan.requiredSpots = (plan.requiredSpots || []).filter(n => !remove.has(n));
    plan.targets ||= {defaults: {}, overrides: {}};
    plan.targets.overrides ||= {};
    for (const [day, slots] of Object.entries(plan.days || {})) for (const [period, slot] of Object.entries(slots)) {
      const cancelled = (slot.names || []).filter(n => remove.has(n)), count = cancelled.length;
      if (!count) continue;
      const target = plan.targets.overrides[day]?.[period] ?? plan.targets.defaults?.[period] ?? slot.names.length;
      slot.names = slot.names.filter(n => !remove.has(n));
      slot.manualNames = (slot.manualNames || []).filter(n => !remove.has(n));
      slot.status = 'confirmed';
      plan.targets.overrides[day] ||= {};
      plan.targets.overrides[day][period] = Math.max(slot.names.length, target - count);
      slot.cancellation = {source: 'explicit_user_input', names: cancelled};
    }
    plan.version = (plan.version || 0) + 1;
  }
  state.routeRepairChanges ||= [];
  state.routeRepairChanges.push({action: 'cancel', names: removed, source: 'explicit_user_input'});
  state.routeRepairPrevious = null;
  state.routeRepairProposal = null;
  state.routeProgress = null;
  state.awaiting = null;
  state.conditionRevision++;
  state.localTransferNeedsRecheck = true;
  // Cancelling a venue does not cancel the user's selected round trip.
  for (const [id, artifact] of Object.entries(state.artifacts || {})) if (Number(id) >= 5) artifact.stale = true;
  return '已取消：' + removed.join('、') + '。对应时段的景点数量已同步减少，其他景点、作息及往返交通保留。';
}
function repairContext(state, request) {
  if (!state.routeRepairPrevious) return null;
  const days = state.routeRepairPrevious.filter(d => request?.expectedDays?.some(x => x.day === d.day));
  const review = selectionReview(state, state.routeRepairPrevious);
  return {missing: review.missing, untimed: review.untimed, previousDays: days,
    note: '保留已选场馆的完整名称，不使用简称；按已确认日期和时段补排。可给出明确标注的建议钟点，不能把建议当作开放、预约或交通已核实。无法安排须逐项说明原因，不默默删除或原样空转。'};
}
function rebuildConfirmedDraft(state) {
  const plan=state.dailyPlan;
  if(!plan?.confirmed||!plan.routine?.confirmed||(state.fixedSessions||[]).length) return {supported:false};
  const itinerary=require('./itinerary.cjs'),daily=require('./daily-planning.cjs'),clock=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
  const rows=[...(plan.catalog||[]),...(state.artifacts?.['03']?.result?.data?.candidates||[])];
  const selected=selectionReview(state).expected,assigned=Object.values(plan.days||{}).flatMap(slots=>Object.values(slots).filter(s=>s.status==='confirmed').flatMap(s=>s.names||[]));
  const duration=name=>Object.values(plan.days||{}).flatMap(slots=>Object.values(slots)).find(s=>s.names?.includes(name)&&s.visitMinutes?.[name]?.source==='user_confirmed_repair')?.visitMinutes[name]?.minutes??rows.find(r=>r.name===name&&Number.isFinite(r.suggestedMinutes)&&r.suggestedMinutes>0&&r.suggestedMinutes<=720)?.suggestedMinutes;
  // Never invent a visit length or silently allocate a previously unplaced
  // selection. Special/fixed-session routes remain on the model repair path.
  if(selected.some(n=>!assigned.includes(n)||!duration(n)))return {supported:false};
  const dates=itinerary.calendar(state.requirements),oldDays=state.artifacts?.['05']?.result?.data?.days||[];
  if(!dates.length)return {supported:false};
  const seen=new Set(),issues=[],unresolved=[],adjustments=[];
  const policySources=require('./feasibility-evidence.cjs').sources(state),policies=require('./feasibility-evidence.cjs').venueChecks(state);
  const minute=t=>Number(t.slice(0,2))*60+Number(t.slice(3));
  const days=dates.map(date=>{
    const day=date.dayIndex,old=oldDays.find(d=>d.day===day),windows=daily.activityWindows(state,day),slots=plan.days?.[day]||{};
    const events=(old?.events||[]).filter(e=>['meal','rest','sleep','transport','traffic'].includes(e.kind)).map(e=>({...e}));
    const blocked=daily.protectedWindows(daily.routineFor(state,day));
    for(const period of daily.PERIODS){
      const slot=slots[period];if(slot?.status!=='confirmed')continue;
      const window=windows[period];let cursor=window?.start;
      for(const name of slot.names||[]){
        if(!selected.includes(name))continue;
        if(seen.has(name)){unresolved.push(name);issues.push(name+'在多个日期时段重复选择，须明确保留哪一次。');continue;}
        seen.add(name);const minutes=Math.ceil(duration(name));
        const policy=policies.find(p=>p.name===name&&(p.day===day||p.day===null)),opening=policy?.openingText;
        const open=opening?[...opening.matchAll(/([0-2]?\d:[0-5]\d)\s*[-—至~～]\s*([0-2]?\d:[0-5]\d)/g)].map(m=>({start:minute(m[1].padStart(5,'0')),end:minute(m[2].padStart(5,'0'))})).filter(w=>w.end>w.start):[];
        let segments=window?(open.length?open:[window]).map(w=>({start:Math.max(cursor,w.start,window.start),end:Math.min(w.end,window.end)})).filter(w=>w.end>w.start):[];
        for(const gap of blocked)segments=segments.flatMap(w=>gap.start>=w.end||gap.end<=w.start?[w]:[{start:w.start,end:Math.min(w.end,gap.start)},{start:Math.max(w.start,gap.end),end:w.end}].filter(x=>x.end>x.start));
        let fitted=segments.find(w=>w.end-w.start>=minutes),visitMinutes=minutes;
        // Only propose a shorter suggested visit where an identified venue's
        // sourced opening reference truncates this slot. Never silently adopt
        // it or squeeze multiple venues to satisfy a numeric target.
        if(!fitted&&opening&&(slot.names||[]).length===1&&!slot.visitMinutes?.[name]){
          const longest=[...segments].sort((a,b)=>(b.end-b.start)-(a.end-a.start))[0];
          if(longest&&longest.end-longest.start>=30){fitted=longest;visitMinutes=longest.end-longest.start;adjustments.push({name,day,period,previousMinutes:minutes,suggestedMinutes:visitMinutes,start:clock(fitted.start),end:clock(fitted.end),reason:'本次保存的开放资料参考与已确认餐休窗口的交集，实际开放及活动适配仍待核实'});}
        }
        let start=fitted?.start,end=start+visitMinutes;
        if(!fitted){
          unresolved.push(name);issues.push(`第${day}天${daily.PERIOD_LABEL[period]}“${name}”建议参观${minutes}分钟，当前可用连续时段不足；保留选择，需改时段、时长或取消。`);
          events.push({name,kind:'activity',start:null,end:null,verification:'本时段无法容纳原建议参观时长，未压缩餐休或静默取消。'});continue;
        }
        events.push({name,kind:'activity',start:clock(start),end:clock(end),timeBasis:'controller_draft',verification:'按用户确认的日期、时段与建议参观时长重排的建议钟点；不代表场馆开放、团体预约或接驳已核实。'});
        cursor=end+30; // Planning buffer between same-period venues, not a map ETA.
      }
    }
    return {day,date:date.date,events,note:require('./transport-activity.cjs').isTravelDay(state,day)?'交通日全天留空，不安排景点。':old?.note||(!events.length?'用户未选景点，保留空白。':'按已确认景点重排的时间建议，开放和转场仍待核实。')};
  });
  // Source-backed closure/reservation conflicts are not erased by a new clock.
  const checkState={...state,artifacts:{...state.artifacts,'05':{result:{data:{days}}}}};
  for(const check of require('./feasibility-evidence.cjs').venueChecks(checkState,policySources))if(check.status==='reference_conflict'){
    unresolved.push(check.name);issues.push(check.name+'：'+check.issues.join('；'));
    for(const day of days)if(day.day===check.day)for(const event of day.events)if(event.name===check.name){event.start=null;event.end=null;event.verification='来源规则存在冲突：'+check.issues.join('；')+'；保留参观意向，须调整或取消。';}
  }
  return {supported:true,days,adjustments,issues:[...new Set(issues)],unresolved:[...new Set(unresolved)]};
}
function proposalText(state){
  return ['原建议参观时长与开放参考、用餐休息窗口放不下，以下是调整建议，尚未采用：',...(state.routeRepairProposal?.adjustments||[]).map(x=>`第${x.day}天${require('./daily-planning.cjs').PERIOD_LABEL[x.period]}｜${x.name}\n原建议${x.previousMinutes}分钟 → 拟调整为${x.suggestedMinutes}分钟（${x.start}—${x.end}）。`),...(state.routeRepairProposal?.issues||[]).map(x=>'仍需处理：'+x),'景点名称、日期和上午/下午分配保留，用餐睡眠及往返交通保留。开放资料只是来源参考，指定日期开放、预约、活动适配和实际转场仍待核实。','可接受这份时长调整，自己修改日期或时段，或取消需要缩短的景点。'].join('\n\n');
}
module.exports = {cancellationIntent, applyCancellation, repairContext, rebuildConfirmedDraft, unresolvedNames, proposalText};
