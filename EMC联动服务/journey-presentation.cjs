'use strict';
// Read-only presentation of the controller's saved business projection. No
// orchestrator import, ensure, state changes, model invocation or network call.
const {projectItinerary}=require('./itinerary-display.cjs');
function renderJourneySummary(state){
 const p=projectItinerary(state),field=label=>p.conditions.find(x=>x.label===label)?.value||'待明确',lines=['多城市研学讨论草案｜参考交通、团体接待、预约和全程费用仍须核实'];
 lines.push(`出发：${p.from}｜出发时间：${field('出发时间')}`,`实际研学时长：${p.actualDuration}｜往返交通口径：${field('往返交通口径')}`,`团队人数：${field('团队人数')}｜预算原话：${field('预算原话')}`,`最终返回城市：${field('最后返回城市')}｜研学方向：${field('研学方向')}`);
 if(field('交通口径原话')!=='待明确')lines.push('交通口径原话：'+field('交通口径原话'));
 lines.push('全程返校要求：'+field('返校要求'));
 for(const x of p.conditions.filter(x=>/^(?:末段|第\d+段)(?:抵达|出发)要求$/.test(x.label)))lines.push(x.label+'（用户约束）：'+x.value);
 const shown=new Set();
 for(const stop of p.stops){
  lines.push(`\n第${stop.order}站 · ${stop.city}｜停留意向：${stop.stay}`,stop.selected.length?'用户已选场馆意向：'+stop.selected.join('、'):'本城尚未选择活动，留白待安排。');
  for(const intent of stop.costIntents)lines.push(intent.label+'：'+intent.text);
  if(stop.routine.length)lines.push('本城团队作息意向（非当地作息事实）：',...stop.routine.map(x=>`${x.confirmed?'用户确认':'待确认建议'} ${x.label} ${x.value}`));
  if(stop.choices.length)lines.push('分时段景点意向：',...stop.choices.map(x=>`第${x.day}天${x.period}｜目标${x.target===null?'待明确':x.target+'个'}｜${x.names.join('、')||(x.target===0?'明确留白':'名单待补充')}｜${x.durationConflict?'超出当前时长，需调整':x.confirmed?'用户已确认的景点意向':'待用户确认'}`));
  for(const index of stop.days){const day=p.days.find(d=>d.day===index),part=day?.parts.find(d=>d.stopId===stop.stopId),events=part?.events||day?.events.filter(e=>e.stopId===stop.stopId)||[];shown.add(index);lines.push(`第${index}天 · ${stop.city}｜${part?.date?.iso||day?.date?.iso||'实际日期待明确'}${day?.scope?'｜'+day.scope+'半天':''}`);if(part?.note)lines.push(part.note);if(events.length)for(const event of events)lines.push(`${event.start||'时段待核实'}${event.end?'—'+event.end:''} ${event.name}${event.verification?'；'+event.verification:''}`);else lines.push(day?.note||'本城活动留白待安排；实际接待条件仍待核实。');}
  if(stop.checks.length)lines.push('本城待办：',...stop.checks.map(x=>'· '+x));
 }
 for(const day of p.days.filter(d=>!shown.has(d.day))){lines.push(`\n第${day.day}天｜${day.date?.iso||'实际日期待明确'}｜${day.cities.join('／')||'城市尚未分配'}`);if(day.note)lines.push(day.note);if(day.events.length)for(const event of day.events)lines.push(`${event.start||'时段待核实'}${event.end?'—'+event.end:''} ${event.name}`);else lines.push('活动或交通留白待安排。');}
 lines.push('\n分段交通｜选择只是意向，尚未购票或确认团体余量');
 for(const leg of p.legs){
  lines.push(`${leg.direction} ${leg.from} → ${leg.to}｜要求出发日期：${leg.date||leg.dateText||'待明确'}`,`${leg.selected?'已选意向':'候选参考或待核实'}：${leg.name}｜${leg.start||'出发时刻待核实'}—${leg.end||'到达时刻待核实'}｜供应方到达日期：${leg.arrivalDate||'待核实'}｜${leg.amount===null?'报价待核实':'参考 '+leg.amount+' '+leg.unit}`);
  for(const constraint of leg.constraints||[])lines.push(constraint.label+'（用户原话，不是供应方班次时刻）：'+constraint.text);
 }
 if(p.fixedSessions.length){lines.push('\n固定场次｜用户意向，供应方确认未知');for(const session of p.fixedSessions)lines.push(`${session.date||'日期待明确'}${session.day?'／第'+session.day+'天':''} ${session.start||'开始待明确'}—${session.end||'结束待明确'} ${session.venue||'场馆待明确'}｜${session.description||'内容待明确'}｜${session.required}${session.bookingClaim?'；用户预约声称（未核实）：'+session.bookingClaim:''}`);}
 lines.push('\n全程费用参考（缺价不按0元计）');
 for(const field of p.conditions.filter(x=>x.label.startsWith('预算范围 · ')||x.label==='参考费用覆盖说明'))lines.push(field.label+'：'+field.value);
 if(!p.fees.length)lines.push('尚无可核对的当前全程费用报价，不能据此认定预算达标。');
 for(const fee of p.fees)lines.push(`${fee.city?fee.city+'｜':''}${fee.category}｜${fee.name}：${fee.amount===null?'待报价':fee.amount+' '+fee.unit}${fee.referenceOnly||!fee.includedInPlan?'；候选单价，未计入方案小计':'；仅按已选方案和明确数量核算参考'}；${fee.verification}${fee.comparison?'；'+fee.comparison.text:''}`);
 if(p.totals.perPerson!==null)lines.push('已选项目已知参考人均小计：'+p.totals.perPerson+'元/人，尚非完整全程报价。');
 if(p.totals.group!==null)lines.push('已选项目团体已知参考小计：'+p.totals.group+'元，尚非完整全程报价。');
 lines.push('\n仍需核实',...p.checks.map(x=>'· '+(x.kind==='conflict'?'需调整：':'')+x.text),'· 用户选择不代表出票或预约成功。');
 if(p.links.length)lines.push('\n原始来源与跳转（价格、余量和适用条件以打开后为准）',...p.links.map(x=>x.label+'：'+x.url));
 return lines.join('\n').replace(/</g,'＜').replace(/>/g,'＞');
}
module.exports={renderJourneySummary};
