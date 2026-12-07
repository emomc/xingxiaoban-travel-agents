'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {summarizeBudget}=require('./budget-math.cjs');
const {applyQuantityTurn,reconcileTableSelection,tablePricing,tableQuantityFor,quantityQuestions,confirmedQuantities}=require('./cost-quantities.cjs');
function state(name='合成餐厅A'){return {requirements:{groupSize:20,tripDays:2},costSelections:name?{dining:{names:[name],status:'confirmed',source:'user_text',raw:'选'+name+'纳入方案'}}:{}};}
const change=(s,text)=>applyQuantityTurn(s,text);
const bill=(s,quote,name='合成餐厅A')=>tableQuantityFor(s,{name,...tablePricing(quote)});
const sum=(s,price,selection,extra={})=>summarizeBudget({requirements:s.requirements,items:[{name:'合成按桌项目',amount:price,unit:selection.unit,includedInPlan:selection.ready,confirmedQuantity:selection.confirmedQuantity,...extra}]});
test('per-table-per-meal uses confirmed tables times meals once and never multiplies attendance',()=>{
 const s=state();change(s,'每餐2桌，全程3餐，每餐20人');const selected=bill(s,'合成餐厅A 每桌每餐600元/桌/餐');assert.equal(selected.ready,true);assert.deepEqual(selected.confirmedQuantity,{tableMealCount:6});assert.deepEqual(selected.calculation,{kind:'confirmed_per_meal_product',tableCount:2,mealCount:3,tableMealCount:6});
 const result=sum(s,600,selected);assert.equal(result.knownGroupReferenceTotal,3600);assert.equal(result.knownReferenceTotal,180);assert.deepEqual(result.items[0].quantityUsed,{tableMealCount:6});assert.equal(result.complete,false);assert.equal(result.withinBudget,null);assert.deepEqual(quantityQuestions(s,{kind:'dining',unit:'per_table_meal'}),[]);
});
test('explicit six billed table-meals already represents the total and is not multiplied by three meals again',()=>{
 const s=state();change(s,'全程合计6桌次，全程3餐');const selected=bill(s,'合成餐厅A 每桌每餐100元/桌/餐');assert.equal(selected.ready,true);assert.deepEqual(selected.confirmedQuantity,{tableMealCount:6});assert.equal(sum(s,100,selected).knownGroupReferenceTotal,600);assert.equal(confirmedQuantities(s,'dining').tableCount,undefined);
});
test('supplier explicit per-table-meal written as 桌餐 uses the same canonical billed quantity',()=>{
 const s=state();change(s,'全程合计6桌餐');assert.equal(tablePricing('合成餐厅A 100元/桌餐').unit,'per_table_meal');const selected=bill(s,'合成餐厅A 100元/桌餐');assert.equal(selected.ready,true);assert.deepEqual(selected.confirmedQuantity,{tableMealCount:6});assert.equal(sum(s,100,selected).knownGroupReferenceTotal,600);
});
test('per-meal split and explicit table-meal total must agree; neither wins when they conflict',()=>{
 const s=state();change(s,'每餐2桌，全程3餐，全程合计5桌次');let selected=bill(s,'合成餐厅A 每桌每餐100元/桌/餐');assert.equal(selected.ready,false);assert.match(selected.reason,/冲突/);assert.ok(selected.questions.some(q=>q.field.endsWith('tableMealCount')));assert.equal(sum(s,100,selected).knownGroupReferenceTotal,null);
 change(s,'桌餐总数改为6');selected=bill(s,'合成餐厅A 每桌每餐100元/桌/餐');assert.equal(selected.ready,true);assert.equal(selected.confirmedQuantity.tableMealCount,6);
});
test('one-event whole-table price counts tables once even if the trip includes other meals',()=>{
 const s=state();change(s,'本餐2桌，全程3餐');const selected=bill(s,'合成餐厅A 本餐整桌总价600元/桌');assert.equal(selected.unit,'per_table');assert.equal(selected.ready,true);assert.deepEqual(selected.confirmedQuantity,{tableCount:2});assert.equal(sum(s,600,selected).knownGroupReferenceTotal,1200);assert.equal(sum(s,600,selected).withinBudget,null);
});
test('plain each-table price cannot be repeated over multiple meals without supplier rate evidence',()=>{
 const s=state();change(s,'每餐2桌，全程3餐');const selected=bill(s,'合成餐厅A 每桌600元');assert.equal(selected.unit,'per_table');assert.equal(selected.ready,false);assert.match(selected.reason,/供应方|多餐/);assert.deepEqual(selected.questions,[],'User must not invent supplier billing scope');assert.equal(sum(s,600,selected).knownGroupReferenceTotal,null);
});
test('complete table package total is charged once per package table and its supplier meal coverage must match',()=>{
 const s=state();change(s,'2桌套餐，全程3餐');let selected=bill(s,'合成餐厅A 每桌套餐总价1500元，包含3餐');assert.deepEqual(tablePricing('合成餐厅A 每桌套餐总价1500元，包含3餐'),{unit:'per_table',scope:'package',quotedMealCount:3});assert.equal(selected.ready,true);assert.deepEqual(selected.confirmedQuantity,{tableCount:2});assert.equal(sum(s,1500,selected).knownGroupReferenceTotal,3000);
 selected=bill(s,'合成餐厅A 每桌套餐总价1500元，包含2餐');assert.equal(selected.ready,false);assert.match(selected.reason,/覆盖餐数/);
 selected=bill(s,'合成餐厅A 全程套餐每桌1500元');assert.equal(selected.ready,false);assert.match(selected.reason,/供应方.*未明确/);
});
test('all-tables grand total and person-based meal price are not table unit prices',()=>{
 assert.deepEqual(tablePricing('合成餐厅A 本场所有桌合计1200元'),{unit:'group_total',scope:'all_tables_total',quotedMealCount:null});
 for(const quote of ['合成餐厅A 每人每餐30元/人，每桌10人','合成餐厅A 人均30元，每桌可坐10名学生','合成餐厅A 包间免费，每桌10人'])assert.equal(tablePricing(quote).unit,null,quote);
 const s=state();change(s,'本餐2桌');assert.equal(bill(s,'合成餐厅A 所有桌合计1200元').ready,false);const result=summarizeBudget({requirements:s.requirements,items:[{name:'所有桌明确总价',amount:1200,unit:'group_total',includedInPlan:true,confirmedQuantity:{tableCount:2,mealCount:3}}]});assert.equal(result.knownGroupReferenceTotal,1200);
});
test('counts without a uniquely selected restaurant stay reference-only; later selection requires explicit scope confirmation',()=>{
 const s=state(null);change(s,'每餐2桌，全程3餐');assert.equal(bill(s,'合成餐厅A 每桌每餐100元/桌/餐').ready,false);
 s.costSelections.dining={names:['合成餐厅A'],source:'user_text',status:'confirmed',raw:'选合成餐厅A纳入方案'};reconcileTableSelection(s,'选合成餐厅A纳入方案');assert.equal(s.costQuantities.dining.tableCount.status,'needs_reconfirmation');assert.equal(bill(s,'合成餐厅A 每桌每餐100元/桌/餐').ready,false);
 change(s,'确认餐饮数量');assert.equal(bill(s,'合成餐厅A 每桌每餐100元/桌/餐').ready,true);
});
test('same-turn post-selection binding is idempotent and keeps the user original count evidence',()=>{
 const s=state(null),message='选合成餐厅A纳入方案，每餐2桌，全程3餐';change(s,message);s.costSelections.dining={names:['合成餐厅A'],source:'user_text',status:'confirmed',raw:'选合成餐厅A纳入方案'};assert.equal(reconcileTableSelection(s,message).changed,true);const before=JSON.stringify(s.costQuantities);assert.equal(reconcileTableSelection(s,message).changed,false);assert.equal(JSON.stringify(s.costQuantities),before);assert.equal(bill(s,'合成餐厅A 每桌每餐100元/桌/餐').ready,true);assert.equal(s.costQuantities.dining.tableCount.raw,'2桌');assert.equal(s.costQuantities.dining.tableCount.selectionName,'合成餐厅A');
});
test('restaurant change reconfirms dining tables only while local hotel edits preserve already bound dining counts',()=>{
 const s=state();change(s,'每餐2桌，全程3餐，10间标间，住2晚');const a=JSON.stringify(s.costQuantities.dining);s.costSelections.lodging={names:['合成酒店B'],source:'user_text',status:'confirmed'};change(s,'酒店改为合成酒店B');assert.equal(JSON.stringify(s.costQuantities.dining),a);assert.equal(bill(s,'合成餐厅A 每桌每餐100元/桌/餐').ready,true);
 s.costSelections.dining={names:['合成餐厅B'],source:'user_text',status:'confirmed'};reconcileTableSelection(s,'选合成餐厅B纳入方案');assert.equal(s.costQuantities.dining.tableCount.status,'needs_reconfirmation');assert.equal(confirmedQuantities(s,'lodging').roomCount,10);assert.equal(confirmedQuantities(s,'lodging').nightCount,2);assert.equal(bill(s,'合成餐厅B 每桌每餐100元/桌/餐','合成餐厅B').ready,false);change(s,'确认餐饮数量不变');assert.equal(bill(s,'合成餐厅B 每桌每餐100元/桌/餐','合成餐厅B').ready,true);
});
test('party-size change and proposals do not remain billable until the current restaurant quantities are confirmed',()=>{
 const s=state();change(s,'建议每餐2桌，预计全程3餐');assert.equal(bill(s,'合成餐厅A 每桌每餐100元/桌/餐').ready,false);change(s,'确认餐饮数量');assert.equal(bill(s,'合成餐厅A 每桌每餐100元/桌/餐').ready,true);s.requirements.groupSize=21;change(s,'人数改21');assert.equal(bill(s,'合成餐厅A 每桌每餐100元/桌/餐').ready,false);change(s,'确认餐饮数量不变');assert.equal(bill(s,'合成餐厅A 每桌每餐100元/桌/餐').ready,true);
});
test('scope short answer only binds the active table-scope question and cannot approve an unrelated group-size answer',()=>{
 const s=state();change(s,'2桌，全程3餐');s.awaiting={questionSpecs:[{field:'costQuantities.dining.tableScope'}]};change(s,'每餐');assert.equal(confirmedQuantities(s,'dining').tableScope,'per_meal');assert.equal(bill(s,'合成餐厅A 每桌每餐100元/桌/餐').ready,true);
 const other=state();change(other,'2桌');other.awaiting={questionSpecs:[{field:'groupSize'}]};change(other,'每餐');assert.equal(confirmedQuantities(other,'dining').tableScope,undefined);
});
test('unknown table scope, ranges, fractions, negative counts and model metadata cannot become effective table meals',()=>{
 for(const message of ['订2桌','每餐2到3桌，全程3餐','每餐1.5桌，全程3餐','每餐-2桌，全程3餐','全程合计-6桌次']){const s=state();change(s,message);assert.equal(bill(s,'合成餐厅A 每桌每餐100元/桌/餐').ready,false,message);}
 const s=state();change(s,'每餐2桌，全程3餐');s.costQuantities.dining.tableCount.source='platform_model';assert.equal(bill(s,'合成餐厅A 每桌每餐100元/桌/餐').ready,false);
});
test('budget calculator consumes only the canonical table unit and never reads untrusted raw quantity or extra multipliers',()=>{
 const s=state();const result=summarizeBudget({requirements:s.requirements,items:[{name:'计费桌餐',amount:100,unit:'per_table_meal',includedInPlan:true,quantity:999,confirmedQuantity:{tableMealCount:6,tableCount:2,mealCount:3}},{name:'整桌套餐',amount:200,unit:'per_table',includedInPlan:true,quantity:999,confirmedQuantity:{tableCount:2,tableMealCount:6,mealCount:3}}]});assert.equal(result.knownGroupReferenceTotal,1000);assert.deepEqual(result.items.map(x=>x.quantityUsed),[{tableMealCount:6},{tableCount:2}]);
 const unknown=summarizeBudget({requirements:s.requirements,items:[{name:'未确认桌餐',amount:100,unit:'per_table_meal',includedInPlan:true,quantity:6,confirmedQuantity:{tableCount:2,mealCount:3}}]});assert.equal(unknown.knownGroupReferenceTotal,null);assert.match(unknown.missing.join(''),/桌餐总数/);
});
test('whole-table amounts cannot receive a per-person multiplier and a total floor price stays outside this math contract',()=>{
 const result=summarizeBudget({requirements:{groupSize:20},items:[{name:'误混人均',amount:100,unit:'per_table',includedInPlan:true,confirmedQuantity:{tableCount:2,personCount:20}}]});assert.equal(result.knownGroupReferenceTotal,null);assert.match(result.missing.join(''),/不接受适用人数/);
});
