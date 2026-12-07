'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {Store}=require('./core.cjs');

// Synthetic receipts deliberately exercise the same source alignment and
// controller normalization as production. No provider/model/network is called.
const RECEIPT='synthetic-budget-integration-only';
const ticket=(name,amount,quote,extra={})=>({name,category:'门票',amount,basis:'per_person',source:{receiptId:RECEIPT,quote},...extra});
function fixture({rows=[],text='',visits={},selectedSpots=[],requirements={}}={}){
  const store=new Store(':memory:','budget-integration-test-key-000000000000000000');
  const days={};
  for(const[day,names]of Object.entries(visits))days[day]={AM:{status:'confirmed',names}};
  const state={requirements:{departCity:'呼和浩特',destination:'包头',groupSize:20,tripDays:2,budgetBasis:'per_person',budgetLimit:500,...requirements},selectedSpots,artifacts:{},recommendedTransport:null,...(Object.keys(days).length?{dailyPlan:{confirmed:true,days}}:{})};
  const result={data:{items:structuredClone(rows),complete:true,withinBudget:true}};
  const receipts=[{receiptId:RECEIPT,query:'合成协议测试，不代表真实报价',payload:{ok:true,sourceType:'provider_response',provider:'synthetic test fixture; no network',markdown:text,summary:'',links:[]}}];
  const links=['https://example.invalid/integration-source-out','https://example.invalid/integration-source-back'];
  receipts.push({receiptId:'synthetic-budget-transport-evidence',payload:{ok:true,links,markdown:`[K1 呼和浩特→包头 单人24.5元](${links[0]})\n[K2 包头→呼和浩特 单人24.5元](${links[1]})`}});
  // The subtotal needs real synthetic source entries, not a "validated" ref.
  // No activity dates are supplied: date applicability must remain unknown.
  store.chooseTransport(state,{data:{options:[{outbound:{train:'K1',from:'呼和浩特',to:'包头',price:24.5,link:links[0]},return:{train:'K2',from:'包头',to:'呼和浩特',price:24.5,link:links[1]}}]}},receipts);
  store.normalizeBudget(state,result,receipts);store.db.close();
  return {state,data:result.data};
}
const item=(data,name)=>data.items.find(x=>x.name===name);

test('模型quantity、confirmedQuantity、includedInPlan必须由总控覆盖；未选酒店餐馆不能加入小计',()=>{
 const hotel='合成酒店A 每人每晚80元/人',dining='合成餐馆A 每人每餐30元/人';
 const {data}=fixture({text:hotel+'\n'+dining,rows:[
  ticket('合成酒店A',80,hotel,{category:'住宿',quantity:999,unit:'per_person_trip',includedInPlan:true,confirmedQuantity:{nightCount:99,personCount:20}}),
  ticket('合成餐馆A',30,dining,{category:'餐饮',quantity:999,unit:'per_person_trip',includedInPlan:true,confirmedQuantity:{mealCount:99}}),
 ]});
 assert.equal(data.summary.knownReferenceTotal,49);assert.equal(data.summary.withinBudget,null);
 for(const name of ['合成酒店A','合成餐馆A']){const row=item(data,name);assert.equal(row.includedInPlan,false);assert.deepEqual(row.confirmedQuantity,{});assert.notEqual(row.quantity,999,'Raw model quantities must not survive as controller quantities.');}
});

test('当前06回执可核对价格，但未选择的同类不同商家仍分别作为参考，不相加或合并',()=>{
 const a='合成酒店A 80元/人/晚',b='合成酒店B 120元/人/晚';
 const {data}=fixture({text:a+'\n'+b,rows:[ticket('合成酒店A',80,a,{category:'住宿'}),ticket('合成酒店B',120,b,{category:'住宿'})]});
 assert.equal(item(data,'合成酒店A').amount,80);assert.equal(item(data,'合成酒店B').amount,120);assert.equal(data.summary.knownReferenceTotal,49);assert.ok(data.summary.alternatives.some(x=>x.name==='合成酒店A'));assert.ok(data.summary.alternatives.some(x=>x.name==='合成酒店B'));
});

