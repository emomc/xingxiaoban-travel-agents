'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const itinerary=require('./itinerary.cjs');
const {parseDuration}=require('./duration-spec.cjs');
const make=(tripDays,message='研学半天',extra={})=>({requirements:{tripDays,travelTimeIncluded:true,travelDateExact:'2026-11-30',...extra},durationSpec:parseDuration(message).durationSpec,selectedSpots:['场馆甲'],artifacts:{}});
test('half-day calendar and batch use one calendar row while keeping actual duration 0.5',()=>{
  const s=make(0.5,'研学半天，安排在上午'),before=JSON.stringify(s.requirements);
  assert.deepEqual(itinerary.calendar(s.requirements).map(x=>x.date),['2026-11-30']);
  const request=itinerary.nextWindow(s);assert.equal(request.totalDays,1);assert.equal(request.calendarDayCount,1);assert.equal(request.actualDurationDays,0.5);assert.deepEqual(request.expectedDays[0].periods,['AM']);
  assert.equal(JSON.stringify(s.requirements),before);assert.equal(s.routeProgress.actualDurationDays,0.5);
  const journey=itinerary.journeyWindow(s.requirements);assert.equal(journey.activityDayCount,0.5);assert.equal(journey.actualDurationDays,0.5);assert.equal(journey.activityCalendarDayCount,1);assert.equal(journey.returnDepartureDate,'2026-11-30');
});
test('one-and-half-day calendar crosses months and coverage requires both rows, not two full activity days',()=>{
  const s=make(1.5,'研学一天半，第2天下午安排半天');
  assert.deepEqual(itinerary.calendar(s.requirements).map(x=>x.date),['2026-11-30','2026-12-01']);
  const request=itinerary.nextWindow(s);assert.equal(request.actualDurationDays,1.5);assert.equal(request.totalDays,2);assert.deepEqual(request.expectedDays.map(x=>x.periods),[['AM','PM','EVENING'],['PM']]);
  const days=itinerary.validateBatch({days:[{day:1,date:'2026-11-30',events:[{name:'场馆甲',start:null,end:null,kind:'activity'}]},{day:2,date:'2026-12-01',events:[],note:'半天安排待核实'}]},request,s.requirements);
  assert.equal(itinerary.acceptBatch(s,'test-task',days).complete,true);
  s.artifacts['05']={result:{data:{days}}};
  const coverage=itinerary.coverage(s);assert.equal(coverage.complete,true);assert.equal(coverage.totalDays,2);assert.equal(coverage.calendarDayCount,2);assert.equal(coverage.actualDurationDays,1.5);assert.equal(coverage.activityDays,1);
  s.artifacts['05'].result.data.days=days.slice(0,1);assert.deepEqual(itinerary.coverage(s).missingDays,[2]);
});
test('unknown half-day allocation stays empty in each expected day and a later period change resets the signature',()=>{
  const s=make(1.5,'研学一天半');
  const request=itinerary.nextWindow(s),signature=itinerary.planningSignature(s);
  assert.ok(request.expectedDays.every(x=>x.periods.length===0));
  const prior=s.durationSpec;s.durationSpec=parseDuration('第2天下午',prior).durationSpec;
  assert.notEqual(itinerary.planningSignature(s),signature);assert.deepEqual(itinerary.nextWindow(s).expectedDays[1].periods,['PM']);
});
test('partial-date calendar never borrows a year and net duration never creates return transport dates',()=>{
  const partial=make(0.5,'研学半天',{travelDate:'11月30日',travelDateExact:null});
  assert.deepEqual(itinerary.calendar(partial.requirements),[]);assert.equal(itinerary.nextWindow(partial).expectedDays[0].date,null);
  const net=make(1.5,'研学一天半',{travelTimeIncluded:false,activityStartDateExact:'2026-11-30',travelDateExact:'2026-11-29'});
  const journey=itinerary.journeyWindow(net.requirements);assert.equal(journey.returnDepartureDate,null);assert.equal(journey.activityEndDate,'2026-12-01');assert.equal(journey.datesResolved,false);
  assert.equal(journey.actualDurationDays,1.5);assert.equal(net.requirements.tripDays,1.5);
});
test('unsupported fractions create neither a route calendar nor a batch',()=>{
  const s=make(0.25,'研学0.25天');assert.deepEqual(itinerary.calendar(s.requirements),[]);assert.equal(itinerary.nextWindow(s),null);assert.equal(itinerary.coverage(s).complete,false);
});
