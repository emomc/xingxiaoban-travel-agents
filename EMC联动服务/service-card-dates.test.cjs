'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {serviceDateEvidence}=require('./transport-date-evidence.cjs'),g=require('./guardrails.cjs'),{Store}=require('./core.cjs'),tickets=require('./ticket-plan.cjs'),selection=require('./transport-selection.cjs');
const intro='小团已完成只读查询。针对师生在2026年11月15日从呼和浩特出发、2026年11月24日返回呼和浩特的往返行程，为你整理参考方案。';
const links=['https://example.invalid/card-out','https://example.invalid/card-back'];
const cards=[`D2798 呼和浩特东→西安北 11.15 07:08→14:03 总6h55m 二等座 ¥386`,`D2810 西安北→呼和浩特东 11.24 10:05→16:38 总6h33m 二等座 ¥383`];
const markdown=intro+'\n'+cards.map((q,i)=>`[${q}](${links[i]})`).join('\n');
function dates(quote,extra={}){return serviceDateEvidence(quote,{depart:'07:08',arrive:'14:03',departureDateExact:'2026-11-15',sourceText:markdown,...extra});}
test('实际供应方卡片的月日与源正文完整年月日相互绑定，再按明确历时计算到达日',()=>{
 const d=dates(cards[0]);assert.equal(d.valid,true);assert.equal(d.providerDepartureDateExact,'2026-11-15');assert.equal(d.arrivalDateExact,'2026-11-15');assert.equal(d.departureDateBasis,'supplier_preamble_exact_date_and_card_month_day');assert.equal(d.arrivalDateBasis,'supplier_departure_date_plus_explicit_duration');
});
test('没有完整源日期、只有请求日期或元数据日期，不能为缩写卡片补年份',()=>{
 for(const sourceText of [cards[0],'查询日期：2026-11-15\n'+cards[0],'查询窗口2026-11-15至2026-11-24\n'+cards[0]]){const d=dates(cards[0],{sourceText});assert.equal(d.providerDepartureDateExact,null);assert.equal(d.arrivalDateExact,null);}
 const d=dates(cards[0],{sourceText:'参考2025年11月15日及2026年11月15日行程。\n'+markdown});assert.equal(d.valid,false);assert.equal(d.reason,'ambiguous_supplier_card_year');
});
test('跨夜只按同一服务卡片的明确历时换日，不用钟点大小猜；冲突历时拒绝',()=>{
 const q='K1 呼和浩特→西安 2026-11-15 21:00→06:00 总9h 硬卧 ¥100';
 const d=dates(q,{depart:'21:00',arrive:'06:00'});assert.equal(d.arrivalDateExact,'2026-11-16');
 assert.equal(dates(q.replace('总9h',''),{depart:'21:00',arrive:'06:00'}).arrivalDateExact,null);
 assert.equal(dates(q.replace('总9h','总8h'),{depart:'21:00',arrive:'06:00'}).valid,false);
});
test('真实04 Store格式回归：去返日期和来源均可核对，展示可选整套参考，不再全部挡掉',t=>{
 const store=new Store(':memory:','card-dates-source-fixture-synthetic-000000000');t.after(()=>store.db.close());
 const option={name:'动车往返',outbound:{train:'D2798',from:'呼和浩特东',to:'西安北',depart:'07:08',arrive:'14:03',price:386,link:links[0]},return:{train:'D2810',from:'西安北',to:'呼和浩特东',depart:'10:05',arrive:'16:38',price:383,link:links[1]}},receipts=[{receiptId:'synthetic-only',payload:{ok:true,queryKind:'rail',links,markdown}}],state={requirements:{departCity:'呼和浩特',destination:'西安',travelDateExact:'2026-11-15',tripDays:10,travelTimeIncluded:true},artifacts:{'04':{stale:false,transportStage:'before_scenic_counts',resourceReceipts:receipts}},preScenicTransport:true};
 store.chooseTransport(state,{data:{options:[option]}},receipts);assert.equal(state.transportOptions.length,1);assert.equal(tickets.review(state).options.length,1);const text=selection.prompt(state);assert.match(text,/2026-11-15 07:08/);assert.match(text,/2026-11-24 16:38/);
});
test('带航司前缀与明确城市机场简称的同条航班卡能对齐，不猜机场城市',()=>{
 const quote='中国国航CA8105 呼和浩特·白塔→西安·咸阳 2026-11-15 09:35→11:40 2h5m 经济舱 ¥940',leg={train:'中国国航CA8105',from:'呼和浩特·白塔',to:'西安·咸阳',depart:'09:35',arrive:'11:40',price:940,link:links[0]},receipt={receiptId:'synthetic-air',payload:{ok:true,queryKind:'air',links:[links[0]],markdown:`[${quote}](${links[0]})`}};
 const proof=g.transportEvidence(leg,[receipt],{fromCity:'呼和浩特',toCity:'西安',departureDateExact:'2026-11-15'});assert.ok(proof);assert.equal(proof.serviceCode,'CA8105');assert.equal(proof.arrivalDateExact,'2026-11-15');
 assert.equal(g.transportEvidence({...leg,from:'白塔'},[receipt],{fromCity:'呼和浩特',toCity:'西安'}),null);
});
