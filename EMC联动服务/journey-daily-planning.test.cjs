'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const j=require('./journey-daily-planning.cjs');
const clone=x=>JSON.parse(JSON.stringify(x));
function half(){return {requirements:{departCity:'呼和浩特',tripDays:1,travelTimeIncluded:true,planningMode:'guided'},durationSpec:{value:1,days:[{day:1,portion:'FULL'}]},journeyStops:[{id:'a',city:'包头',order:1,stayDays:.5,stayPortion:'AM',startDateExact:'2026-11-20',source:'user_constraint'},{id:'b',city:'乌海',order:2,stayDays:.5,stayPortion:'PM',startDateExact:'2026-11-20',source:'user_constraint'}],journeyExecution:{stops:Object.fromEntries(['a','b'].map(id=>[id,{city:id==='a'?'包头':'乌海',selectedSpots:[],venue:{result:{data:{candidates:[{name:'同名实践馆',suggestedMinutes:30}]}}}}])),legs:{}},fixedSessions:[],artifacts:{}};}
test('同一全局日两城半天各限自己的时段，复访同名馆按stopId隔离且不复制另一站作息确认',()=>{
 const s=half();j.gate(s,'a');j.handleTurn(s,'使用这份作息');j.handleTurn(s,'上午0、下午1、晚上0');assert.equal(s.journeyExecution.stops.a.dailyPlan.targets.defaults.PM,null);assert.match(s.awaiting.questions[0],/不包含/);j.handleTurn(s,'上午1、下午0、晚上0');j.handleTurn(s,'1');j.handleTurn(s,'确认每日景点');assert.equal(j.complete(s,'a'),true);const a=clone(s.journeyExecution.stops.a);j.gate(s,'b');assert.equal(s.journeyExecution.stops.b.dailyPlan.routine.confirmed,false);j.handleTurn(s,'使用这份作息');j.handleTurn(s,'上午0、下午1、晚上0');j.handleTurn(s,'本站第1天下午选1');j.handleTurn(s,'确认每日景点');assert.equal(j.complete(s,'b'),true);assert.deepEqual(s.journeyExecution.stops.a,a);assert.deepEqual(s.journeyExecution.stops.a.dailyPlan.days[1].AM.names,['同名实践馆']);assert.deepEqual(s.journeyExecution.stops.b.dailyPlan.days[1].PM.names,['同名实践馆']);
});
test('没有当前站时同日跨城全局日编辑先问站点；显式站内日序不落别站且保留未改时段',()=>{
 const s=half();const out=j.handleTurn(s,'全程第1天重新选择上午和下午');assert.equal(out.handled,true);assert.match(out.reply,/第几站/);assert.equal(s.journeyExecution.stops.a.dailyPlan,undefined);j.gate(s,'b');j.handleTurn(s,'使用这份作息');j.handleTurn(s,'上午0、下午0、晚上0');j.handleTurn(s,'确认每日景点');s.awaiting=null;const changed=j.handleTurn(s,'第2站本站第1天下午目标1');assert.equal(changed.handled,true);assert.equal(s.journeyExecution.stops.b.dailyPlan.targets.overrides[1].PM,1);assert.equal(s.journeyExecution.stops.a.dailyPlan,undefined);
});
test('显式日编辑不能越过作息确认；全局fixedSessions原日序与原话始终只读',()=>{
 const s=half();s.fixedSessions=[{id:'f',stopId:'b',source:'user_constraint',required:true,venue:'同名实践馆',day:1,date:'2026-11-20',start:'14:00',end:'15:00',raw:'原固定实践课'}];const before=clone(s.fixedSessions);const out=j.handleTurn(s,'第2站全程第1天下午选1');assert.equal(out.handled,true);assert.equal(s.journeyExecution.stops.b.dailyPlan.routine.confirmed,false);assert.equal(j.complete(s,'b'),false);assert.deepEqual(s.fixedSessions,before);j.handleTurn(s,'使用这份作息');assert.ok(s.journeyExecution.stops.b.dailyPlan.requiredSpots.includes('同名实践馆'));
});

test('跨站目标各自消费原文片段，混入同轮主人数修改保持未消费供总控解析',()=>{
 const s=half();for(const id of ['a','b']){j.gate(s,id);j.handleTurn(s,'使用这份作息');j.handleTurn(s,'上午0、下午0、晚上0');j.handleTurn(s,'确认每日景点');}s.awaiting=null;
 const raw='第一站全程第1天上午目标1；第二站本站第1天下午目标1；人数改21',out=j.handleTurn(s,raw);assert.equal(out.handled,true);assert.equal(s.journeyExecution.stops.a.dailyPlan.targets.overrides[1].AM,1);assert.equal(s.journeyExecution.stops.b.dailyPlan.targets.overrides[1].PM,1);assert.notEqual(s.journeyExecution.stops.a.dailyPlan.targets.overrides[1].PM,1);assert.equal(out.consumedSpans.length,2);assert.ok(out.consumedSpans.every(span=>raw.slice(span.start,span.end)===span.raw&&!span.raw.includes('人数')));
});
