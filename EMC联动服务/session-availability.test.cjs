'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {interpretSessionTurn}=require('./session-turns.cjs');
test('actual visitor phrasing about unknown course availability never creates a second course',()=>{
 const message='这个半天安排在下午，人数改21。第1天14:00-15:30在包头博物馆参加手工课程，必须参加，课程和团体预约尚未核实。其他条件不变。';
 const p=interpretSessionTurn({selectedSpots:['包头博物馆']},message);assert.equal(p.sessions.length,1);assert.equal(p.pending.length,0);assert.deepEqual(p.questions,[]);assert.equal(p.sessions[0].start,'14:00');assert.equal(p.sessions[0].providerConfirmation,'unknown');
});
test('standalone verification note does not add a pending activity or claim confirmed booking',()=>{
 for(const message of ['课程和团体预约尚未核实','这场课程的接待名额未知','讲座开放时间待核实']){const p=interpretSessionTurn({},message);assert.equal(p.pending.length,0);assert.equal(p.sessions.length,0);}
});
test('repair only removes a fieldless verification note created by the previous parser',()=>{
 const bad={id:'pending-note',operation:'add',source:'user_constraint',fields:{description:'课程',required:false},raw:'课程和团体预约尚未核实',missing:['venue','date','time']};
 const genuine={id:'pending-course',operation:'add',source:'user_constraint',fields:{venue:'合成馆',description:'讲座'},raw:'合成馆讲座时间尚未核实',missing:['date','time']};
 const p=interpretSessionTurn({pendingFixedSessions:[bad,genuine]},'继续规划');assert.equal(p.handled,true);assert.equal(p.changed,true);assert.equal(p.pending.length,1);assert.equal(p.pending[0].id,'pending-course');
});
