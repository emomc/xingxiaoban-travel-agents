'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {fixedReview,trustedFixedEvent,overlaySessions}=require('./session-plan.cjs');
const {DEFAULT_ROUTINE}=require('./daily-planning.cjs');
const session=(id='a',extra={})=>({id,source:'user_constraint',venue:'原合成馆',day:2,start:'14:00',end:'15:30',description:'木工课程',required:true,raw:'第2天14:00-15:30在原合成馆参加木工课程',...extra});
const state=(sessions=[session()])=>({requirements:{travelDateExact:'2026-11-20',tripDays:3,travelTimeIncluded:true,planningMode:'draft'},fixedSessions:sessions,artifacts:{}});
const day=(number=2,events=[])=>({day:number,date:`2026-11-${19+number}`,events});
const activity=(name,start,end,extra={})=>({name,start,end,kind:'activity',...extra});
test('漏排必选场次由控制器按原钟点覆盖，仍是未知预约的用户意向且无状态突变',()=>{
 const s=state(),days=[day()],before=JSON.stringify({s,days});assert.ok(fixedReview(s,days).violations.some(x=>x.code==='required_session_missing'));const out=overlaySessions(s,days);assert.equal(out.days.length,1);const e=out.days[0].events[0];assert.equal(e.name,'原合成馆｜木工课程');assert.equal(e.venue,'原合成馆');assert.equal(e.start,'14:00');assert.equal(e.end,'15:30');assert.equal(e.source,'user_constraint');assert.equal(e.providerConfirmation,'unknown');assert.equal(e.intentOnly,true);assert.equal(trustedFixedEvent(s,out.days[0],e),true);assert.ok(!fixedReview(s,out.days).violations.some(x=>x.code==='required_session_missing'));assert.equal(JSON.stringify({s,days}),before);
});
test('模型同馆活动和错误session钟点均被原用户场次替代，不能把isBooked升级确认',()=>{
 const s=state([session('a',{bookingClaim:'我们已预约17人'})]),out=overlaySessions(s,[day(2,[activity('原合成馆参观','16:00','17:00',{venue:'原合成馆',sessionId:'a',source:'user_constraint',providerConfirmation:'confirmed',isBooked:true}),activity('原合成馆补参观','09:00','10:00')])]);assert.equal(out.days[0].events.length,1);const e=out.days[0].events[0];assert.equal(e.start,'14:00');assert.equal(e.bookingClaim,'我们已预约17人');assert.equal(e.providerConfirmation,'unknown');assert.equal(e.isBooked,undefined);assert.equal(e.intentOnly,true);
});
test('trusted校验真实约束全字段，不接受仅有模型source、错误场馆日期日序时间和endDate',()=>{
 const s=state(),out=overlaySessions(s,[day()]),d=out.days[0],e=d.events[0];assert.equal(trustedFixedEvent(s,d,e),true);for(const changes of [{sessionId:'fake'},{venue:'换馆'},{date:'2026-11-22'},{day:3},{start:'14:01'},{end:'15:31'},{endDate:'2026-11-22'}])assert.equal(trustedFixedEvent(s,d,{...e,...changes}),false,JSON.stringify(changes));assert.equal(trustedFixedEvent(s,day(1),e),false);assert.equal(trustedFixedEvent(state([{...session(),source:'model'}]),d,e),false);assert.equal(trustedFixedEvent(state([]),d,{...e,source:'user_constraint'}),false);
});
test('已确认餐休的硬冲突不叠加也不自动改场次或作息',()=>{
 const s=state([session('a',{start:'12:15',end:'12:45'})]);s.dailyPlan={routine:{value:{...DEFAULT_ROUTINE},confirmed:true,dayOverrides:{}}};const before=JSON.stringify(s),out=overlaySessions(s,[day(2,[{name:'午餐',start:'12:00',end:'13:00',kind:'meal'}])]);assert.equal(out.days[0].events.length,1);assert.equal(out.days[0].events[0].name,'午餐');assert.equal(out.days[0].events[0].start,'12:00');assert.ok(out.issues.some(x=>/已确认.*用餐|已确认.*睡眠/.test(x)));assert.equal(JSON.stringify(s),before);assert.ok(fixedReview(s,out.days).violations.some(x=>x.code==='session_routine_overlap'));
});
test('草案只采用待确认建议作息，固定用户意向不会伪称已经预约或作息已确认',()=>{
 const s=state([session('a',{start:'12:15',end:'12:45'})]);s.artifacts['03']={result:{data:{routine:{...DEFAULT_ROUTINE}}}};const review=fixedReview(s,[day()]);assert.ok(review.pendingChecks.some(x=>/尚待确认的.*用餐/.test(x)));assert.ok(!review.violations.some(x=>x.code==='session_routine_overlap'));const out=overlaySessions(s,[day()]);assert.equal(out.days[0].events[0].start,'12:15');assert.equal(out.days[0].events[0].providerConfirmation,'unknown');assert.equal(s.dailyPlan,undefined);
});
test('用户锁定同馆同日两场均保留，其他撞时刻活动仅撤回时间并保留原场馆',()=>{
 const s=state([session('a',{start:'09:00',end:'10:00',description:'实验课程'}),session('b',{start:'14:00',end:'15:30'})]),out=overlaySessions(s,[day(2,[activity('原合成馆参观','08:00','17:00'),activity('另一原馆观察','14:30','16:00',{venue:'另一原馆'})])]);assert.equal(out.days[0].events.length,3);const locked=out.days[0].events.filter(e=>e.source==='user_constraint');assert.deepEqual(locked.map(e=>e.sessionId),['a','b']);assert.deepEqual(locked.map(e=>e.start),['09:00','14:00']);const other=out.days[0].events.find(e=>e.venue==='另一原馆');assert.equal(other.start,null);assert.equal(other.end,null);assert.match(other.verification,/待重排/);assert.ok(out.issues.some(x=>/另一原馆.*冲突/.test(x)));
});
test('不为本batch之外场次新增日期，不自动排可选场次，也不信模型关联元数据',()=>{
 const s=state([session('a'),session('b',{day:3,venue:'可选原馆',required:false})]);let out=overlaySessions(s,[day(1)]);assert.equal(out.days.length,1);assert.deepEqual(out.days[0].events,[]);out=overlaySessions(s,[day(3,[activity('模型其他馆','09:00','10:00',{venue:'模型其他馆',sessionId:'a',source:'user_constraint',isBooked:true,providerConfirmation:'confirmed'})])]);assert.equal(out.days.length,1);const e=out.days[0].events[0];assert.equal(e.sessionId,undefined);assert.equal(e.source,undefined);assert.equal(e.providerConfirmation,undefined);assert.equal(e.isBooked,undefined);assert.equal(e.start,null);assert.ok(out.days[0].events.every(x=>x.venue!=='可选原馆'));
});
test('两场互相重叠时两边都不自动覆盖，非法时刻与范围外半天均保留冲突',()=>{
 let s=state([session('a'),session('b',{venue:'另一馆',start:'15:00',end:'16:00'})]),out=overlaySessions(s,[day()]);assert.deepEqual(out.days[0].events,[]);assert.ok(out.issues.some(x=>/不能同时参加/.test(x)));s=state([session('a',{start:'25:00'})]);out=overlaySessions(s,[day()]);assert.deepEqual(out.days[0].events,[]);assert.ok(out.issues.some(x=>/时刻无效/.test(x)));s=state([session('a',{day:1})]);s.requirements.tripDays=0.5;s.durationSpec={value:0.5,days:[{day:1,portion:'AM'}]};out=overlaySessions(s,[day(1)]);assert.deepEqual(out.days[0].events,[]);assert.ok(out.issues.some(x=>/未擅自扩为全天/.test(x)));
});
test('日期日序矛盾和明确抵离边界冲突不能由覆盖器悄悄改期',()=>{
 let s=state([session('a',{date:'2026-11-22',day:2})]),out=overlaySessions(s,[day(2)]);assert.deepEqual(out.days[0].events,[]);assert.ok(out.issues.some(x=>/日期与第2天不一致/.test(x)));s=state([session()]);s.requirements.arrivalAt='2026年11月21日16:00抵达';out=overlaySessions(s,[day()]);assert.deepEqual(out.days[0].events,[]);assert.ok(out.issues.some(x=>/抵达/.test(x)));
});
test('跨夜场次只认明确endDate，投影原样保留，不擅自补次日',()=>{
 const s=state([session('a',{start:'23:00',end:'01:00',endDate:'2026-11-22'})]);s.requirements.planningMode='interactive';let out=overlaySessions(s,[day()]);assert.equal(out.days[0].events[0].endDate,'2026-11-22');assert.equal(trustedFixedEvent(s,out.days[0],out.days[0].events[0]),true);s.fixedSessions[0].endDate=undefined;out=overlaySessions(s,[day()]);assert.deepEqual(out.days[0].events,[]);assert.ok(out.issues.some(x=>/跨午夜/.test(x)));
});
