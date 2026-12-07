'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const travel=require('./transport-activity.cjs'),daily=require('./daily-planning.cjs'),guards=require('./guardrails.cjs'),itinerary=require('./itinerary.cjs');
const {workflowInteractionOptions}=require('./workflow-interaction.cjs');
function state(extra={}){return {requirements:{departCity:'呼和浩特',destination:'包头',travelDateExact:'2026-12-10',tripDays:5,travelTimeIncluded:true,arrivalAt:'2026年12月10日08:00抵达包头',departureAt:'2026年12月14日20:00离开包头',...extra},selectedSpots:[],artifacts:{},conditionRevision:0};}
function plan(s){daily.preflight(s);daily.handle(s,'使用这份作息');return daily.handle(s,'推荐轻松节奏');}
test('五天含往返首末日整日留空，数量只按中间三天算六处',()=>{
 const s=state(),v=travel.availability(s);assert.equal(v.wholeDay,true);assert.deepEqual(v.reservedDates,['2026-12-10','2026-12-14']);assert.equal(v.activityDates.length,3);const p=plan(s);assert.match(p.reply,/6个不同景点/);for(const d of [1,5])assert.deepEqual(daily.targetsFor(s,d),{AM:0,PM:0,EVENING:0});assert.equal(daily.scenicDemand(s,s.dailyPlan.targetProposal).total,6);assert.equal(s.dailyPlan.routine.value.lunch,'12:00-13:00');
});
test('跨夜去程包含抵达当天，跨夜返程包含发车及返回当天',()=>{
 const s=state({tripDays:10,arrivalAt:'2026年12月12日11:00抵达包头',departureAt:'2026年12月18日14:00离开包头'}),v=travel.availability(s);assert.deepEqual(v.reservedDates,['2026-12-10','2026-12-11','2026-12-12','2026-12-18','2026-12-19']);assert.equal(v.activityDates.length,5);assert.match(plan(s).reply,/10个不同景点/);
});
test('两天全部被交通占用时给出可执行调整选项，不继续推荐零景点',()=>{
 const s=state({tripDays:2,departureAt:'2026年12月11日20:00离开包头'}),p=daily.preflight(s);assert.equal(s.awaiting.kind,'daily_travel_days');assert.match(p.reply,/没有可安排景点/);assert.deepEqual(workflowInteractionOptions({done:true,status:'needs_input',tripStateJson:s}).map(x=>x.text),['调整总天数','重新比选往返交通','按实际交通时段安排','先提问或聊聊']);assert.equal(s.dailyPlan.searchProgress,undefined);
});
test('单日跨城也不自动放开上午或晚上，必须调整天数或明确选择实际窗口',()=>{
 const s=state({tripDays:1,departureAt:'2026年12月10日20:00离开包头'});assert.equal(daily.preflight(s).awaiting.kind,'daily_travel_days');assert.deepEqual(daily.targetsFor(s,1),{AM:0,PM:0,EVENING:0});
});
test('明确选择实际交通时段才放开边界日，其他偏好字段仍保留',()=>{
 const s=state({tripDays:2,departureAt:'2026年12月11日20:00离开包头'});s.planningPolicy={unallocated:'leave_blank'};daily.preflight(s);daily.handle(s,'按实际交通时段安排');assert.equal(s.planningPolicy.transportDays,'actual_window');assert.equal(s.planningPolicy.unallocated,'leave_blank');daily.handle(s,'使用这份作息');daily.handle(s,'推荐轻松节奏');daily.handle(s,'确认数量');assert.equal(daily.targetsFor(s,1).AM,1);assert.equal(daily.targetsFor(s,2).PM,1);
});
test('往返不计研学天数时交通在活动日期之外，不再重复扣掉纯研学首尾日',()=>{
 const s=state({travelTimeIncluded:false,activityStartDateExact:'2026-12-11',tripDays:3,returnDateExact:'2026-12-14'}),v=travel.availability(s);assert.equal(v.status,'resolved');assert.deepEqual(v.reservedDates,[]);assert.equal(v.activityDates.length,3);assert.match(plan(s).reply,/6个不同景点/);
});
test('纯研学日期与实际抵达日重叠时说明冲突，不把三天偷偷缩成两天',()=>{
 const s=state({travelTimeIncluded:false,activityStartDateExact:'2026-12-10',tripDays:3,returnDateExact:'2026-12-14'}),v=travel.availability(s);assert.equal(v.status,'conflict');assert.match(v.reason,/不含往返.*重叠/);assert.equal(s.requirements.tripDays,3);assert.equal(daily.preflight(s).resumeRole,'04');
});
test('同城研学保留活动日，不因为市内接驳清空整天',()=>{
 const s=state({destination:'呼和浩特'});assert.equal(travel.availability(s).required,false);daily.preflight(s);daily.handle(s,'使用这份作息');daily.handle(s,'推荐轻松节奏');daily.handle(s,'确认数量');assert.equal(daily.targetsFor(s,1).AM,1);
});
test('更换整日交通策略保留已选景点为待分配，并使旧路线失效',()=>{
 const s=state();s.planningPolicy={transportDays:'actual_window'};plan(s);daily.handle(s,'确认数量');const p=s.dailyPlan;p.days[1]={AM:{names:['合成甲馆'],status:'confirmed'}};s.selectedSpots=['合成甲馆'];p.confirmed=true;s.routeProgress={complete:true,days:[]};s.artifacts['05']={stale:false};delete s.planningPolicy.transportDays;daily.preflight(s);assert.deepEqual(s.selectedSpots,['合成甲馆']);assert.ok(p.requiredSpots.includes('合成甲馆'));assert.ok(p.unallocatedTransportSelections.some(x=>x.names.includes('合成甲馆')));assert.equal(p.days[1]?.AM,undefined);assert.equal(s.routeProgress,null);assert.equal(s.artifacts['05'].stale,true);
});
test('排程请求明确标记交通日无景点时段，不能让模型自行填满',()=>{
 const s=state();s.routeProgress=null;const req=itinerary.nextWindow(s),first=req.expectedDays[0];assert.deepEqual(first.periods,[]);assert.equal(first.transportDay,true);assert.match(first.note,/全天留空/);
});
test('路线安全校验撤出交通日景点但保留用餐休息和原始意向',()=>{
 const s=state();s.selectedSpots=['合成甲馆'];plan(s);const out=guards.sanitizeDays(s,[{day:1,date:'2026-12-10',events:[{name:'合成甲馆',kind:'activity',start:'14:00',end:'16:00'}]}]);assert.ok(!out.days[0].events.some(e=>e.name==='合成甲馆'));assert.ok(out.days[0].events.some(e=>e.kind==='meal'));assert.match(out.days[0].note,/交通日/);assert.deepEqual(s.selectedSpots,['合成甲馆']);
});
test('多城逐站按所属交通腿的明确跨日日期整日留空，不借其他站的钟点',()=>{
 const s=state();s.journeyScope={stopId:'b',expectedDays:[{day:3,date:'2026-12-12'},{day:4,date:'2026-12-13'},{day:5,date:'2026-12-14'}],transport:[{selected:true,direction:'inbound',candidate:{providerDepartureDateExact:'2026-12-11',arrivalDateExact:'2026-12-12'}},{selected:true,direction:'outbound',candidate:{providerDepartureDateExact:'2026-12-14',arrivalDateExact:'2026-12-15'}}]};assert.equal(travel.isTravelDay(s,3),true);assert.equal(travel.isTravelDay(s,4),false);assert.equal(travel.isTravelDay(s,5),true);s.journeyScope.localDays=[{localDay:1,globalDay:3,date:'2026-12-12'},{localDay:2,globalDay:4,date:'2026-12-13'}];assert.equal(travel.isTravelDay(s,1),true);assert.equal(travel.isTravelDay(s,2),false);
});
test('未选择或缺实际到达日的多城候选不冒充已确定的交通日期',()=>{
 const s=state();s.journeyScope={expectedDays:[{day:1,date:'2026-12-10'}],transport:[{selected:false,candidate:{providerDepartureDateExact:'2026-12-10',arrivalDateExact:'2026-12-10'}}]};assert.equal(travel.isTravelDay(s,1),false);s.journeyScope.transport[0].selected=true;s.journeyScope.transport[0].candidate.arrivalDateExact=null;assert.equal(travel.isTravelDay(s,1),false);
});
test('总控在交通占满时停在调整入口，补充天数和返程日后原行程继续',t=>{
 const {Store}=require('./core.cjs'),store=new Store(':memory:','whole-days-controller-synthetic-secret-000000'),id={tenantId:'test',actorId:'synthetic',conversationId:'whole-days-controller'},scope=store.scope(id);t.after(()=>store.db.close());let n=0,p;
 const send=text=>p=store.begin(id,text,'travel-day-'+(++n),p?{entryMode:'continue',tripId:p.tripId}:{});
 const drive=()=>{for(let i=0;i<12&&!p.done;i++)p=store.record(scope,p.taskId,{role:p.roleId,status:'draft',data:p.roleId==='01'?{requirementsPatch:{studyDirection:'文化'}}:{}});};
 send('2026年12月10日从呼和浩特去包头，20名师生，研学2天包含往返，方向学生动手实践，人均预算3000元。已确定2026年12月10日08:00抵达包头，2026年12月11日20:00离开包头返程。');drive();const trip=p.tripId;assert.equal(store.snapshot(scope).state.awaiting.kind,'daily_travel_days');assert.equal(store.db.prepare("SELECT count(*) n FROM tasks WHERE role='03'").get().n,0);
 send('调整总天数');assert.match(p.replyText,/直接填写实际全程天数/);send('改为5天，2026年12月14日20:00离开包头');drive();assert.equal(p.tripId,trip);assert.equal(store.snapshot(scope).state.requirements.tripDays,5);assert.equal(store.snapshot(scope).state.awaiting.kind,'daily_routine');assert.equal(store.snapshot(scope).state.requirements.destination,'包头');
});
test('多城单站明确允许实际时段时保存本站策略，不更改另一站或重复询问单城往返',()=>{
 const j=require('./journey-daily-planning.cjs'),routes=require('./journey-itinerary.cjs');
 const s={requirements:{departCity:'呼和浩特',travelDateExact:'2026-12-10',tripDays:4,travelTimeIncluded:true,planningMode:'guided'},journeyStops:[{id:'a',order:1,city:'包头',stayDays:2,startDateExact:'2026-12-10',source:'user_constraint'},{id:'b',order:2,city:'乌海',stayDays:1,startDateExact:'2026-12-12',source:'user_constraint'}],journeyExecution:{stops:{a:{city:'包头',selectedSpots:[],venue:{result:{data:{candidates:[]}}}},b:{city:'乌海',selectedSpots:[]}},legs:{}},journeyLegPlan:{legs:[]},selectedSpots:[],artifacts:{},fixedSessions:[]};
 j.gate(s,'a');j.handleTurn(s,'按实际交通时段安排');assert.equal(s.journeyExecution.stops.a.transportDayPolicy,'actual_window');assert.equal(s.journeyExecution.stops.b.transportDayPolicy,undefined);assert.equal(routes.journeyStopContext(s,'a').planningPolicy.transportDays,'actual_window');assert.equal(s.journeyExecution.stops.a.dailyPlan.actualTravelTiming,false);assert.equal(s.awaiting.kind,'journey_daily');
});
test('旧行程只修改人数也会升级交通日策略，不能沿用首末日的旧路线',t=>{
 const {Store}=require('./core.cjs'),store=new Store(':memory:','travel-day-migration-synthetic-secret-0000000'),id={tenantId:'test',actorId:'synthetic',conversationId:'old-route-upgrade'},opened=store.open(id),row=store.load(opened.scope);t.after(()=>store.db.close());const s=Object.assign(row.state,state());s.planningPolicy={transportDays:'actual_window'};plan(s);daily.handle(s,'确认数量');s.selectedSpots=['合成甲馆'];s.dailyPlan.days[1]={AM:{names:['合成甲馆'],status:'confirmed'}};s.dailyPlan.confirmed=true;s.awaiting=null;s.artifacts['05']={stale:false,result:{data:{days:[{day:1,events:[{name:'合成甲馆'}]}]}}};s.routeProgress={complete:true,days:[]};delete s.planningPolicy.transportDays;store.save(opened.scope,s,row.revision);store.begin(id,'人数改为20人','headcount',{entryMode:'continue',tripId:row.trip_id});const saved=store.snapshot(opened.scope).state;assert.equal(saved.requirements.groupSize,20);assert.equal(saved.artifacts['05'].stale,true);assert.equal(saved.dailyPlan.confirmed,false);assert.ok(saved.dailyPlan.requiredSpots.includes('合成甲馆'));assert.deepEqual(saved.selectedSpots,['合成甲馆']);assert.equal(saved.routeProgress,null);
});
test('询问或否定按实际时段安排时，即使模型误分类也不能放开整日交通留空',()=>{
 const {validateResult}=require('./conversation-understanding.cjs'),value={intent:'apply',operation:'workflow',normalizedMessage:'按实际交通时段安排',facts:{}};
 for(const originalMessage of ['按实际交通时段安排是什么意思？','能不能解释一下按实际交通时段安排','如果按实际交通时段安排会怎么样','不要按实际交通时段安排'])assert.throws(()=>validateResult(value,{originalMessage,confirmedRequirements:{},awaiting:{kind:'daily_travel_days'}}),e=>e.code==='UNDERSTANDING_INVALID');
 assert.equal(validateResult(value,{originalMessage:'按实际交通时段安排',confirmedRequirements:{},awaiting:{kind:'daily_travel_days'}}).intent,'apply');
});
