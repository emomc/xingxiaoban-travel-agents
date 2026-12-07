'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const d=require('./travel-dates.cjs');
const state=(extra={})=>({requirements:{departCity:'呼和浩特',destination:'包头',tripDays:3,travelTimeIncluded:false},...extra});
test('去程、抵达、第一研学日、返程、返校截止分别识别，不把其他日期当出发备选',()=>{
 const text='2026年11月20日从呼和浩特出发，2026年11月21日09点到达包头，2026年11月22日为第一研学日，2026年11月25日15点离开包头返程，2026年11月26日18点前返校。';
 const p=d.extractTravelDates(state(),text);assert.equal(p.facts.activityStartDateExact,'2026-11-22');assert.equal(p.facts.returnDateExact,'2026-11-25');assert.equal(p.facts.arrivalAt,'2026年11月21日09点到达包头');assert.equal(p.facts.departureAt,'2026年11月25日15点离开包头返程');assert.equal(p.facts.returnBy,undefined);assert.equal(p.facts.travelDate,undefined);
 assert.deepEqual(d.dateRoleSpans(text,state()).map(x=>x.role),['outbound','arrival','activity','return','home']);assert.equal(p.clarifications.length,0);
});
test('标签在日期前后、无标点的紧凑表达和从目的地出发返程都不串字段',()=>{
 for(const text of ['去程是2026-11-20，研学开始日期为2026-11-21，返程日期为2026-11-24','2026年11月20日出发2026年11月21日到达包头2026年11月22日开始研学2026年11月25日返程']){
  const p=d.extractTravelDates(state(),text);assert.ok(p.facts.activityStartDateExact);assert.ok(p.facts.returnDateExact);assert.equal(p.clarifications.length,0);
 }
 const p=d.extractTravelDates(state(),'2026年11月20日离开呼和浩特，2026年11月25日从包头出发返程');assert.equal(p.facts.returnDateExact,'2026-11-25');assert.equal(p.facts.arrivalAt,undefined);
 const labeled=d.extractTravelDates(state(),'实际返程出发日期为2026年11月25日下午3点');assert.equal(labeled.facts.returnDateExact,'2026-11-25');assert.match(labeled.facts.departureAt,/下午3点/);
 assert.equal(d.extractTravelDates(state(),'返程日期为2026年11月25日从包头出发').facts.returnDateExact,'2026-11-25');
 const arrivalHome=d.extractTravelDates(state(),'返程抵达时间为2026年11月26日18点');assert.equal(arrivalHome.facts.arrivalAt,undefined);assert.equal(arrivalHome.facts.returnDateExact,undefined);
});
test('月份日号不从去程借年份，保留原话追问；相对日期不按当前时钟换算',()=>{
 const p=d.extractTravelDates(state(),'2026年11月20日出发，11月21日开始研学，25号返程，明早十点到达包头。');
 assert.equal(p.facts.activityStartDate,'11月21日');assert.equal(p.facts.activityStartDateExact,undefined);assert.equal(p.facts.returnDate,'25号');assert.equal(p.facts.returnDateExact,undefined);assert.equal(p.facts.arrivalAt,'明早十点到达包头');
 assert.ok(p.clarifications.some(x=>x.field==='activityStartDate'&&/哪一年/.test(x.question)));assert.ok(p.clarifications.some(x=>x.field==='returnDate'&&/几月/.test(x.question)));
});
test('明确更正和否定保留语义标签，不把更正后的返程日变成去程日',()=>{
 const p=d.extractTravelDates(state(),'返程不是2026年11月25日，而是2026年11月26日');assert.equal(p.facts.returnDateExact,'2026-11-26');assert.equal(p.clarifications.length,0);
 const no=d.extractTravelDates(state(),'不要2026年11月25日返程');assert.equal(no.facts.returnDateExact,undefined);assert.ok(no.clearFields.includes('returnDateExact'));assert.ok(no.clarifications.some(x=>x.kind==='date_retracted'));
 const alt=d.extractTravelDates(state(),'返程2026-11-25，或者2026-11-26');assert.equal(alt.facts.returnDateExact,undefined);assert.ok(alt.clarifications.some(x=>x.kind==='date_alternatives'));
});
test('一个待确认日期可用明确年份或完整日期短答，多个日期问题不同时默认批准',()=>{
 const pending={returnDate:{field:'returnDate',raw:'11月25日',kind:'date_missing_year',question:'哪一年？'}};
 const s=state({pendingClarifications:pending,awaiting:{questionSpecs:[{field:'returnDate'}]}});
 const year=d.extractTravelDates(s,'2026年');assert.equal(year.facts.returnDateExact,'2026-11-25');
 const full=d.extractTravelDates(s,'2026年11月26日');assert.equal(full.facts.returnDateExact,'2026-11-26');
 const several=state({pendingClarifications:{...pending,activityStartDate:{raw:'11月21日',kind:'date_missing_year'}},awaiting:{questionSpecs:[{field:'returnDate'},{field:'activityStartDate'}]}});assert.deepEqual(d.extractTravelDates(several,'2026年').facts,{});
});
test('非法日期、非法时刻与互斥抵达时间都不能成为有效安排',()=>{
 const invalid=d.extractTravelDates(state(),'2026年2月30日开始研学，2026年11月25日25:90返程');assert.equal(invalid.facts.activityStartDateExact,undefined);assert.ok(invalid.clarifications.some(x=>x.field==='activityStartDate'));assert.equal(invalid.facts.departureAt,undefined);assert.ok(invalid.clarifications.some(x=>x.field==='departureAt'));
 const ambiguous=d.extractTravelDates(state(),'上午10点或者下午2点到达包头');assert.equal(ambiguous.facts.arrivalAt,undefined);assert.ok(ambiguous.clarifications.some(x=>x.field==='arrivalAt'));
});
test('不含交通时，去返程仅用明确日期，净研学日期单独构成完整日历窗口',()=>{
 const r={travelDateExact:'2026-11-20',activityStartDateExact:'2026-11-21',returnDateExact:'2026-11-25',tripDays:3,travelTimeIncluded:false};
 assert.deepEqual(d.transportWindow(r),{from:'2026-11-20',to:'2026-11-25'});assert.deepEqual(d.validateTravelWindow(r).window,{from:'2026-11-20',to:'2026-11-25',activityStart:'2026-11-21',activityEnd:'2026-11-23'});
 assert.equal(d.transportWindow({...r,returnDateExact:undefined}),null);assert.ok(d.validateTravelWindow({...r,returnDateExact:undefined}).missing.includes('returnDateExact'));
 assert.deepEqual(d.transportWindow({...r,activityStartDateExact:undefined}),{from:'2026-11-20',to:'2026-11-25'});
});
test('不含交通的返程早于净研学结束日，以及抵达晚于首个研学日均给明确冲突',()=>{
 const r={travelDateExact:'2026-11-20',activityStartDateExact:'2026-11-21',returnDateExact:'2026-11-22',tripDays:3,travelTimeIncluded:false};
 assert.equal(d.transportWindow(r),null);assert.match(d.validateTravelWindow(r).conflicts.map(x=>x.message).join(''),/净研学3天.*2026-11-23/);
 assert.ok(d.validateTravelWindow({...r,returnDateExact:'2026-11-25',arrivalAt:'2026年11月22日到达包头'}).conflicts.some(x=>x.field==='activityStartDate'));
});
test('含交通时仍兼容按明确总天数算窗口，但与用户另给的实际返程日冲突必须澄清',()=>{
 const r={travelDateExact:'2026-11-20',tripDays:2,travelTimeIncluded:true};assert.deepEqual(d.transportWindow(r),{from:'2026-11-20',to:'2026-11-21'});
 const p=d.validateTravelWindow({...r,returnDateExact:'2026-11-22'});assert.equal(p.ok,false);assert.match(p.conflicts[0].question,/含往返2天/);assert.equal(d.transportWindow({...r,returnDateExact:'2026-11-22'}),null);
});
test('抵达或离开日期与实际去返日期冲突，及同日先离开后抵达，均不直接查票',()=>{
 const r={travelDateExact:'2026-11-20',returnDateExact:'2026-11-25',tripDays:3,travelTimeIncluded:false};
 assert.ok(d.validateTravelWindow({...r,departureAt:'2026年11月24日下午3点离开包头'}).conflicts.some(x=>x.field==='departureAt'));
 assert.ok(d.validateTravelWindow({...r,arrivalAt:'2026年11月19日到达包头'}).conflicts.some(x=>x.field==='arrivalAt'));
 const same={travelDateExact:'2026-11-20',returnDateExact:'2026-11-20',travelTimeIncluded:false,arrivalAt:'2026年11月20日下午3点抵达包头',departureAt:'2026年11月20日上午10点离开包头'};assert.ok(d.validateTravelWindow(same).conflicts.some(x=>/离开时刻早于抵达/.test(x.message)));
});
test('半天与一天半包含交通时按连续日历日期推末日，实际时长保持原数值',()=>{
 const half={travelDateExact:'2026-11-30',tripDays:0.5,travelTimeIncluded:true};
 assert.deepEqual(d.transportWindow(half),{from:'2026-11-30',to:'2026-11-30'});assert.equal(half.tripDays,0.5);
 const next={...half,tripDays:1.5};assert.deepEqual(d.transportWindow(next),{from:'2026-11-30',to:'2026-12-01'});assert.equal(next.tripDays,1.5);
 const conflict=d.validateTravelWindow({...next,returnDateExact:'2026-12-02'});assert.equal(conflict.ok,false);assert.match(conflict.conflicts[0].message,/含往返1\.5天.*2026-12-01/);assert.doesNotMatch(conflict.conflicts[0].message,/含往返2天/);
});
test('净研学半天和一天半仅计算研学覆盖日期，实际返程仍须用户明确',()=>{
 const r={travelDateExact:'2026-11-29',activityStartDateExact:'2026-11-30',tripDays:1.5,travelTimeIncluded:false};
 const result=d.validateTravelWindow(r);assert.equal(result.window.activityEnd,'2026-12-01');assert.equal(result.window.to,null);assert.ok(result.missing.includes('returnDateExact'));assert.equal(d.transportWindow(r),null);
 assert.deepEqual(d.transportWindow({...r,returnDateExact:'2026-12-02'}),{from:'2026-11-29',to:'2026-12-02'});
 assert.equal(d.validateTravelWindow({...r,returnDateExact:'2026-11-30'}).ok,false);
 const half={...r,tripDays:0.5};assert.equal(d.validateTravelWindow(half).window.activityEnd,'2026-11-30');assert.equal(d.transportWindow(half),null);
});
test('半天日期缺年月、时长不合法或往返口径未知时不推返程',()=>{
 for(const r of [{travelDate:'11月30日',tripDays:0.5,travelTimeIncluded:true},{travelDateExact:'2026-11-30',tripDays:0.25,travelTimeIncluded:true},{travelDateExact:'2026-11-30',tripDays:1.5,travelTimeIncluded:null}]){
  assert.equal(d.transportWindow(r),null);assert.equal(d.validateTravelWindow(r).window.to,null);
 }
});
