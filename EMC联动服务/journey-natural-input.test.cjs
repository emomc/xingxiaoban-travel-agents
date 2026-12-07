'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
// Exact formal test wording from outputs/EMC平台模型联动验收/0.8.0_正式多城市测试输入.txt.
const MESSAGE=`新行程：20名师生计划2026年11月20日从呼和浩特出发，全程4天包含所有往返交通。研学方向注重实践，人均不超过2000元。
第一站包头2天，2026年11月20日至2026年11月21日；第二站乌海2天，2026年11月22日至2026年11月23日。
2026年11月22日从包头去乌海，2026年11月23日从乌海返程，最后回鄂尔多斯，2026年11月23日20点前到达鄂尔多斯。
请直接生成讨论草案。只用用户已经选定的场馆，尚未选活动的日期留白待安排；交通、费用、预约没有资料就保留未知，不编班次或报价。
`;
test('正式完整原文在真实Store保留全局起点日期总时长并独立绑定各站活动日与实际交通腿',t=>{
 const store=new Store(':memory:','natural-journey-input-synthetic-00000000000000');t.after(()=>store.db.close());const identity={tenantId:'353067',actorId:'natural-journey',conversationId:'formal-no-network'},packet=store.begin(identity,MESSAGE,'formal-natural-input'),state=store.snapshot(store.scope(identity)).state;
 assert.equal(state.requirements.departCity,'呼和浩特',JSON.stringify(state.turnInterpretation));assert.equal(state.requirements.travelDateExact,'2026-11-20');assert.equal(state.requirements.tripDays,4);assert.equal(state.requirements.travelTimeIncluded,true);assert.equal(state.requirements.groupSize,20);assert.equal(state.requirements.budgetLimit,2000);assert.equal(state.requirements.returnDestination,'鄂尔多斯');assert.notEqual(state.requirements.destination,'乌海');assert.notEqual(state.requirements.destination,'鄂尔多斯');assert.deepEqual(state.journeyStops.map(s=>[s.city,s.stayDays,s.startDateExact,s.endDateExact]),[['包头',2,'2026-11-20','2026-11-21'],['乌海',2,'2026-11-22','2026-11-23']]);assert.deepEqual(state.journeyLegPlan.legs.map(l=>[l.from,l.to,l.dateExact]),[['呼和浩特','包头','2026-11-20'],['包头','乌海','2026-11-22'],['乌海','鄂尔多斯','2026-11-23']]);assert.match(state.journeyLegPlan.legs[2].hardConditions.leg_arrivalAt,/2026年11月23日20点前到达鄂尔多斯/);assert.equal(packet.roleId,'01',packet.replyText);
});
