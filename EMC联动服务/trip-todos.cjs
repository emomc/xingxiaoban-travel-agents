'use strict';
const {createHash}=require('node:crypto');
function list(state){
 const quality=require('./itinerary-quality.cjs').report(state),feas=require('./feasibility-evidence.cjs'),items=[],add=(kind,title,detail,action,priority=2)=>{const id=createHash('sha256').update(kind+'\0'+title).digest('hex').slice(0,10);if(!items.some(x=>x.id===id))items.push({id,kind,title,detail,action,priority});};
 if(require('./ticket-plan.cjs').required(state)&&!require('./ticket-plan.cjs').review(state).ready)add('transport','补齐完整往返交通','还缺用户选择且日期、时刻、单人票价来源齐全的整套方案。','重新查询往返交通',1);
 if(quality.selection.missing.length)add('selection','补排已选景点',quality.selection.missing.join('、')+'尚未排入；原选择保留。','保留景点重新排时',1);
 const venues=feas.venueChecks(state),conflicts=venues.filter(x=>x.status==='reference_conflict'),pending=venues.filter(x=>x.status==='pending');
 if(conflicts.length)add('venue_conflict','调整场馆日期或接待冲突',conflicts.map(x=>x.name+'：'+x.issues.join('；')).join('\n'),'自己修改',1);
 if(pending.length)add('venue_policy','核实场馆开放与预约',pending.length+'项缺少可对应的开放/团体预约来源；不当作已确认开放。','核实场馆日期');
 else if(venues.length)add('venue_policy','确认指定日期与团体接待',venues.length+'项已有供应方规则参考；指定日期调整、团体预约和讲解名额仍须供应方确认。','核实场馆日期');
 const routes=feas.routeChecks(state),bad=routes.filter(x=>x.status==='reference_conflict'),unknown=routes.filter(x=>x.status==='pending');
 if(bad.length)add('route_conflict','调整转场时间冲突',bad.map(x=>x.text).join('\n'),'自己修改',1);
 if(unknown.length)add('route','核实场馆间转场',unknown.length+'组尚未取得可唯一对应地点的地图路线参考；用餐与休息不能算成行车时间。','核实转场');
 if(quality.selection.untimed.length)add('timing','完善景点具体钟点',quality.selection.untimed.join('、')+'只有时段意向，具体钟点仍待安排。','保留景点重新排时');
 const budget=state.artifacts?.['06']&&!state.artifacts['06'].stale?require('./budget-projection.cjs').budgetProjection(state,state.artifacts['06'].result?.data):null;
 if(budget?.missing?.length){const details=[...new Set(budget.missing.map(x=>require('./itinerary-display.cjs').humanCheck(x)))];add('budget','补齐费用与适用条件',details.slice(0,3).map(x=>x.length>100?x.slice(0,100)+'…':x).join('；')+(details.length>3?`。另有${details.length-3}项价格或计费适用条件待核实，完整记录随行程保留。`:''),'补查住宿餐饮报价');}
 if(quality.lodging&&!require('./cost-quantities.cjs').confirmedQuantities(state,'lodging').nightCount)add('lodging','确认住宿日期与数量',quality.lodging.text,'自己修改');
 return items.sort((a,b)=>a.priority-b.priority||a.kind.localeCompare(b.kind));
}
function text(state){const items=list(state),e=require('./feasibility-evidence.cjs'),valid=state.feasibility?.signature===e.signature(state),last=valid?state.feasibility.lastCheck:null,routes=e.routeChecks(state).filter(x=>x.map?.status==='reference');return ['当前待处理清单',last?`最近核实：${last.kind==='routes'?'地图路线':'场馆日期'}，本批处理${last.processed}项；未取得资料或未唯一定位${last.failed}项。`:'',...routes.slice(0,4).map(x=>x.text),routes.length?require('./osm-routing.cjs').ATTRIBUTION:'',...items.map((x,i)=>`${i+1}．${x.title}${x.priority===1?'【优先处理】':''}\n${x.detail}`),!items.length?'当前没有发现上述结构性缺口；团体预约、余量和成交条件仍以供应方确认结果为准。':'选择下方操作可处理对应问题，已有条件和景点选择保留。'].filter(Boolean).join('\n\n');}
function open(store,scope){const row=store.load(scope),s=row.state;if(s.awaiting?.kind!=='trip_todos')s.todoReturnState={awaiting:s.awaiting||null};s.awaiting={kind:'trip_todos'};s.lastReply=text(s);store.save(scope,s,row.revision);return store.envelope(scope,{done:true,status:'needs_input',awaitingUser:true,replyText:s.lastReply});}
function restore(state){if(state.awaiting?.kind==='trip_todos')state.awaiting=state.todoReturnState?.awaiting||null;delete state.todoReturnState;}
function actions(state){return [...new Set(list(state).map(x=>x.action).filter(x=>x!=='自己修改')),'自己修改','返回当前步骤'];}
module.exports={list,text,open,restore,actions};
