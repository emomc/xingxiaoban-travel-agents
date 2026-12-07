'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {dayCount,periodsFor,durationText}=require('./duration-calendar.cjs');
const {parseDuration}=require('./duration-spec.cjs');
const state=(message,tripDays)=>({requirements:{tripDays},durationSpec:parseDuration(message).durationSpec});
test('calendar count accepts only positive integral and half-day durations without rewriting values',()=>{
  for(const [actual,expected]of [[0.5,1],[1,1],[1.5,2],[28.5,29],[9999.5,10000],[10000,10000]]){
    const requirements={tripDays:actual};assert.equal(dayCount(requirements),expected);assert.equal(requirements.tripDays,actual);
  }
  for(const value of [0,-0.5,0.25,1.25,10000.5,Infinity,NaN,'0.5',null,undefined])assert.equal(dayCount({tripDays:value}),0);
  assert.equal(dayCount(),0);
});
test('legacy integer durations retain full periods only when no duration spec is supplied',()=>{
  const old={requirements:{tripDays:2}};
  assert.deepEqual(periodsFor(old,1),['AM','PM','EVENING']);assert.deepEqual(periodsFor(old,2),['AM','PM','EVENING']);
  for(const day of [0,3,0.5,'1',null])assert.deepEqual(periodsFor(old,day),[]);
  assert.deepEqual(periodsFor({...old,durationSpec:{value:1,days:[{day:1,portion:'FULL'}]}},1),[]);
});
test('half-day AM or PM opens only that explicit period and no exact clock',()=>{
  for(const [message,period,text]of [['研学一个上午','AM','上午'],['研学半天，安排在下午','PM','下午']]){
    const s=state(message,0.5);assert.deepEqual(periodsFor(s,1),[period]);assert.equal(durationText(s),`半天（${text}）`);assert.doesNotMatch(durationText(s),/\d{1,2}:\d{2}/);
  }
});
test('unknown or mismatched partial durations open no assumed full day',()=>{
  const half=state('研学半天',0.5),long=state('研学一天半',1.5);
  assert.deepEqual(periodsFor(half,1),[]);assert.deepEqual(periodsFor(long,1),[]);assert.deepEqual(periodsFor(long,2),[]);
  assert.equal(durationText(half),'半天');assert.equal(durationText(long),'1.5天');
  assert.deepEqual(periodsFor({requirements:{tripDays:0.5}},1),[]);
  assert.deepEqual(periodsFor({...half,requirements:{tripDays:1.5}},1),[]);
  assert.equal(durationText({...half,requirements:{tripDays:1.5}}),'1.5天');
});
test('one-and-half-day allocation follows the user day index rather than assuming last-day morning',()=>{
  const s=state('研学一天半，第一天半天在下午',1.5);
  assert.deepEqual(periodsFor(s,1),['PM']);assert.deepEqual(periodsFor(s,2),['AM','PM','EVENING']);
  assert.equal(durationText(s),'1.5天（第1天下午为半天）');
  const later=state('研学一天半，第2天下午安排半天',1.5);
  assert.deepEqual(periodsFor(later,1),['AM','PM','EVENING']);assert.deepEqual(periodsFor(later,2),['PM']);
});
test('display uses actual duration and rejects invalid calendar quantities',()=>{
  assert.equal(durationText({requirements:{tripDays:28}}),'28天');
  assert.equal(durationText({requirements:{tripDays:0.25}}),'时长待确认');
  assert.equal(durationText({}),'时长待确认');
});
