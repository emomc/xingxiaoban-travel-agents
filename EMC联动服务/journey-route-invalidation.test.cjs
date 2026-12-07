'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {buildJourneyCalendar}=require('./journey-itinerary.cjs');
const {captureRouteDependencies,planJourneyRouteInvalidation,retainValidatedJourneyDays,routeDayFingerprint}=require('./journey-route-invalidation.cjs');
const clone=value=>JSON.parse(JSON.stringify(value));
function fixture(){
 const state={requirements:{departCity:'呼和浩特',travelDateExact:'2026-11-20',tripDays:4,travelTimeIncluded:true,studyDirection:'实践',groupSize:20,budgetLimit:500,budgetBasis:'per_person'},journeyStops:[{id:'a',order:1,city:'包头',source:'user_constraint',stayDays:3,startDateExact:'2026-11-20',endDateExact:'2026-11-22'},{id:'b',order:2,city:'乌海',source:'user_constraint',stayDays:1,startDateExact:'2026-11-23'}],journeyExecution:{stops:{},legs:{}},journeyLegPlan:{legs:[]},fixedSessions:[]};
 for(const [id,days]of [['a',[1,2,3]],['b',[4]]]){const names=days.map(day=>'合成馆'+day),routine={confirmed:true,source:'user_input',value:{breakfast:'07:00-08:00',lunch:'12:00-13:00',dinner:'18:00-19:00',sleep:'22:00-07:00'},dayOverrides:{}},catalog=[...names,'新手填馆'].map(name=>({name,source:'user_input',suggestedMinutes:null}));state.journeyExecution.stops[id]={city:id==='a'?'包头':'乌海',selectedSpots:names,venue:{taskId:'venue-'+id,result:{data:{candidates:catalog}}},dailyPlan:{confirmed:true,routine,catalog,targets:{defaults:{AM:1,PM:0,EVENING:0},overrides:{}},days:Object.fromEntries(days.map(day=>[day,{AM:{status:'confirmed',names:['合成馆'+day]},PM:{status:'confirmed',names:[]},EVENING:{status:'confirmed',names:[]}}]))}};}
 return state;
}
function plan(before,after){return planJourneyRouteInvalidation({before,after,beforeCalendar:buildJourneyCalendar(before),afterCalendar:buildJourneyCalendar(after)});}
function proof(state,id='a'){
 const calendar=buildJourneyCalendar(state),snapshot=captureRouteDependencies({state,calendar}).stops.find(s=>s.stopId===id),days=calendar.stops.find(s=>s.stopId===id).expectedDays.map(row=>({...clone(row),events:[{name:'合成馆'+row.day,period:'AM',kind:'activity',start:null,end:null,verification:'待核实'}],note:'合成规划意向'}));
 const route={signature:'old-whole-city-signature',days,taskIds:days.map(d=>'accepted-'+id+'-'+d.day),conflicts:[],corrections:[]},acceptedBatches=days.map(day=>({controllerAccepted:true,status:'completed',role:'05',stopId:id,city:day.city,taskId:'accepted-'+id+'-'+day.day,days:[{day:day.day,date:day.date,dependencyFingerprint:snapshot.days.find(d=>d.day===day.day).dependencyFingerprint,outputFingerprint:routeDayFingerprint(day)}]}));return {route,acceptedBatches};
}

