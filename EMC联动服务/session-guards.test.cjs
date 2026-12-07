'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const guards=require('./guardrails.cjs');
test('model cannot visit a mandatory-session venue early then count its real later session as a repeat',()=>{
 const state={requirements:{tripDays:2,travelTimeIncluded:true,travelDateExact:'2026-11-20',planningMode:'draft'},selectedSpots:['合成馆'],artifacts:{},fixedSessions:[{id:'s',venue:'合成馆',day:2,start:'14:00',end:'15:00',required:true,source:'user_constraint'}]};
 const early=guards.sanitizeDays(state,[{day:1,date:'2026-11-20',events:[{name:'合成馆',kind:'activity',start:'09:00',end:'10:00'}]}]);assert.ok(!early.days[0].events.some(x=>x.name==='合成馆'));assert.match(early.issues.join(''),/预留在第2天/);
 state.routeProgress={days:early.days};const later=guards.sanitizeDays(state,[{day:2,date:'2026-11-21',events:[]}]);assert.equal(later.days[0].events.filter(x=>x.sessionId==='s').length,1);assert.equal(later.days[0].events.find(x=>x.sessionId==='s').start,'14:00');
});
