'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const policy=require('./rail-presale.cjs');
const state=(extra={})=>({requirements:{departCity:'呼和浩特',destination:'西安',travelDateExact:'2026-12-20',tripDays:8,travelTimeIncluded:true,transportMode:'火车',...extra}});
test('15天含当天按中国时区计算，12月20日常规开售窗口从12月6日起',()=>{
 assert.equal(policy.chinaDate(new Date('2026-11-13T16:01:00Z')),'2026-11-14');
 const s=state({returnDateExact:'2026-12-26'}),p=policy.info(s,{today:'2026-11-14'});assert.equal(p.through,'2026-11-28');assert.deepEqual(p.legs.map(l=>[l.leg,l.expectedWindowEntryDate]),[['去程','2026-12-06'],['返程','2026-12-12']]);
 const text=policy.explanation(s,{today:'2026-11-14'});assert.match(text,/正常限制，不表示本系统故障，也不表示已经售罄/);assert.match(text,/预售期内若接口未返回或查询失败，会单独说明/);assert.match(text,/12306/);
});
test('第15天仍在预售窗口，第16天才超窗；窗口内失败不能嫁接成未开售',()=>{
 const inside=policy.info(state({travelDateExact:'2026-11-28'}),{today:'2026-11-14'});assert.equal(inside.legs[0].status,'within_presale');
 const text=policy.explanation(state({travelDateExact:'2026-11-28'}),{today:'2026-11-14'});assert.doesNotMatch(text,/不表示本系统故障|超出常规预售范围/);
 assert.equal(policy.info(state({travelDateExact:'2026-11-29'}),{today:'2026-11-14'}).legs[0].status,'outside_presale');
});
test('返程不拿全程末日猜实际发车日，未定日期不制造开售日，航空公路不套铁路规则',()=>{
 assert.equal(policy.info(state(),{today:'2026-11-14'}).legs.length,1);
 for(const transportMode of ['飞机','航空','包车','自驾'])assert.equal(policy.explanation(state({transportMode}),{today:'2026-11-14'}),'');
 const p=policy.info(state({departureAt:'2026年12月26日15:00离开西安'}),{today:'2026-11-14'});assert.equal(p.legs[1].departureDate,'2026-12-26');
 const unknown=state({travelDateExact:null});assert.equal(policy.info(unknown,{today:'2026-11-14'}).legs.length,0);assert.doesNotMatch(policy.explanation(unknown,{today:'2026-11-14'}),/预计2026/);
});
