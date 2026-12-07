'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {summarizeBudget}=require('./budget-math.cjs');
const chosen=(name,amount,unit,confirmedQuantity={})=>({name,amount,unit,includedInPlan:true,confirmedQuantity});
test('整数分汇总0.1与0.2不出现浮点误差，价格仍只是供应方参考',()=>{
 const out=summarizeBudget({requirements:{groupSize:20},items:[chosen('去程',0.1,'per_person_trip'),chosen('返程','0.20','per_person_trip')]});assert.equal(out.knownReferenceTotal,0.3);assert.equal(out.knownReferenceTotalCents,30);assert.equal(out.knownGroupReferenceTotalCents,600);assert.equal(out.verification,'reference_only');assert.equal(out.complete,false);assert.equal(out.withinBudget,null);
});
test('两套备选交通不能相加，只有core明确纳入的49元进入方案小计',()=>{
 const out=summarizeBudget({requirements:{groupSize:20},items:[chosen('选中往返',49,'per_person_trip'),{name:'另一个交通方案',amount:94,unit:'per_person_trip',includedInPlan:false,quantity:20,confirmed:true},{name:'未选酒店',amount:200,unit:'room_night',quantity:10,nightCount:1,isVerified:true}]});assert.equal(out.knownReferenceTotal,49);assert.equal(out.knownGroupReferenceTotal,980);assert.equal(out.alternatives.length,2);
});
test('不信任模型quantity或来源已确认标志，不能按人数天数推房间晚数和餐数',()=>{
 const out=summarizeBudget({requirements:{groupSize:20,tripDays:2,budgetLimit:500,budgetBasis:'per_person'},coverageComplete:true,items:[{...chosen('住宿',100,'room_night'),quantity:10,nightCount:1,confirmed:true,complete:true},{...chosen('餐饮',30,'per_person_meal'),quantity:4,confirmed:true}]});assert.equal(out.complete,false);assert.equal(out.knownReferenceTotal,null);assert.equal(out.withinBudget,null);assert.ok(out.missing.some(x=>x.includes('房间数')));assert.ok(out.missing.some(x=>x.includes('晚数')));assert.ok(out.missing.some(x=>x.includes('用餐次数')));
});
test('明确房间晚数、车辆趟数和餐次数后正确统一团体与人均金额',()=>{
 const out=summarizeBudget({requirements:{groupSize:20},items:[chosen('交通',49,'per_person_trip'),chosen('酒店',100,'room_night',{roomCount:10,nightCount:1}),chosen('用车',600,'vehicle_trip',{vehicleCount:1,tripCount:2}),chosen('用餐',30,'per_person_meal',{mealCount:4})]});assert.equal(out.knownGroupReferenceTotal,5580);assert.equal(out.knownReferenceTotal,279);assert.equal(out.nativeUnitSubtotals.perPerson.amount,169);assert.equal(out.nativeUnitSubtotals.group.amount,2200);
});
test('单次门票和每人每晚必须有明确次数/晚数，不默认为一次或一天',()=>{
 const out=summarizeBudget({items:[chosen('门票',20,'per_person_visit'),chosen('住宿',80,'per_person_night')]});assert.equal(out.knownReferenceTotal,null);assert.ok(out.missing.some(x=>x.includes('参观次数')));assert.ok(out.missing.some(x=>x.includes('晚数')));
 const known=summarizeBudget({items:[chosen('门票',20,'per_person_visit',{visitCount:2}),chosen('住宿',80,'per_person_night',{nightCount:2})]});assert.equal(known.knownReferenceTotal,200);
});
test('团体金额缺人数时保留团体总额，人均保持null；混合单位不丢掉团体行凑人均',()=>{
 let out=summarizeBudget({requirements:{budgetBasis:'group_total',budgetLimit:1000},coverageComplete:true,items:[chosen('整团活动',600,'group_total')]});assert.equal(out.knownGroupReferenceTotal,600);assert.equal(out.knownReferenceTotal,null);assert.equal(out.complete,true);assert.equal(out.withinBudget,true);
 out=summarizeBudget({requirements:{budgetBasis:'per_person',budgetLimit:500},coverageComplete:true,items:[chosen('交通',49,'per_person_trip'),chosen('整团活动',600,'group_total')]});assert.equal(out.knownReferenceTotal,null);assert.equal(out.knownGroupReferenceTotal,null);assert.equal(out.nativeUnitSubtotals.perPerson.amount,49);assert.equal(out.nativeUnitSubtotals.group.amount,600);assert.equal(out.complete,false);assert.equal(out.withinBudget,null);
});
test('学生与教师票按明确适用人数分别计价，不把学生价当全团人均',()=>{
 const out=summarizeBudget({requirements:{groupSize:20},items:[chosen('学生票',10,'per_person_visit',{visitCount:1,personCount:18}),chosen('教师票',20,'per_person_visit',{visitCount:1,personCount:2})]});assert.equal(out.knownGroupReferenceTotal,220);assert.equal(out.knownReferenceTotal,11);assert.equal(out.items[0].quantityUsed.personCount,18);
 const bad=summarizeBudget({requirements:{groupSize:20},coverageComplete:true,items:[chosen('超出人数',10,'per_person_visit',{visitCount:1,personCount:21})]});assert.equal(bad.complete,false);assert.equal(bad.knownReferenceTotal,null);
});
test('团体分摊向上取整到分并保留原始分数，预算比较不低估',()=>{
 const out=summarizeBudget({requirements:{groupSize:3,budgetBasis:'per_person',budgetLimit:0.33},coverageComplete:true,items:[chosen('整团1元',1,'group_total')]});assert.equal(out.knownReferenceTotal,0.34);assert.equal(out.perPersonReference.roundedUpToCent,true);assert.deepEqual(out.perPersonReference.division,{groupCentsExact:'100',personCount:3});assert.equal(out.withinBudget,false);
});
test('部分已知小计低于预算也不能说符合，来源自报complete不能覆盖core参数',()=>{
 const out=summarizeBudget({requirements:{groupSize:20,budgetBasis:'per_person',budgetLimit:500},items:[{...chosen('交通',49,'per_person_trip'),complete:true,withinBudget:true,isVerified:true}]});assert.equal(out.complete,false);assert.equal(out.withinBudget,null);assert.equal(out.comparison.relation,'incomplete_reference_subtotal');
});
test('core完整覆盖且单位数量齐时才做参考比较，人均与团体两种预算都支持',()=>{
 const items=[chosen('全程参考费用',499.99,'per_person_trip')];let out=summarizeBudget({requirements:{groupSize:20,budgetBasis:'per_person',budgetLimit:500},items,coverageComplete:true});assert.equal(out.complete,true);assert.equal(out.withinBudget,true);assert.equal(out.comparisonKind,'reference_only');
 out=summarizeBudget({requirements:{groupSize:20,budgetBasis:'group_total',budgetLimit:9999},items,coverageComplete:true});assert.equal(out.knownGroupReferenceTotal,9999.8);assert.equal(out.withinBudget,false);
});
test('未知单位、超两位小数、负价或未知数量保留缺项，不以零补齐',()=>{
 for(const item of [chosen('单位不明',20,'per_person'),chosen('小数超精度',0.001,'group_total'),chosen('负价',-1,'group_total'),chosen('缺车数量',100,'vehicle_trip',{tripCount:2})]){
  const out=summarizeBudget({requirements:{budgetBasis:'group_total',budgetLimit:0},coverageComplete:true,items:[item]});assert.equal(out.complete,false);assert.equal(out.withinBudget,null);assert.equal(out.knownGroupReferenceTotal,null);assert.ok(out.missing.length);
 }
 const free=summarizeBudget({requirements:{budgetBasis:'group_total',budgetLimit:0},coverageComplete:true,items:[chosen('来源核实免费项目',0,'group_total')]});assert.equal(free.knownGroupReferenceTotal,0);assert.equal(free.withinBudget,true);
});
test('大金额用BigInt计算且不溢出伪造小计，不纳入空方案的替代报价',()=>{
 const out=summarizeBudget({coverageComplete:true,items:[chosen('巨大明确团体价','900719925474099.00','group_total')]});assert.equal(out.knownGroupReferenceTotal,null);assert.equal(out.groupReference.centsExact,'90071992547409900');
 const empty=summarizeBudget({requirements:{budgetBasis:'per_person',budgetLimit:500},coverageComplete:true,items:[{name:'参考方案',amount:10,unit:'per_person_trip',includedInPlan:false}]});assert.equal(empty.complete,false);assert.equal(empty.withinBudget,null);assert.equal(empty.knownReferenceTotal,null);
});