test('只改单日一个时段不使同城其他日期或另一城失效，输出明确重排时段',()=>{
 const before=fixture(),after=clone(before),p=after.journeyExecution.stops.a.dailyPlan;p.targets.overrides[2]={PM:1};p.days[2].PM={status:'confirmed',names:['新手填馆']};const unchanged=JSON.stringify(before),out=plan(before,after),a=out.stops.find(s=>s.stopId==='a'),b=out.stops.find(s=>s.stopId==='b');assert.equal(a.mode,'partial');assert.deepEqual(a.changedDays.map(d=>[d.day,d.changedPeriods]),[[2,['PM']]]);assert.equal(a.retainedDayKeys.length,2);assert.deepEqual(a.nextWindows[0].preservePeriods,['AM','EVENING']);assert.equal(b.mode,'reuse');assert.equal(JSON.stringify(before),unchanged);assert.deepEqual(out.downstreamRoles,['06','07','08']);
});
test('数量/预算变动不重算路线，确认按钮和版本号不改变已相同的日依赖',()=>{
 const before=fixture(),after=clone(before);after.requirements.groupSize=21;after.requirements.budgetLimit=400;after.requirements.budget='人均不超过400';const p=after.journeyExecution.stops.a.dailyPlan;p.confirmed=false;p.version=99;assert.equal(plan(before,after).changed,false);assert.equal(plan(before,after).stops[0].readyForNewWindows,false);
});
test('目标0与未知目标不同，缺选状态也不能当作确认的留白复用',()=>{
 const before=fixture(),after=clone(before),p=after.journeyExecution.stops.a.dailyPlan;p.targets.overrides[2]={PM:null};p.targets.defaults.PM=null;p.days[2].PM.status='needs_choice';const a=plan(before,after).stops[0];assert.ok(a.changedDays.some(d=>d.day===2&&d.changedPeriods.includes('PM')));assert.ok(!a.retainedDayKeys.some(key=>key.startsWith('a|2|')));
});
test('相同全局日两城半天按stopId隔离，另一城下午不会被上午修改所覆盖',()=>{
 const before=fixture();before.requirements.tripDays=0.5;before.durationSpec={value:1,days:[{day:1,portion:'FULL'}]};before.requirements.tripDays=1;before.journeyStops=[{...before.journeyStops[0],stayDays:0.5,stayPortion:'AM',endDateExact:null},{...before.journeyStops[1],stayDays:0.5,stayPortion:'PM',startDateExact:'2026-11-20'}];before.journeyExecution.stops.b.dailyPlan.days={1:{PM:{status:'confirmed',names:['另一城同名馆']}}};const after=clone(before);after.journeyExecution.stops.a.dailyPlan.days[1].AM.names=['新手填馆'];const out=plan(before,after);assert.deepEqual(out.stops[0].changedDays.map(d=>d.day),[1]);assert.equal(out.stops[1].mode,'reuse');
});
test('跨夜固定课程的明确结束时刻变动影响旧晚间和次日上午，不扩成所有日期',()=>{
 const before=fixture();before.fixedSessions=[{id:'locked',source:'user_constraint',stopId:'a',venue:'夜间实践馆',description:'固定课程',date:'2026-11-20',start:'22:00',endDate:'2026-11-21',end:'01:00',required:true}];const after=clone(before);after.fixedSessions[0].end='02:00';assert.deepEqual(plan(before,after).stops[0].changedDays.map(d=>[d.day,d.changedPeriods]),[[1,['EVENING']],[2,['AM']]]);
});
test('移动明确固定课影响原日期与新日期，预约声称变化本身不冒充路线确认',()=>{
 const before=fixture();before.fixedSessions=[{id:'fixed',source:'user_constraint',stopId:'a',venue:'合成馆2',date:'2026-11-21',start:'14:00',end:'15:00',required:true,bookingClaim:'我已预约'}];const claimed=clone(before);claimed.fixedSessions[0].bookingClaim='老师说已预约';assert.equal(plan(before,claimed).changed,false);const after=clone(before);after.fixedSessions[0].date='2026-11-22';assert.deepEqual(plan(before,after).stops[0].changedDays.map(d=>[d.day,d.changedPeriods]),[[2,['PM']],[3,['PM']]]);
});
test('改某夜睡眠结束会影响相邻日早上依赖，不能只看当日时段',()=>{
 const before=fixture(),after=clone(before);after.journeyExecution.stops.a.dailyPlan.routine.dayOverrides[2]={sleep:'22:00-08:00'};const days=plan(before,after).stops[0].changedDays;assert.deepEqual(days.map(d=>[d.day,d.changedPeriods]),[[2,['EVENING']],[3,['AM']]]);
});
test('未能绑定站点的固定课变动保守重核，不从场馆同名或缺日期猜唯一归属',()=>{
 const before=fixture(),after=clone(before);after.fixedSessions=[{id:'ambiguous',source:'user_constraint',venue:'未定馆',start:'14:00',end:'15:00',required:true}];const out=plan(before,after);assert.ok(out.stops.every(s=>s.changedDays.length===s.nextDays.length));
});
test('保留日必须有真实控制器验收批次的输入/输出对应，不靠整站taskIds或模型标志续签',()=>{
 const before=fixture(),after=clone(before);after.journeyExecution.stops.a.dailyPlan.days[2].AM.names=['新手填馆'];const p=plan(before,after),{route,acceptedBatches}=proof(before),original=JSON.stringify(route),out=retainValidatedJourneyDays({plan:p,stopId:'a',route,acceptedBatches});assert.deepEqual(out.retainedDays.map(d=>d.day),[1,3]);assert.deepEqual(out.nextWindows.map(w=>w.day),[2]);assert.equal(out.signatureWasNotRewritten,true);assert.equal(JSON.stringify(route),original);
 const noProof=retainValidatedJourneyDays({plan:p,stopId:'a',route,acceptedBatches:[]});assert.equal(noProof.retainedDays.length,0);assert.deepEqual(noProof.nextWindows.map(w=>w.day),[1,2,3]);assert.ok(noProof.issues.every(s=>s.includes('控制器验收')));
 const fake=retainValidatedJourneyDays({plan:p,stopId:'a',route,acceptedBatches:acceptedBatches.map(b=>({...b,controllerAccepted:false,modelClaim:'已验证'}))});assert.equal(fake.retainedDays.length,0);
});
test('旧输出被改、来源指向别站或任务未完成时，不复用这个日期',()=>{
 for(const change of [x=>{x.route.days[0].events[0].name='被替换的馆';},x=>{x.acceptedBatches[0].stopId='b';},x=>{x.acceptedBatches[0].status='pending';},x=>{x.acceptedBatches[0].days[0].dependencyFingerprint='another-input';}]){const before=fixture(),data=proof(before);change(data);const out=retainValidatedJourneyDays({plan:plan(before,clone(before)),stopId:'a',...data});assert.deepEqual(out.retainedDays.map(d=>d.day),[2,3]);assert.deepEqual(out.nextWindows.map(w=>w.day),[1]);}
});
test('改下午时已证明的上午事件可候选保留，未标时段的餐休不能偷偷归入上午',()=>{
 const before=fixture(),after=clone(before),data=proof(before);data.route.days[1].events.push({name:'午餐',kind:'meal',start:'12:00',end:'13:00'});data.acceptedBatches[1].days[0].outputFingerprint=routeDayFingerprint(data.route.days[1]);after.journeyExecution.stops.a.dailyPlan.targets.overrides[2]={PM:1};after.journeyExecution.stops.a.dailyPlan.days[2].PM.names=['新手填馆'];const out=retainValidatedJourneyDays({plan:plan(before,after),stopId:'a',...data});assert.equal(out.retainedPeriodRows.length,1);assert.deepEqual(out.retainedPeriodRows[0].periods,['AM','EVENING']);assert.deepEqual(out.retainedPeriodRows[0].events.map(e=>e.name),['合成馆2']);
});
test('28天只改一天保留其余27个已证明日期，缩站仍保留移出日清单给日选层处理',()=>{
 const before=fixture();before.requirements.tripDays=28;before.journeyStops=[{...before.journeyStops[0],stayDays:28,endDateExact:'2026-12-17'}];const template=clone(before.journeyExecution.stops.a.dailyPlan.days[1]);before.journeyExecution.stops.a.dailyPlan.days=Object.fromEntries(Array.from({length:28},(_,i)=>[i+1,clone(template)]));const after=clone(before);after.journeyExecution.stops.a.dailyPlan.days[20].AM.names=['新手填馆'];const data=proof(before),out=retainValidatedJourneyDays({plan:plan(before,after),stopId:'a',...data});assert.equal(out.retainedDays.length,27);assert.deepEqual(out.nextWindows.map(w=>w.day),[20]);const short=clone(before);short.journeyStops[0].stayDays=27;short.journeyStops[0].endDateExact='2026-12-16';assert.deepEqual(plan(before,short).stops[0].removedDays.map(d=>d.day),[28]);assert.equal(before.journeyExecution.stops.a.dailyPlan.days[28].AM.names.length,1);
});
test('相邻交通证据变动目前保守整站重核，不假定只有首末一天受影响',()=>{
 const before=fixture();before.journeyLegPlan.legs=[{id:'leg-a',fromNode:'origin',toNode:'a',from:'呼和浩特',to:'包头',signature:'original'}];before.journeyExecution.legs['leg-a']={recommended:{ref:'K1',signature:'original',source:{receiptId:'real-controller-projection'}}};const after=clone(before);after.journeyLegPlan.legs[0].signature='updated';const out=plan(before,after);assert.equal(out.stops[0].changedDays.length,3);assert.equal(out.stops[1].mode,'reuse');
});
test('没有控制器活动日历不自行推日期，不输出可复用假窗口',()=>{
 const s=fixture(),out=planJourneyRouteInvalidation({before:s,after:clone(s)});assert.equal(out.valid,false);assert.ok(out.issues.includes('controller_calendar_required'));assert.deepEqual(out.stops,[]);
});
