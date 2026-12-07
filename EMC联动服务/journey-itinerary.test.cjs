'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const j=require('./journey-itinerary.cjs'),{coverage,calendar}=require('./itinerary.cjs');
const stop=(id,city,stayDays,extra={})=>({id,city,stayDays,order:Number(id.slice(1)),source:'user_constraint',...extra});
const state=(stops,total=stops.reduce((n,s)=>n+s.stayDays,0))=>({requirements:{departCity:'呼和浩特',tripDays:total,travelTimeIncluded:false,planningMode:'draft'},journeyStops:stops,journeyExecution:{stops:Object.fromEntries(stops.map(s=>[s.id,{selectedSpots:['同名实践馆'],selectionConfirmed:true}]))},fixedSessions:[],selectedSpots:['不应泄漏的全局旧馆'],artifacts:{}});
function accept(s,id){let w;while((w=j.nextJourneyRouteWindow(s,id))){const days=j.validateJourneyBatch(s,id,{days:w.expectedDays.map(d=>({day:d.day,date:d.date,events:d.periods.length?[{name:'同名实践馆体验',start:null,end:null,kind:'activity'}]:[],note:'资料待核实'}))},w);j.acceptJourneyBatch(s,id,'task-'+id+'-'+w.fromDay,days);}}
test('明确站序产生全局日序且日期未知不借全程出发日，保持实际总时长',()=>{
 const s=state([stop('s1','包头',2),stop('s2','鄂尔多斯',1)],5);s.requirements.travelDateExact='2026-11-20';const before=JSON.stringify(s),out=j.buildJourneyCalendar(s);assert.equal(out.readyForRoute,true);assert.deepEqual(out.stops.map(x=>x.expectedDays.map(d=>[d.day,d.city,d.date])),[[[1,'包头',null],[2,'包头',null]],[[3,'鄂尔多斯',null]]]);assert.equal(out.days.length,5);assert.equal(out.days[3].unallocated,true);assert.equal(out.actualDurationDays,5);assert.equal(JSON.stringify(s),before);assert.deepEqual(j.nextJourneyRouteWindow(s,'s2').remainingSelectedSpots,['同名实践馆']);
});
test('各站明确开始日仅形成当地活动日期，不生成逐腿交通日期，跨月正确',()=>{
 const s=state([stop('s1','包头',2,{startDateExact:'2026-11-30'}),stop('s2','乌海',1,{startDateExact:'2026-12-03'})]);const out=j.buildJourneyCalendar(s);assert.deepEqual(out.stops.flatMap(x=>x.expectedDays.map(d=>d.date)),['2026-11-30','2026-12-01','2026-12-03']);assert.equal(s.requirements.returnDateExact,undefined);assert.equal(s.journeyLegIntents,undefined);const ctx=j.journeyStopContext(s,'s2');assert.deepEqual(calendar(ctx.requirements).map(d=>[d.dayIndex,d.date]),[[3,'2026-12-03']]);
});
test('日期相撞或停留合计超出全程先问且不压缩条件',()=>{
 const s=state([stop('s1','包头',2,{startDateExact:'2026-11-20'}),stop('s2','乌海',1,{startDateExact:'2026-11-21'})]);const out=j.buildJourneyCalendar(s);assert.equal(out.readyForRoute,false);assert.ok(out.pending.some(p=>p.code==='stop_date_collision'));assert.equal(j.nextJourneyRouteWindow(s,'s1'),null);s.requirements.tripDays=2;assert.ok(j.buildJourneyCalendar(s).pending.some(p=>p.code==='total_duration_conflict'));assert.equal(s.journeyStops[0].stayDays,2);
});
test('含交通全程明确日期边界有效，净研学允许站间空档但不冒充交通日',()=>{
 const s=state([stop('s1','包头',1,{startDateExact:'2026-11-20'}),stop('s2','乌海',1,{startDateExact:'2026-11-25'})],2);s.requirements.travelTimeIncluded=true;assert.ok(j.buildJourneyCalendar(s).pending.some(p=>p.code==='dated_duration_conflict'));s.requirements.travelDateExact='2026-11-20';assert.ok(j.buildJourneyCalendar(s).pending.some(p=>p.code==='stop_outside_trip_dates'));s.requirements.travelTimeIncluded=false;assert.equal(j.buildJourneyCalendar(s).readyForRoute,true);
});
test('第二站完整日期标签映射到全局第3天，不误作站内第1天',()=>{
 const s=state([stop('s1','包头',2),stop('s2','乌海',1,{startDateExact:'2026-12-03'})]),w=j.nextJourneyRouteWindow(s,'s2');const days=j.validateJourneyBatch(s,'s2',{days:[{day:'2026-12-03',events:[],note:'待安排'}]},w);assert.equal(days[0].day,3);assert.equal(days[0].date,'2026-12-03');
});
test('同名馆按stopId保留两个选择和两份路线，不使用全局旧馆',()=>{
 const s=state([stop('s1','包头',1),stop('s2','乌海',1)]);accept(s,'s1');accept(s,'s2');const days=j.journeyRouteDays(s);assert.deepEqual(days.map(d=>[d.day,d.events[0].city,d.events[0].stopId]),[[1,'包头','s1'],[2,'乌海','s2']]);assert.deepEqual(j.journeyStopContext(s,'s2').selectedSpots,['同名实践馆']);assert.equal(coverage(s).complete,true);assert.equal(j.nextJourneyRouteWindow(s,'s2'),null);
});
test('局部城市修改只失效该站路线，邻城选点和完整路线保留',()=>{
 const s=state([stop('s1','包头',1),stop('s2','乌海',1)]);accept(s,'s1');accept(s,'s2');s.journeyStops[1].city='银川';assert.equal(j.nextJourneyRouteWindow(s,'s1'),null);assert.equal(j.nextJourneyRouteWindow(s,'s2').city,'银川');assert.deepEqual(j.journeyRouteDays(s).map(d=>d.events.length),[1,0]);assert.equal(coverage(s).complete,false);
});
test('预算或分项人数修改不重做日期路线，确认作息修改会重算',()=>{
 const s=state([stop('s1','包头',1),stop('s2','乌海',1)]);accept(s,'s1');accept(s,'s2');s.requirements.budget='人均不超过450元';s.requirements.groupSize=21;s.requirements.teacherCount=2;assert.equal(j.nextJourneyRouteWindow(s,'s1'),null);assert.equal(j.nextJourneyRouteWindow(s,'s2'),null);s.dailyPlan={routine:{confirmed:true,value:{lunch:'12:00-13:00'}}};assert.ok(j.nextJourneyRouteWindow(s,'s1'));
});
test('只有相邻关联交通更改会失效该站，其他腿不重算',()=>{
 const s=state([stop('s1','包头',1),stop('s2','乌海',1),stop('s3','银川',1)]);s.journeyLegPlan={legs:[{id:'l1',fromNode:'origin',toNode:'s1',signature:'a'},{id:'l3',fromNode:'s2',toNode:'s3',signature:'b'}]};s.journeyExecution.legs={l1:{selected:{ref:'x'}},l3:{selected:{ref:'y'}}};for(const id of ['s1','s2','s3'])accept(s,id);s.journeyExecution.legs.l1.selected.ref='z';assert.ok(j.nextJourneyRouteWindow(s,'s1'));assert.equal(j.nextJourneyRouteWindow(s,'s2'),null);assert.equal(j.nextJourneyRouteWindow(s,'s3'),null);
});
test('两个明确半天可按上午下午共享日历日，事件不互相覆盖',()=>{
 const s=state([stop('s1','包头',0.5,{stayPortion:'AM'}),stop('s2','乌海',0.5,{stayPortion:'PM'})],1);assert.equal(j.buildJourneyCalendar(s).readyForRoute,true);accept(s,'s1');accept(s,'s2');const days=j.journeyRouteDays(s);assert.equal(days.length,1);assert.deepEqual(days[0].parts.map(p=>p.periods),[['AM'],['PM']]);assert.deepEqual(days[0].events.map(e=>e.city),['包头','乌海']);
});
test('1.5天不猜半天落在末日，未知时段仅可留白；明确部分后保留原值',()=>{
 const s=state([stop('s1','包头',1.5,{stayPortion:'PM'})],1.5);s.durationSpec={value:1.5,days:[{day:1,portion:'FULL'},{day:2,portion:'PM'}]};let w=j.nextJourneyRouteWindow(s,'s1');assert.deepEqual(w.expectedDays[0].periods,[]);assert.throws(()=>j.validateJourneyBatch(s,'s1',{days:[{day:1,events:[{name:'全天参观'}]}]},w),/不能留白|只能留白|尚未确认/);s.journeyStops[0].stayPartialDayIndex=2;assert.deepEqual(j.buildJourneyCalendar(s).stops[0].expectedDays.map(d=>d.periods),[['AM','PM','EVENING'],['PM']]);assert.equal(s.requirements.tripDays,1.5);
});
test('固定场次同名场馆必须有唯一站点，未匹配场次不默默丢弃',()=>{
 const s=state([stop('s1','包头',1),stop('s2','乌海',1)]);s.fixedSessions=[{id:'f',source:'user_constraint',venue:'同名实践馆',required:true,start:'14:00',end:'15:00'}];let ctx=j.journeyStopContext(s,'s1');assert.equal(ctx.fixedSessions.length,0);assert.ok(ctx.journeyScope.pending.some(p=>p.code==='fixed_session_stop_ambiguous'));s.fixedSessions[0].stopId='s2';assert.equal(j.journeyStopContext(s,'s1').fixedSessions.length,0);assert.equal(j.journeyStopContext(s,'s2').fixedSessions[0].source,'user_constraint');delete s.fixedSessions[0].stopId;s.fixedSessions[0].venue='未归属场馆';assert.ok(j.journeyStopContext(s,'s2').journeyScope.pending.some(p=>p.code==='fixed_session_stop_unknown'));
});
test('明确第二站固定课程按全局日序和真实本城日期保护，不被第一城日历覆盖',()=>{
 const s=state([stop('s1','包头',2,{startDateExact:'2026-11-20'}),stop('s2','乌海',1,{startDateExact:'2026-11-24'})]);s.requirements.activityStartDateExact='2026-11-20';s.fixedSessions=[{id:'f',stopId:'s2',source:'user_constraint',venue:'同名实践馆',day:3,date:'2026-11-24',start:'14:00',end:'15:30',description:'固定动手课',required:true}];const ctx=j.journeyStopContext(s,'s2'),w=j.nextJourneyRouteWindow(s,'s2'),validated=j.validateJourneyBatch(s,'s2',{days:[{day:3,date:'2026-11-24',events:[],note:'课外时段留白'}]},w),out=require('./guardrails.cjs').sanitizeDays(ctx,validated);assert.ok(out.days[0].events.some(e=>e.sessionId==='f'&&e.start==='14:00'));assert.ok(!out.issues.some(x=>/日程日期与已有行程日历不一致|不在当前行程日历内/.test(x)));assert.equal(s.fixedSessions[0].day,3);assert.equal(s.requirements.activityStartDateExact,'2026-11-20');
});
test('28天按站分批全部消费，缺一日不能显示完整',()=>{
 const s=state([stop('s1','包头',14),stop('s2','银川',14)]);accept(s,'s1');assert.equal(coverage(s).complete,false);accept(s,'s2');const days=j.journeyRouteDays(s);assert.equal(days.length,28);assert.equal(days[27].events[0].city,'银川');assert.equal(coverage(s).complete,true);assert.equal(s.journeyExecution.stops.s2.route.taskIds.length,14);
});
test('拒绝模型跨城市、重复日、猜日期；保留空日期',()=>{
 const s=state([stop('s1','包头',1),stop('s2','银川',1)]),w=j.nextJourneyRouteWindow(s,'s1');assert.throws(()=>j.validateJourneyBatch(s,'s1',{days:[{day:1,city:'银川',events:[{name:'跨城馆'}]}]},w),/其他城市/);assert.throws(()=>j.validateJourneyBatch(s,'s1',{days:[{day:1,events:[]},{day:1,events:[]}]},w));const out=j.validateJourneyBatch(s,'s1',{days:[{day:1,date:'2026-11-20',events:[],note:'待安排'}]},w);assert.equal(out[0].date,null);
});
