'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{quotedPrice}=require('./guardrails.cjs');
const make=(quote,basis='per_table',amount=600)=>({row:{name:'合成餐馆A',category:'餐饮',amount,basis,source:{receiptId:'synthetic-table-receipt',quote}},receipts:[{receiptId:'synthetic-table-receipt',payload:{ok:true,markdown:quote}}]});
const valid=(...args)=>{const {row,receipts}=make(...args);return quotedPrice(row,receipts);};
test('real table-price source permits distinct single-meal and per-table-meal units',()=>{
 assert.equal(valid('合成餐馆A 本餐整桌总价600元/桌'),true);
 assert.equal(valid('合成餐馆A 每桌每餐600元/桌/餐'),true);
 assert.equal(valid('合成餐馆A 每桌每餐600元/桌/餐','per_table_meal'),true);
 assert.equal(valid('合成餐馆A 每桌3餐套餐总价1800元','per_table',1800),true);
});
test('capacity, whole-party totals, different rate amounts and ambiguous scopes cannot masquerade as table rates',()=>{
 for(const quote of ['合成餐馆A 每人每餐600元/人，每桌10人','合成餐馆A 所有桌合计总价600元','合成餐馆A 人均30元/人 每桌600元/桌','合成餐馆A 每桌600元/桌 起价','合成餐馆A 每桌600元/桌仅限学生'])assert.equal(valid(quote),false,quote);
 assert.equal(valid('合成餐馆A 每桌600元/桌','group_total'),false);
 assert.equal(valid('合成餐馆A 本餐整桌总价600元/桌','per_table_meal'),false);
 assert.equal(valid('合成餐馆A 每桌800元/桌','per_table',600),false);
});
test('table rate still requires the exact successful receipt, supplier name and real quote context',()=>{
 const f=make('合成餐馆A 每桌600元/桌');f.receipts[0].payload.ok=false;assert.equal(quotedPrice(f.row,f.receipts),false);
 assert.equal(valid('合成餐馆B 每桌600元/桌'),false);
 assert.equal(valid('合成餐馆A 预算每桌600元/桌'),false);
 assert.equal(valid('合成餐馆A 示例每桌600元/桌'),false);
});
test('table qualifications remain binding after a comma and when a model excerpt cuts them off',()=>{
 for(const suffix of ['，限工作日','，10桌起订','，最低10桌','，仅限会员']){
  const q='合成餐馆A 每桌每餐600元/桌/餐',f=make(q+suffix);assert.equal(quotedPrice(f.row,f.receipts),false,suffix);
  f.row.source.quote=q;assert.equal(quotedPrice(f.row,f.receipts),false,'short excerpt: '+suffix);
 }
});