test('已确认场馆按实际确认访问日计价，模型夸大的参观次数及人数不进入计算',()=>{
 const quote='合成实践馆 门票20元/人次';
 const {data}=fixture({text:quote,selectedSpots:['合成实践馆'],visits:{1:['合成实践馆'],2:['合成实践馆']},requirements:{allowRepeatSites:true},rows:[ticket('合成实践馆',20,quote,{quantity:999,includedInPlan:true,confirmedQuantity:{visitCount:999,personCount:999}})]});
 const row=item(data,'合成实践馆');assert.equal(row.includedInPlan,true);assert.deepEqual(row.confirmedQuantity,{visitCount:2});assert.equal(data.summary.knownReferenceTotal,89);assert.equal(data.summary.knownGroupReferenceTotal,1780);
});

test('有报价但没有餐数或住宿晚数时，不按人数、天数或模型quantity推算全程金额',()=>{
 const meal='合成团餐 每人每餐35元/人',night='合成住宿 每人每晚90元/人';
 const {data}=fixture({requirements:{tripDays:28},text:meal+'\n'+night,rows:[ticket('合成团餐',35,meal,{category:'餐饮',quantity:84,confirmedQuantity:{mealCount:84},includedInPlan:true}),ticket('合成住宿',90,night,{category:'住宿',quantity:27,confirmedQuantity:{nightCount:27},includedInPlan:true})]});
 assert.equal(data.summary.knownReferenceTotal,49);assert.equal(item(data,'合成团餐').includedInPlan,false);assert.equal(item(data,'合成住宿').includedInPlan,false);assert.ok(data.missing.some(x=>/餐饮.*数量|餐饮.*确认/.test(x)));assert.ok(data.missing.some(x=>/住宿.*数量|住宿.*确认/.test(x)));
});

test('多条模型城际交通、火车或航空候选不能重复计费，只保留总控整套49元',()=>{
 const {data}=fixture({rows:[{category:'交通',amount:49,basis:'per_person',includedInPlan:true},{category:'火车',amount:999,basis:'per_person',quantity:20},{category:'航空',amount:888,basis:'per_person',confirmedQuantity:{personCount:20}}]});
 const traffic=data.items.filter(x=>/^(?:城际交通|往返交通|交通|火车|铁路|机票|航空)(?:费)?$/.test(x.category||''));assert.equal(traffic.length,1);assert.equal(traffic[0].amount,49);assert.equal(data.summary.knownReferenceTotal,49);
});

test('预算回显、假设或示例20元不能当作选中场馆的真实参考报价，即使限定词在名称前',()=>{
 for(const quote of ['合成馆 门票预算20元/人次','假设合成馆门票20元/人次','预算预留：合成馆20元/人次','示例费用：合成馆20元/人次']){
  const {data}=fixture({text:quote,selectedSpots:['合成馆'],visits:{1:['合成馆']},rows:[ticket('合成馆',20,quote)]});assert.equal(data.summary.knownReferenceTotal,49,quote);assert.equal(item(data,'合成馆').amount,null,quote);
 }
});

test('模型截掉供应方原文中的“假设、非报价”前缀，仍不能把剩余子串当实际票价',()=>{
 const quote='合成馆20元/人次',text='以下只是预算假设，并非实际报价：'+quote+'。';
 const {data}=fixture({text,selectedSpots:['合成馆'],visits:{1:['合成馆']},rows:[ticket('合成馆',20,quote)]});assert.equal(item(data,'合成馆').amount,null);assert.equal(data.summary.knownReferenceTotal,49);
});

