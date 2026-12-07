'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {interpretSessionTurn}=require('./session-turns.cjs');
const venue='草原手工课程体验馆';
const course=(extra={})=>({id:'course-a',source:'user_constraint',providerConfirmation:'unknown',venue,day:1,date:'2026-11-21',start:'14:00',end:'15:00',description:'手工课程',required:true,...extra});
const fixture=()=>({selectedSpots:[venue],fixedSessions:[course()],pendingFixedSessions:[]});

test('取消日选必选场馆不删除场馆名内含课程的固定课，也不吞日选原话',()=>{
 for(const raw of [`第一站全程第1天下午取消必选${venue}`,`第1天14:00取消必选${venue}`,`${venue}不再必选`,`从每天必选中移出必选${venue}`]){
  const state=fixture(),out=interpretSessionTurn(state,raw);
  assert.equal(out.sessions.length,1,raw);assert.equal(out.sessions[0].id,'course-a');
  assert.equal(out.sessionsChanged,false,raw);assert.equal(out.changed,false,raw);
  assert.deepEqual(out.pending,[],raw);assert.deepEqual(out.consumedSpans,[],raw);
 }
});

test('场馆名之外明确取消手工课或课程，继续按唯一场次取消协议',()=>{
 for(const raw of ['取消手工课','取消第1天14点课程',`取消${venue}的手工课`]){
  const out=interpretSessionTurn(fixture(),raw);assert.equal(out.sessions.length,0,raw);assert.equal(out.pending.length,0,raw);assert.equal(out.evidence[0]?.action,'cancel',raw);
 }
});

test('两场同名课程取消仍需定位，明确日期时刻只取消对应一场',()=>{
 const state=fixture();state.fixedSessions.push(course({id:'course-b',day:2,date:'2026-11-22',start:'09:00',end:'10:00'}));
 const ambiguous=interpretSessionTurn(state,'取消手工课');assert.equal(ambiguous.sessions.length,2);assert.equal(ambiguous.pending.length,1);assert.ok(ambiguous.questions.some(q=>q.includes('哪一场')));
 const exact=interpretSessionTurn(state,'取消第2天09:00课程');assert.deepEqual(exact.sessions.map(s=>s.id),['course-a']);assert.deepEqual(exact.pending,[]);
});

test('场馆必选取消不阻止同轮另一场显式取消，也不消费人数修改',()=>{
 const state=fixture();state.fixedSessions.push(course({id:'other-course',venue:'另一馆',day:2,description:'讲座'}));state.selectedSpots.push('另一馆');
 const raw=`第一站第1天下午取消必选${venue}，取消另一馆讲座，人数改21`,out=interpretSessionTurn(state,raw);
 assert.deepEqual(out.sessions.map(s=>s.id),['course-a']);assert.deepEqual(out.consumedSpans.map(s=>s.raw),['取消另一馆讲座']);
 assert.equal(out.sessions[0].required,true);
});
