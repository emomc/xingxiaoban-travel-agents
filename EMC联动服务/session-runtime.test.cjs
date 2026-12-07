'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {maskSessionSpans,applySessionTurn}=require('./session-runtime.cjs');
test('fixed activity date and booked participant claim are masked without consuming main departure, return, total or budget',()=>{
 const s={requirements:{groupSize:20,tripDays:2},conditionRevision:1,artifacts:{'03':{},'04':{},'05':{},'06':{}},selectedSpots:[]};
 const msg='2026年11月20日从呼和浩特出发，2026年11月21日14:00-15:30在合成馆参加讲座，必须参加，已预约17人，2026年11月22日返校，人数改21，预算人均500元';
 const p=applySessionTurn(s,msg);assert.equal(p.applied,true);assert.equal(s.fixedSessions.length,1);assert.equal(s.fixedSessions[0].date,'2026-11-21');assert.ok(p.controlMessage.includes('2026年11月20日从呼和浩特出发'));assert.ok(p.controlMessage.includes('2026年11月22日返校'));assert.ok(p.controlMessage.includes('人数改21'));assert.ok(!p.controlMessage.includes('已预约17人'));assert.equal(s.requirements.groupSize,20);assert.equal(s.artifacts['03'].stale,undefined);assert.equal(s.artifacts['04'].stale,undefined);assert.equal(s.artifacts['05'].stale,true);assert.deepEqual(s.selectedSpots,['合成馆']);
});
test('pending activity fill consumes only its fields, keeps the original venue and does not overwrite departure date',()=>{
 const s={requirements:{travelDateExact:'2026-11-20'},conditionRevision:1,artifacts:{},selectedSpots:[]};
 applySessionTurn(s,'我们要在合成馆参加木工课程');assert.equal(s.pendingFixedSessions.length,1);
 const p=applySessionTurn(s,'2026年11月21日14:00-15:30，人数改21');assert.equal(s.pendingFixedSessions.length,0);assert.equal(s.fixedSessions[0].venue,'合成馆');assert.equal(s.requirements.travelDateExact,'2026-11-20');assert.equal(p.controlMessage.trim(),'，人数改21');
});
test('mask rejects invalid or nonmatching spans and preserves UTF-16 offsets',()=>{
 const msg='🚌出发，讲座，人数21';assert.equal(maskSessionSpans(msg,[{start:5,end:7,raw:'讲座'}]),'🚌出发，  ，人数21');assert.equal(maskSessionSpans(msg,[{start:0,end:999,raw:msg},{start:5,end:7,raw:'错误'}]),msg);
});
