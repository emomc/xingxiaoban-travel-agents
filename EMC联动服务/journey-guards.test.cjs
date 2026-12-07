'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const itinerary=require('./itinerary.cjs'),g=require('./guardrails.cjs');
const r={travelDateExact:'2026-11-20',activityStartDateExact:'2026-11-21',returnDateExact:'2026-11-23',tripDays:2,travelTimeIncluded:false,returnBy:'2026年11月23日18点前返校'};
test('净研学日与额外去返程分开，不能把20/23日城际交通塞进21/22日',()=>{
 const state={requirements:r,artifacts:{},selectedSpots:['合成馆'],recommendedTransport:{outbound:{train:'K1'},return:{train:'K2'}}};
 const window=itinerary.journeyWindow(r);assert.deepEqual(window.travelEdges.map(x=>x.date),['2026-11-20','2026-11-23']);assert.equal(window.activityStartDate,'2026-11-21');assert.equal(window.activityEndDate,'2026-11-22');
 const out=g.sanitizeDays(state,[{day:1,date:'2026-11-21',events:[{name:'K1去程',kind:'transport',start:'09:00',end:'10:00'},{name:'合成馆',kind:'activity',start:'10:30',end:'11:30'}]},{day:2,date:'2026-11-22',events:[{name:'K2返程',kind:'transport',start:'14:00',end:'15:00'}]}]);
 assert.equal(out.days[0].events.length,1);assert.equal(out.days[0].events[0].name,'合成馆');assert.equal(out.days[1].events.length,0);assert.equal(out.issues.length,2);
});
test('返校截止核对实际返程23日，不能用净研学第2天22日冒充返程日期',()=>{
 assert.equal(g.deadline(r).date,'2026-11-23');assert.equal(g.deadline(r).resolved,true);
 assert.ok(g.transportIssues({return:{depart:'17:00',arrive:'19:00'}},r).some(x=>x.includes('18:00')));assert.deepEqual(g.transportIssues({return:{depart:'13:00',arrive:'16:00'}},r),[]);
 const earlier={...r,returnBy:'2026年11月22日18点前返校'};assert.ok(g.review({requirements:earlier,artifacts:{}}).conflicts.some(x=>x.includes('实际返程')));
 assert.ok(g.transportIssues({return:{depart:'13:00',arrive:'16:00'}},earlier).some(x=>x.includes('实际返程')));
});
test('缺实际返程不会补出交通日，也不因有净研学两天而默认22日返程',()=>{
 const incomplete={...r,returnDateExact:undefined,returnBy:undefined};assert.equal(itinerary.journeyWindow(incomplete).returnDepartureDate,null);assert.equal(itinerary.journeyWindow(incomplete).datesResolved,false);assert.deepEqual(itinerary.journeyWindow(incomplete).travelEdges.map(x=>x.kind),['outbound']);
});
test('没有交通证据时不保留模型精确接驳时刻，保留该交通需求而不当已落实',()=>{
 const out=g.sanitizeDays({requirements:{},artifacts:{},selectedSpots:[]},[{day:1,events:[{name:'学校至车站接驳',kind:'transport',start:'08:00',end:'08:15'}]}]);assert.equal(out.days[0].events.length,1);assert.equal(out.days[0].events[0].start,null);assert.equal(out.days[0].events[0].end,null);assert.match(out.days[0].events[0].verification,/待核实/);
});
test('总控接入用户抵达离开边界：撤回不可能时刻但保留已选意向，日期本身越界仍硬阻断',()=>{
 const state={requirements:{...r,arrivalAt:'2026年11月21日13:00抵达包头',departureAt:'2026年11月23日10:00离开包头'},artifacts:{},selectedSpots:['合成馆']};
 const out=g.sanitizeDays(state,[{day:1,date:'2026-11-21',events:[{name:'合成馆',kind:'activity',start:'09:00',end:'11:00'}]}]);assert.equal(out.days[0].events[0].name,'合成馆');assert.equal(out.days[0].events[0].start,null);assert.equal(out.days[0].events[0].end,null);assert.match(out.days[0].events[0].verification,/抵达或离开边界/);
 state.artifacts['05']={result:{data:{days:[{day:1,date:'2026-11-20',events:[{name:'合成馆',kind:'activity',start:null,end:null}]}]}}};assert.ok(g.review(state).conflicts.some(x=>x.includes('早于明确抵达')));
});
test('明确23日10点离开时不能采用14:55班次；无需返校截止也应核对该离开条件',()=>{
 const exact={...r,departureAt:'2026年11月23日10:00离开包头返程'};assert.ok(g.transportIssues({return:{depart:'14:55',arrive:'16:54'}},exact).some(x=>x.includes('10:00')&&x.includes('不一致')));assert.ok(g.transportIssues({return:{depart:'14:55',arrive:'16:54'}},{...exact,returnBy:undefined}).some(x=>x.includes('不一致')));assert.deepEqual(g.transportIssues({return:{depart:'10:00',arrive:'12:00'}},exact),[]);
});
test('活动时间全部未知也必须计入待安排天数，不能因已有馆名就说0天待安排',()=>{
 const state={requirements:{tripDays:2},artifacts:{'05':{result:{data:{days:[{day:1,events:[{name:'已选场馆A',kind:'activity',start:null,end:null}]},{day:2,events:[{name:'已选场馆B',kind:'activity',start:null,end:null}]}]}}}}};const coverage=itinerary.coverage(state);assert.equal(coverage.activityDays,2);assert.deepEqual(coverage.unallocatedDays,[1,2]);
});
