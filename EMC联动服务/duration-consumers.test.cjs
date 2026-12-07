'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {parseDuration}=require('./duration-spec.cjs'),guards=require('./guardrails.cjs');
const {renderItineraryHtml,renderItineraryCsv}=require('./itinerary-display.cjs');
const {checkFixedSessions}=require('./fixed-sessions.cjs');
const {resourcePlan}=require('./resource-queries.cjs');
function state(message){const durationSpec=parseDuration(message).durationSpec;return {requirements:{tripDays:durationSpec.value,planningMode:'draft',travelDateExact:'2026-11-20',travelTimeIncluded:true},durationSpec,artifacts:{},selectedSpots:['合成场馆']};}
test('afternoon half-day withdraws morning model clock, preserves site intention and never adds default full-day meals or night',()=>{
 const s=state('研学半天，下午'),out=guards.sanitizeDays(s,[{day:1,date:'2026-11-20',events:[{name:'合成场馆',start:'09:00',end:'10:00',kind:'activity'}]}]);
 assert.equal(out.days[0].events.length,1);assert.equal(out.days[0].events[0].start,null);assert.match(out.days[0].events[0].verification,/研学时段/);assert.ok(out.issues.length);assert.ok(!s.dailyPlan);
});
test('one-and-half days retain full-day defaults only on the full calendar date',()=>{
 const s=state('研学一天半，第2天上午半天');const out=guards.sanitizeDays(s,[{day:1,events:[]},{day:2,events:[]}]);assert.ok(out.days[0].events.some(e=>e.name==='休息'));assert.deepEqual(out.days[1].events,[]);
});
test('half-day export preserves actual duration and specific day scope, no global full-day meal heading',()=>{
 const s=state('研学半天，下午');s.artifacts['03']={result:{data:{routine:require('./daily-planning.cjs').DEFAULT_ROUTINE}}};s.artifacts['05']={result:{data:{days:[{day:1,date:'2026-11-20',events:[]}]}}};
 const html=renderItineraryHtml(s),csv=renderItineraryCsv(s);assert.match(html,/半天（下午）/);assert.match(html,/本日只安排下午半天/);assert.doesNotMatch(html,/<h2>三餐与休息/);assert.doesNotMatch(html,/计划1天/);assert.match(csv,/下午半天/);
});
test('fixed sessions use touched-date count for 1.5-day trip and enforce the explicit half-day period',()=>{
 const s=state('研学一天半，第2天上午半天'),row={id:'synthetic-only',venue:'合成场馆',day:2,date:'2026-11-21',start:'14:00',end:'15:00',source:'user_constraint',required:true};
 const out=checkFixedSessions([row],s.requirements,[],{durationSpec:s.durationSpec});assert.ok(out.violations.some(x=>x.code==='session_outside_duration'));assert.ok(!out.violations.some(x=>x.code==='session_outside_trip'));
 const okay=checkFixedSessions([{...row,start:'09:00',end:'10:00'}],s.requirements,[],{durationSpec:s.durationSpec});assert.deepEqual(okay.conflicts,[]);
});
test('half-day does not imply a hotel night, while one net study day may have explicit overnight travel dates',()=>{
 const s=state('研学半天，下午');Object.assign(s.requirements,{departCity:'呼和浩特',destination:'包头'});s.confirmedDestination=true;
 assert.ok(!resourcePlan('06',s).queries.some(x=>x.kind==='lodging'));
 Object.assign(s.requirements,{tripDays:1,travelTimeIncluded:false,activityStartDateExact:'2026-11-21',returnDateExact:'2026-11-22'});
 assert.ok(resourcePlan('06',s).queries.some(x=>x.kind==='lodging'));
});
