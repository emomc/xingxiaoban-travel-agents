'use strict';
const daily = require('./daily-planning.cjs');
const DISCUSS_CHOICE = '先提问或聊聊';

// Project only explicit UI choices. The workflow packet deliberately omits the
// full state snapshot; commands and candidate city labels are sufficient here.
function workflowInteractionOptions(packet) {
  if (!packet || packet.done !== true || packet.finished === true || ['word', 'excel'].includes(packet.exportKind)) return [];
  let state = packet.tripStateJson;
  try { if (typeof state === 'string') state = JSON.parse(state); } catch { return []; }
  const waiting = state?.awaiting;
  if (!waiting || typeof waiting !== 'object') return [];
  if(packet.status!=='needs_input'&&!(packet.status==='draft'&&waiting.kind==='draft_review'))return [];
  let labels = [];
  if(waiting.kind==='draft_review')labels=[require('./draft-handoff.cjs').ACCEPT,require('./draft-handoff.cjs').CONTINUE,require('./draft-handoff.cjs').VERIFY];
  else if(waiting.kind==='document_ready')labels=['生成Word文档','生成Excel表格',require('./draft-handoff.cjs').VERIFY,'结束'];
  else if(waiting.kind==='trip_todos')labels=require('./trip-todos.cjs').actions(state);
  else if (waiting.kind === 'daily_choices' && state.dailyPlan && !state.dailyPlan.manualEntry) {
    const plan = state.dailyPlan;
    const current = {day: waiting.day || plan.current?.day, period: waiting.period || plan.current?.period};
    const proposed = plan.days?.[current.day]?.[current.period]?.status === 'proposed';
    labels = ['后面都帮我选', '自己填写', DISCUSS_CHOICE, ...daily.availableOptions(state, current).map(x => x.name),
      ...(proposed ? ['确认本时段'] : []), '按目标帮我选', '景点换一批'];
  }
  else if (waiting.kind === 'route_repair') labels = ['保留景点重新排时',waiting.unresolved?.length&&!waiting.missing?.length?'取消无法安排的景点':'取消未排入景点','自己修改'];
  else if (waiting.kind === 'route_repair_cancel') labels = ['取消未排入景点','保留景点重新排时','自己修改'];
  else if (waiting.kind === 'route_repair_proposal') labels = ['使用调整后的参观时长','自己修改','取消需要缩短的景点'];
  else if (waiting.kind === 'daily_selection_adjust') labels = ['确认调整数量', '按原数量重新选'];
  else if (waiting.kind === 'daily_routine') labels = ['使用这份作息', '自己修改'];
  else if (waiting.kind === 'daily_travel_timing'&&!state.dailyPlan?.manualTimingEntry) labels = ['重新比选往返交通','自己填写'];
  else if (waiting.kind === 'daily_travel_days') labels = ['调整总天数','重新比选往返交通','按实际交通时段安排'];
  else if (waiting.kind === 'transport') {const rows=require('./transport-selection.cjs').choices(state);labels=rows.length?rows.slice(0,3).map((_,i)=>'方案'+(i+1)):['重新查询往返交通','自己修改'];}
  else if (waiting.kind === 'destination') labels = [...(Array.isArray(waiting.options) ? waiting.options.map(x => x?.city) : []), '自己填写'];
  else if (waiting.kind === 'daily_targets_confirm') labels = ['确认数量', '自己修改'];
  else if (waiting.kind === 'daily_review') labels = waiting.shortfallCount>0?['补充景点候选','调整景点数量','允许留白，确认每日景点','自己修改']:['确认每日景点','自己修改'];
  else if (waiting.kind === 'requirements' && (waiting.questionSpecs || []).some(x => x?.field === 'travelTimeIncluded')) labels = ['包含', '不包含', '自己填写'];
  if(!['draft_review','document_ready'].includes(waiting.kind)&&require('./draft-handoff.cjs').canContinue(state))labels.push(require('./draft-handoff.cjs').CONTINUE);
  if (labels.length) labels.push(DISCUSS_CHOICE);
  return [...new Set(labels.filter(x => typeof x === 'string').map(x => x.trim()).filter(x => x && x.length <= 100))].slice(0, 18).map(text => ({text}));
}

function workflowInteractionMode(packet) {
  if (!workflowInteractionOptions(packet).length) return '';
  let state = packet.tripStateJson;
  try { if (typeof state === 'string') state = JSON.parse(state); } catch { return ''; }
  return state?.awaiting?.kind === 'daily_choices' ? 'multiple' : 'single';
}

module.exports = {workflowInteractionOptions, workflowInteractionMode, DISCUSS_CHOICE};