test('间夜、整车等非人均单位与未知单位不能被模型标成人均全程或默认拆分',()=>{
 const room='合成酒店标准间100元/间夜',vehicle='合成接驳整车600元/车',unknown='合成支持项目8元/人';
 const {data}=fixture({text:[room,vehicle,unknown].join('\n'),rows:[
  ticket('合成酒店',100,room,{category:'住宿',basis:'room_night',quantity:10,unit:'per_person_trip',includedInPlan:true,confirmedQuantity:{roomCount:10,nightCount:2}}),
  ticket('合成接驳',600,vehicle,{category:'市内接驳',basis:'vehicle_trip',quantity:2,unit:'per_person_trip',includedInPlan:true,confirmedQuantity:{vehicleCount:1,tripCount:2}}),
  ticket('合成支持项目',8,unknown,{category:'其他',unit:'per_person_trip',includedInPlan:true,confirmedQuantity:{}}),
 ]});
 assert.equal(data.summary.knownReferenceTotal,49);assert.equal(item(data,'合成酒店').unit,'room_night');assert.equal(item(data,'合成接驳').unit,'vehicle_trip');assert.equal(item(data,'合成支持项目').unit,null);for(const name of ['合成酒店','合成接驳','合成支持项目'])assert.equal(item(data,name).includedInPlan,false);
});

test('同类别的两个不同已选场馆均保留，按各自明确价格和确认访问次数计算',()=>{
 const a='合成馆甲 门票10元/人次',b='合成馆乙 门票20元/人次';
 const {data}=fixture({text:a+'\n'+b,selectedSpots:['合成馆甲','合成馆乙'],visits:{1:['合成馆甲','合成馆乙']},rows:[ticket('合成馆甲',10,a),ticket('合成馆乙',20,b)]});
 assert.equal(data.items.filter(x=>x.category==='门票').length,2);assert.equal(data.summary.knownReferenceTotal,79);assert.equal(data.summary.knownGroupReferenceTotal,1580);
});

test('同一个来源同一场馆同一票价的重复行去重后再汇总，展示一条不能计算两次',()=>{
 const quote='合成馆 门票20元/人次',row=ticket('合成馆',20,quote);
 const {data}=fixture({text:quote,selectedSpots:['合成馆'],visits:{1:['合成馆']},rows:[row,structuredClone(row)]});
 assert.equal(data.items.filter(x=>x.name==='合成馆').length,1);assert.equal(data.summary.knownReferenceTotal,69);assert.equal(data.summary.knownGroupReferenceTotal,1380);
});

test('学生限定票价不能按全体师生人均计入，除非总控从明确人数映射适用子群',()=>{
 const quote='合成馆 仅学生票10元/人次；教师票20元/人次';
 const {data}=fixture({text:quote,requirements:{studentCount:18,teacherCount:2},selectedSpots:['合成馆'],visits:{1:['合成馆']},rows:[ticket('合成馆',10,quote,{confirmedQuantity:{visitCount:1,personCount:18},includedInPlan:true})]});
 const row=item(data,'合成馆');assert.ok(row.amount===null||row.includedInPlan===false||row.confirmedQuantity.personCount===18,'Student-only price must not silently apply to all 20 teachers and students.');
});
test('平台模型英文费用分类映射为中文，重复transport仍只保留总控交通，不冒出额外未报价交通行',()=>{
 const quote='合成酒店 双床房100元/间夜';const {data}=fixture({text:quote,rows:[ticket('K1',24.5,'K1 24.5元/人',{category:'transport'}),ticket('合成酒店',100,quote,{category:'lodging',basis:'room_night'})]});assert.equal(data.items.filter(x=>/交通/.test(x.category)).length,1);assert.equal(data.items.find(x=>x.name==='合成酒店').category,'住宿');assert.equal(data.summary.knownReferenceTotal,49);assert.ok(data.items.every(x=>!/^[a-z_ -]+$/i.test(x.category)));
});
test('缺项里的免费与开售断言不作为已核实事实展示，计算诊断转换成用户可读待办',()=>{
 const {data}=fixture({rows:[]});const s=new Store(':memory:','budget-missing-language-test-secret-0000000000');try{const result={data:{items:[],missing:['合成馆免费，其他馆20元起','返程预售未开售']}};s.normalizeBudget({requirements:{groupSize:20},artifacts:{},selectedSpots:[],recommendedTransport:null},result,[]);assert.ok(result.data.missing.includes('活动费用及适用政策待核实'));assert.ok(result.data.missing.includes('返程适用日期、可售范围和团体余量待核实'));assert.doesNotMatch(result.data.missing.join('；'),/合成馆免费|预售未开售|非负|两位小数/);}finally{s.db.close();}
});
