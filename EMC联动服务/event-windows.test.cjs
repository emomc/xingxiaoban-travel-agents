'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');const {parseBoundary,checkEventWindows}=require('./event-windows.cjs');
const event=(name,start,end,extra={})=>({name,start,end,kind:'activity',...extra});
test('同日只核对明确用户抵达/离开边界，边界内活动保留，返回精确违例索引而不改原状态',()=>{
 const r={arrivalAt:'2026年11月20日10:00抵达包头',departureAt:'2026年11月20日16:00离开包头'},days=[{day:1,date:'2026-11-20',events:[event('过早', '09:00','10:30'),event('合适','10:00','16:00'),event('过晚','15:30','17:00')]}],before=JSON.stringify({r,days});
 const out=checkEventWindows(r,days);assert.deepEqual(out.violations.map(x=>[x.code,x.eventIndex]),[['activity_before_arrival',0],['activity_after_departure',2]]);assert.equal(JSON.stringify({r,days}),before);assert.equal(out.boundaries.arrival.status,'resolved');
});
test('跨日边界直接使用明确年月日，不从出发日期或总天数推抵达与返程',()=>{
 const out=checkEventWindows({travelDateExact:'2026-11-19',tripDays:99,arrivalAt:'2026年11月20日20:00抵达',departureAt:'2026年11月22日10:00离开'},[{day:1,date:'2026-11-19',events:[event('抵达前一天',null,null)]},{day:2,date:'2026-11-21',events:[event('中间日期','09:00','16:00')]},{day:3,date:'2026-11-22',events:[event('离开后','11:00','12:00')]}]);assert.deepEqual(out.violations.map(x=>x.eventName),['抵达前一天','离开后']);assert.equal(out.boundaries.arrival.date,'2026-11-20');assert.equal(out.boundaries.departure.date,'2026-11-22');
});
test('明确中文几点半、刻、分钟及下午转换；日期独立列明后接抵达钟点不借别的日期',()=>{
 for(const[raw,time]of [['2026年11月20日下午三点半抵达','15:30'],['2026年11月20日上午九点一刻抵达','09:15'],['2026年11月20日十四时三十分抵达','14:30'],['2026年11月20日，上午9点抵达','09:00'],['2026-11-20 9：05抵达','09:05']]){const out=parseBoundary(raw);assert.equal(out.status,'resolved',raw);assert.equal(out.time,time,raw);}
});
test('没有年份日期、上午下午半天和模糊预计都只能待核实，不借当前年月或出发日',()=>{
 for(const raw of ['11月20日9点抵达','20号9点抵达','9点抵达','2026年11月20日上午抵达','2026年11月20日半天后抵达','2026年11月20日约9点左右抵达','2026年11月20日约09:00抵达','2026年11月20日预计09:00抵达'])assert.equal(parseBoundary(raw).status,'pending',raw);
 const out=checkEventWindows({travelDateExact:'2026-11-20',tripDays:3,arrivalAt:'9点抵达',departureAt:'下午三点离开'},[{day:1,date:'2026-11-20',events:[event('不伪造冲突','08:00','18:00')]}]);assert.deepEqual(out.conflicts,[]);assert.ok(out.pendingChecks.length>=2);assert.equal(out.boundaries.arrival.date,null);
});
test('只有推荐班次HH:mm无日期不当作用户边界，也不按tripDays推日期',()=>{
 const out=checkEventWindows({travelDateExact:'2026-11-20',tripDays:28},[{day:28,date:'2026-12-17',events:[event('仍为待核实','08:00','20:00')]}],{recommendedTransport:{outbound:{arrive:'11:10'},return:{depart:'14:55'}}});assert.deepEqual(out.conflicts,[]);assert.equal(out.boundaries.arrival.date,null);assert.equal(out.boundaries.departure.date,null);assert.ok(out.pendingChecks.some(x=>/抵达年月日/.test(x)));assert.ok(out.pendingChecks.some(x=>/返程日期/.test(x)));
});
test('无日期的day序号不自动套出发日，活动日期不明时不产生伪冲突',()=>{
 const out=checkEventWindows({travelDateExact:'2026-11-20',tripDays:3,arrivalAt:'2026-11-21 10:00抵达'},[{day:1,events:[event('日期未绑定','09:00','10:00')]}]);assert.deepEqual(out.conflicts,[]);assert.ok(out.pendingChecks.some(x=>/没有明确年月日/.test(x)));
});
test('明显无效或自相矛盾的钟点不当有效边界，明确离开早于抵达则报告硬冲突',()=>{
 for(const raw of ['2026年11月31日9点抵达','2026年11月20日25:00抵达','2026年11月20日上午18:30抵达','2026年11月20日09:70抵达'])assert.equal(parseBoundary(raw).status,'invalid',raw);
 assert.equal(parseBoundary('2026年11月20日晚上十二点抵达').status,'pending');const out=checkEventWindows({arrivalAt:'2026-11-21 10:00抵达',departureAt:'2026-11-20 16:00离开'},[]);assert.ok(out.violations.some(x=>x.code==='boundary_order_conflict'));
});
test('无关出发、用餐、开放时间和两个备选时刻不误读成抵达或离开边界',()=>{
 for(const raw of ['2026年11月20日09:00从呼和浩特出发','2026年11月20日餐厅12:00开门','2026年11月20日09:00出发，11:00抵达包头','2026年11月20日09:00或10:00抵达'])assert.equal(parseBoundary(raw,{kind:'arrival'}).status,'pending',raw);
 assert.equal(parseBoundary('2026年11月20日16:00到达学校',{kind:'departure'}).status,'pending');assert.equal(parseBoundary('2026年11月20日09:00抵达；2026年11月20日12:00午餐').time,'09:00');
});
test('饭睡与城际交通不自动视作目的地活动；跨午夜结束日期不猜，明确endDate可核对',()=>{
 const r={arrivalAt:'2026年11月20日10:00抵达',departureAt:'2026年11月21日01:00离开'},days=[{day:1,date:'2026-11-20',events:[event('早餐','07:00','08:00',{kind:'meal'}),event('去程','08:00','10:00',{kind:'transport'}),event('跨夜但未说结束日期','23:00','02:00'),event('明确跨夜结束','23:00','02:00',{endDate:'2026-11-21'})]}];const out=checkEventWindows(r,days);assert.deepEqual(out.violations.map(x=>x.eventName),['明确跨夜结束']);assert.ok(out.pendingChecks.some(x=>/跨午夜结束日期未明确/.test(x)));
});
test('不能把场馆kind伪装成meal或transport绕过明确抵达时间',()=>{
 const out=checkEventWindows({arrivalAt:'2026年11月20日10:00抵达'},[{day:1,date:'2026-11-20',events:[event('合成博物馆','08:00','09:00',{kind:'meal'}),event('合成科技馆','08:00','09:00',{kind:'transport'})]}]);assert.equal(out.violations.length,2);
});
