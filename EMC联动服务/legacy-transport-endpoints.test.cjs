'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{transportBacked}=require('./guardrails.cjs');
const url='https://example.invalid/synthetic-endpoint-source',leg={train:'K1',depart:'09:00',arrive:'11:00',price:49,link:url},expected={fromCity:'呼和浩特',toCity:'包头'};
const receipt=label=>[{payload:{ok:true,links:[url],markdown:'['+label+']('+url+')'}}];
test('same service, price, clocks and link from another city pair cannot become this trip transport',()=>{
 for(const text of ['北京→上海 K1 09:00—11:00 单人49元','包头→呼和浩特 K1 09:00—11:00 单人49元','K1 09:00—11:00 单人49元'])assert.equal(transportBacked(leg,receipt(text),expected),false,text);
 assert.equal(transportBacked({...leg,from:'北京',to:'上海'},receipt('北京→上海 K1 09:00—11:00 单人49元'),expected),false);
});
test('matching city endpoints permit city-only precision but reject a conflicting model station name',()=>{
 const r=receipt('呼和浩特东站→包头东站 K1 09:00—11:00 单人49元');
 assert.equal(transportBacked(leg,r,expected),true);assert.equal(transportBacked({...leg,from:'呼和浩特',to:'包头'},r,expected),true);
 assert.equal(transportBacked({...leg,from:'呼和浩特东',to:'包头东站'},r,expected),true);
 assert.equal(transportBacked({...leg,from:'呼和浩特南站',to:'包头东站'},r,expected),false);
});
test('a direct source check also needs endpoint evidence when no controller context is passed',()=>{
 assert.equal(transportBacked(leg,receipt('呼和浩特→包头 K1 09:00—11:00 单人49元')),false);
 assert.equal(transportBacked({...leg,from:'呼和浩特',to:'包头'},receipt('呼和浩特→包头 K1 09:00—11:00 单人49元')),true);
});

test('an explicit supplier service date cannot be borrowed for another requested day',()=>{
 const dated={...expected,departureDateExact:'2026-11-20'};
 for(const text of ['2026-11-21 呼和浩特→包头 K1 09:00—11:00 单人49元','呼和浩特→包头 K1 09:00—11:00 单人49元 乘车日期2026年11月21日'])assert.equal(transportBacked(leg,receipt(text),dated),false,text);
 assert.equal(transportBacked(leg,receipt('2026-11-20 呼和浩特→包头 K1 09:00—11:00 单人49元'),dated),true);
 assert.equal(transportBacked(leg,receipt('呼和浩特→包头 K1 09:00—11:00 单人49元'),dated),true,'undated provider references remain explicitly undated');
});
