'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const g=require('./guardrails.cjs');
function state(extra={}){return {requirements:{planningMode:'draft',tripDays:1,travelTimeIncluded:true,travelDateExact:'2026-11-21',returnBy:'17点前返校',...extra},selectedSpots:[],artifacts:{}};}
test('one explicit journey date resolves a time-only return deadline without borrowing the current date',()=>{
 const s=state();assert.equal(g.deadline(s.requirements).date,'2026-11-21');assert.equal(g.deadline(s.requirements).resolved,true);
 for(const extra of [{travelDateExact:null},{tripDays:2},{returnBy:'明天17点前返校'}])assert.notEqual(g.deadline(state(extra).requirements)?.resolved,true);
 const net=state({travelTimeIncluded:false,activityStartDateExact:'2026-11-22',returnDateExact:'2026-11-23'});assert.equal(g.deadline(net.requirements).resolved,false);
});
test('actual one-day visitor case keeps lunch and removes automatic dinner and overnight after return',()=>{
 const s=state(),result=g.sanitizeDays(s,[{day:1,date:'2026-11-21',events:[]}]);
 const names=result.days[0].events.map(e=>e.name);assert.ok(names.includes('午餐'));assert.ok(!names.includes('晚餐'));assert.ok(!names.includes('休息'));assert.ok(result.issues.some(x=>/晚餐.*返校截止/.test(x)));
 assert.equal(s.requirements.returnBy,'17点前返校');
});
test('multi-day routines retain intermediate nights but never add a night after an included return day',()=>{
 const s=state({tripDays:2,returnBy:'2026年11月22日18点前返校'}),result=g.sanitizeDays(s,[{day:1,date:'2026-11-21',events:[]},{day:2,date:'2026-11-22',events:[]}]);
 assert.ok(result.days[0].events.some(e=>e.name==='休息'));assert.ok(!result.days[1].events.some(e=>e.name==='休息'));assert.ok(!result.days[1].events.some(e=>e.name==='晚餐'));
});
test('explicit later actual return permits a final activity night and user routine records remain unchanged',()=>{
 const s=state({travelTimeIncluded:false,activityStartDateExact:'2026-11-21',returnDateExact:'2026-11-22',returnBy:null}),result=g.sanitizeDays(s,[{day:1,date:'2026-11-21',events:[]}]);
 assert.ok(result.days[0].events.some(e=>e.name==='休息'));
 const confirmed=state();confirmed.dailyPlan={routine:{confirmed:true,value:{breakfast:'07:00-08:00',lunch:'12:00-13:00',dinner:'18:00-19:00',nap:null,sleep:'22:00-07:00'}}};
 const before=JSON.stringify(confirmed.dailyPlan.routine);g.sanitizeDays(confirmed,[{day:1,date:'2026-11-21',events:[]}]);assert.equal(JSON.stringify(confirmed.dailyPlan.routine),before);
});
test('ambiguous midnight and contradictory daypart clocks never become a feasible deadline',()=>{
 for(const returnBy of ['2026年11月21日晚上12点前返校','2026年11月21日上午17点前返校','2026年11月21日17点或18点前返校'])assert.equal(g.deadline(state({returnBy}).requirements),null,returnBy);
 assert.equal(g.deadline(state({returnBy:'2026年11月21日下午5点前返校'}).requirements).time,'17:00');
});
test('confirmed same-date early-morning sleep is retained on the final day',()=>{
 const s=state();s.dailyPlan={routine:{confirmed:true,value:{breakfast:'07:00-08:00',lunch:'12:00-13:00',dinner:'18:00-19:00',nap:null,sleep:'00:00-07:00'}}};
 const out=g.sanitizeDays(s,[{day:1,date:'2026-11-21',events:[]}]);assert.ok(out.days[0].events.some(e=>e.name==='休息'&&e.start==='00:00'&&e.end==='07:00'));
});
