'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {transportIssues}=require('./guardrails.cjs'),{parseDuration}=require('./duration-spec.cjs');
const {resourcePlan}=require('./resource-queries.cjs');
const state=()=>({requirements:{tripDays:0.5,travelTimeIncluded:true,travelDateExact:'2026-11-21'},durationSpec:parseDuration('研学半天，下午').durationSpec,fixedSessions:[{id:'synthetic-only',source:'user_constraint',required:true,venue:'合成馆',day:1,start:'14:00',end:'15:30'}],artifacts:{}});
test('actual half-day visitor example rejects morning outgoing and return before mandatory session ends',()=>{
 const s=state(),o={outbound:{depart:'09:30',arrive:'11:10'},return:{depart:'14:55',arrive:'16:54'}};
 const issues=transportIssues(o,s.requirements,s);assert.ok(issues.some(x=>x.includes('半天时段')));assert.ok(issues.some(x=>x.includes('早于')&&x.includes('15:30')));
});
test('nominal clocks may fit but equal endpoints cannot imply zero-minute station transfer',()=>{
 const s=state(),o={outbound:{depart:'12:10',arrive:'14:00'},return:{depart:'15:30',arrive:'17:20'}};
 const issues=transportIssues(o,s.requirements,s);assert.ok(issues.some(x=>x.includes('结束同刻')));assert.ok(issues.some(x=>x.includes('开始同刻')));
 assert.deepEqual(transportIssues({outbound:{depart:'12:10',arrive:'13:00'},return:{depart:'16:20',arrive:'17:30'}},s.requirements,s),[]);
});
test('net half-day does not impose the afternoon scope on separate travel dates or invent arrival dates',()=>{
 const s=state();Object.assign(s.requirements,{travelTimeIncluded:false,travelDateExact:'2026-11-20',activityStartDateExact:'2026-11-21',returnDateExact:'2026-11-22'});
 const issues=transportIssues({outbound:{depart:'09:30',arrive:'11:10'},return:{depart:'14:55',arrive:'16:54'}},s.requirements,s);assert.deepEqual(issues,[]);
});
test('supplier query receives the actual half-day scope and complete mandatory-session constraint',()=>{
 const s=state();Object.assign(s.requirements,{departCity:'呼和浩特',destination:'包头'});s.confirmedDestination=true;
 const p=resourcePlan('04',s);assert.ok(p.queries.length);for(const q of p.queries){assert.match(q.query,/半天（下午）且包含往返交通/);assert.match(q.query,/2026-11-21 14:00至15:30 合成馆/);assert.ok(q.query.length<=200);}
});
