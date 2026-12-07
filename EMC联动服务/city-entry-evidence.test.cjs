'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {receiptCityConflict}=require('./journey-orchestrator.cjs');
const state={journeyStops:[{id:'a',city:'包头',source:'user_constraint'},{id:'b',city:'鄂尔多斯',source:'user_constraint'}]};
const check=(name,markdown,extra={})=>receiptCityConflict({name,source:{receiptId:'synthetic-source'}},'包头',state,[{receiptId:'synthetic-source',payload:{ok:true,markdown,...extra}}]);
test('另一个命名条目的异城不污染当前条目，同一完整条目的城市不能被短摘录省略',()=>{
 const raw='## 北京独立酒店\n城市：北京市\n北京独立酒店 每间每晚200元\n## 包头独立酒店\n城市：包头市\n包头独立酒店 每间每晚200元';
 assert.equal(check('包头独立酒店',raw),false);assert.equal(check('北京独立酒店',raw),true);assert.equal(check('未在该原文出现的酒店',raw),false);
});
test('表格每行城市和加粗城市字段仍限定于对应商家，不借相邻行或模型摘录',()=>{
 const table='|名称|城市|地址|\n|---|---|---|\n|合成甲酒店|北京市|北京市合成路|\n|合成乙酒店|包头市|包头市合成路|';
 assert.equal(check('合成甲酒店',table),true);assert.equal(check('合成乙酒店',table),false);assert.equal(check('加粗字段馆','## 加粗字段馆\n**城市**：北京市\n开放时间：9点至17点'),true);
});
test('只读选中回执中的完整条目；失败、不同回执或无明确城市不补地理结论',()=>{
 const row={name:'合成酒店',source:{receiptId:'current'}},receipts=[{receiptId:'other',payload:{ok:true,markdown:'## 合成酒店\n城市：北京市'}},{receiptId:'current',payload:{ok:true,markdown:'## 合成酒店\n合成酒店每间每晚200元'}}];assert.equal(receiptCityConflict(row,'包头',state,receipts),false);assert.equal(check('合成酒店','## 合成酒店\n城市：北京市',{ok:false}),false);
});
