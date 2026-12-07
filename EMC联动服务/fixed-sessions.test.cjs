'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');const {normalizeSessions,checkFixedSessions}=require('./fixed-sessions.cjs');
const r={travelDateExact:'2026-11-20',tripDays:2,travelTimeIncluded:true};
const session=(id,venue,date,start,end,extra={})=>({id,venue,date,start,end,source:'user_constraint',...extra});
const day=(index,date,events=[])=>({day:index,date,events});
const event=(venue,start,end,extra={})=>({venue,name:venue+'研学课程',start,end,kind:'activity',...extra});
test('只保留用户约束来源和场馆原话，不相信模型isBooked或providerConfirmation',()=>{
 const raw=session('a','  合成实践馆（原名）  ','2026年11月20日','09:00','10:00',{raw:'我们指定原馆9点场次，听说已经预约了',bookingClaim:'听说已经预约了',isBooked:true,providerConfirmation:'confirmed',required:true}),input=[raw,{...raw,id:'model',source:'model_result'}],before=JSON.stringify(input),out=normalizeSessions(input);assert.equal(out.sessions.length,1);assert.equal(out.sessions[0].venue,raw.venue);assert.equal(out.sessions[0].raw,raw.raw);assert.equal(out.sessions[0].bookingClaim,raw.bookingClaim);assert.equal(out.sessions[0].providerConfirmation,'unknown');assert.equal(out.sessions[0].isBooked,undefined);assert.equal(out.rejected.length,1);assert.match(out.pendingChecks.join(''),/不代表|仅为用户|仍未知/);assert.equal(JSON.stringify(input),before);
});
test('未知日期和模糊时段pending，明确非法日期时刻与相同起止则报告冲突',()=>{
 const out=normalizeSessions([session('a','合成馆','11月20日','上午',null),session('b','另一合成馆','2026-11-31','25:00','26:00'),session('c','第三合成馆','2026-11-20','09:00','09:00')]);assert.equal(out.sessions[0].status,'pending');assert.ok(out.pendingChecks.some(x=>/日期|日序/.test(x)));assert.ok(out.conflicts.some(x=>/有效日历/.test(x)));assert.ok(out.conflicts.some(x=>/起止时刻相同/.test(x)));
});
test('day只映射已有明确行程日历，未知往返口径和年月不补日期，日序越界为冲突',()=>{
 let out=checkFixedSessions([session('a','合成馆',null,'09:00','10:00',{day:2})],r,[]);assert.equal(out.sessions[0].resolvedDate,'2026-11-21');out=checkFixedSessions([session('a','合成馆',null,'09:00','10:00',{day:2})],{tripDays:2,travelDate:'20号'},[]);assert.equal(out.sessions[0].resolvedDate,null);assert.ok(out.pendingChecks.some(x=>/日历/.test(x)));out=checkFixedSessions([session('a','合成馆',null,'09:00','10:00',{day:3})],r,[]);assert.ok(out.violations.some(x=>x.code==='session_outside_trip'));
});
test('日期与day冲突及场次落在完整行程外都不自动改日或改天数',()=>{
 const input=[session('a','合成馆','2026-11-21','09:00','10:00',{day:1}),session('b','另一馆','2026-11-22','11:00','12:00')],before=JSON.stringify({input,r}),out=checkFixedSessions(input,r,[]);assert.ok(out.violations.some(x=>x.code==='date_day_mismatch'));assert.ok(out.violations.some(x=>x.code==='session_outside_trip'));assert.equal(JSON.stringify({input,r}),before);
});
test('重叠固定场次明确冲突，端点相接不同场馆只提示转场待核实而不编分钟数',()=>{
 const out=checkFixedSessions([session('a','甲馆','2026-11-20','09:00','10:30'),session('b','乙馆','2026-11-20','10:00','11:00'),session('c','丙馆','2026-11-20','11:00','12:00')],r,[]);assert.ok(out.violations.some(x=>x.code==='sessions_overlap'&&x.otherSessionId==='b'));assert.ok(out.pendingChecks.some(x=>/首尾相接.*耗时尚未核实/.test(x)));assert.ok(!out.conflicts.some(x=>/乙馆.*丙馆/.test(x)));
});
test('确认餐休为硬冲突，待确认作息建议仅pending；没有作息不自编当地时间',()=>{
 const s=[session('a','合成馆','2026-11-20','12:30','13:30')],routine={value:{breakfast:'07:00-08:00',lunch:'12:00-13:00',dinner:'18:00-19:00',sleep:'22:00-07:00'},confirmed:true};let out=checkFixedSessions(s,r,[],{routine});assert.ok(out.violations.some(x=>x.code==='session_routine_overlap'));out=checkFixedSessions(s,r,[],{routine:{...routine,confirmed:false}});assert.ok(!out.violations.some(x=>x.code==='session_routine_overlap'));assert.ok(out.pendingChecks.some(x=>/尚待确认.*重叠/.test(x)));out=checkFixedSessions(s,r,[]);assert.ok(out.pendingChecks.some(x=>/未擅自确定当地作息/.test(x)));
});
test('明确抵达和离开边界参与校验，不以只有钟点的抵离原话推日期',()=>{
 const s=[session('a','甲馆','2026-11-20','09:00','10:00'),session('b','乙馆','2026-11-20','16:00','17:00')],req={...r,arrivalAt:'2026年11月20日11点抵达',departureAt:'2026年11月20日15点离开'};let out=checkFixedSessions(s,req,[]);assert.ok(out.violations.some(x=>x.code==='session_before_arrival'));assert.ok(out.violations.some(x=>x.code==='session_after_departure'));out=checkFixedSessions(s,{...r,arrivalAt:'11点抵达',departureAt:'15点离开'},[]);assert.ok(!out.violations.some(x=>/session_(before|after)/.test(x.code)));assert.ok(out.pendingChecks.some(x=>/完整年月日/.test(x)));
});
test('绑定活动错馆、错日或未覆盖场次时段均提示，不把已排意向当预约确认',()=>{
 const s=[session('a','原合成馆','2026-11-20','09:00','10:00',{required:true})],days=[day(1,'2026-11-20',[event('其他场馆','09:30','09:50',{sessionId:'a'})]),day(2,'2026-11-21',[event('原合成馆','09:00','10:00',{sessionId:'a'})])];const out=checkFixedSessions(s,r,days);for(const code of ['scheduled_venue_mismatch','scheduled_date_mismatch','scheduled_time_mismatch'])assert.ok(out.violations.some(x=>x.code===code),code);assert.equal(out.attendance[0].providerConfirmation,'unknown');
});
test('必选场次在已生成对应日期遗漏是冲突，未生成到该日或时刻未知则pending',()=>{
 const s=[session('a','合成馆','2026-11-21','09:00','10:00',{required:true})];let out=checkFixedSessions(s,r,[day(1,'2026-11-20'),day(2,'2026-11-21')]);assert.ok(out.violations.some(x=>x.code==='required_session_missing'));out=checkFixedSessions(s,r,[day(1,'2026-11-20')]);assert.ok(!out.violations.some(x=>x.code==='required_session_missing'));assert.ok(out.pendingChecks.some(x=>/必选场次.*尚未明确排入/.test(x)));out=checkFixedSessions(s,r,[day(2,'2026-11-21',[event('合成馆',null,null,{sessionId:'a'})])]);assert.ok(!out.violations.some(x=>x.code==='required_session_missing'));assert.ok(out.pendingChecks.some(x=>/起止时刻尚未明确/.test(x)));
});
test('已排活动覆盖完整原馆场次可标已排意向，仍不声称provider已确认且不改原日程',()=>{
 const s=[session('a','合成馆','2026-11-20','09:00','10:00',{required:true})],days=[day(1,'2026-11-20',[event('合成馆','08:30','10:30',{sessionId:'a'})])],before=JSON.stringify({s,days}),out=checkFixedSessions(s,r,days);assert.equal(out.attendance[0].status,'planned_intent');assert.equal(out.attendance[0].providerConfirmation,'unknown');assert.deepEqual(out.conflicts,[]);assert.equal(JSON.stringify({s,days}),before);
});
test('跨夜必须明确endDate，明确跨日结束可检查睡眠；结束早于开始不能猜成下一晚',()=>{
 const plain=normalizeSessions([session('a','合成馆','2026-11-20','23:00','01:00')]);assert.ok(plain.pendingChecks.some(x=>/必须明确结束年月日/.test(x)));const routine={value:{sleep:'22:00-07:00'},confirmed:true};let out=checkFixedSessions([session('a','合成馆','2026-11-20','23:00','01:00',{endDate:'2026-11-21'})],r,[],{routine});assert.ok(out.violations.some(x=>x.code==='session_routine_overlap'));out=checkFixedSessions([session('a','合成馆','2026-11-20','23:00','01:00',{endDate:'2026-11-20'})],r,[]);assert.ok(out.conflicts.some(x=>/结束时间不晚于/.test(x)));
});
test('同id相同输入幂等，同id不同条件不覆盖原约束',()=>{
 const a=session('same','合成馆','2026-11-20','09:00','10:00'),out=normalizeSessions([a,{...a},{...a,venue:'被替换馆'}]);assert.equal(out.sessions.length,1);assert.equal(out.sessions[0].venue,'合成馆');assert.ok(out.conflicts.some(x=>/同一个固定场次编号/.test(x)));assert.equal(out.rejected[0].venue,'被替换馆');
});
test('跨日场次尊重各日单独确认的睡眠例外，不拿开始日作息覆盖次日',()=>{
 const s=[session('a','合成馆','2026-11-20','23:00','01:00',{endDate:'2026-11-21'})],routine={value:{sleep:'03:00-08:00'},dayOverrides:{2:{sleep:'00:00-07:00'}},confirmed:true};const out=checkFixedSessions(s,r,[],{routine});assert.ok(out.violations.some(x=>x.code==='session_routine_overlap'));assert.equal(routine.value.sleep,'03:00-08:00');assert.equal(routine.dayOverrides[2].sleep,'00:00-07:00');
});
