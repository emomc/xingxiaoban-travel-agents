'use strict';
// Real SQLite Store and controller entry points, only synthetic supplier/model
// messages. A complete reference budget is not a real supplier or booking.
const {test}=require('node:test'),assert=require('node:assert/strict'),{Store}=require('./core.cjs');
function fixture(t,{insuranceScope=true,paidExtras=false}={}){
 const store=new Store(':memory:','budget-coverage-real-store-synthetic-0000000000'),identity={tenantId:'353067',actorId:'budget-coverage',conversationId:'no-network'},scope=store.scope(identity);t.after(()=>store.db.close());let n=0,p;
 const send=message=>(p=store.begin(identity,message,'coverage-user-'+(++n),p?{entryMode:'continue',tripId:p.tripId}:{})),input=()=>JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input),record=data=>(p=store.record(scope,p.taskId,{role:p.roleId,status:'draft',questions:[],data}));
 send('2026年11月20日从包头出发去包头，20名师生研学1天包含往返，方向注重实践，人均不超过100元。无需住宿，'+(paidExtras?'选合成接驳纳入方案，1辆车往返2趟，保险选择合成保险纳入本次预算，':'接驳不计入本次预算，'+(insuranceScope?'保险不计入本次预算，':''))+'选合成餐馆纳入方案，全程1餐，每餐20人。');
 for(let i=0;i<10&&!p.done;i++)record({});assert.equal(p.taskId,'');assert.equal(store.snapshot(scope).state.awaiting.kind,'daily_routine');
 for(const message of ['使用这份作息','每天上午1、下午0、晚上0','手填合成馆','确认每日景点']){send(message);while(!p.done&&p.roleId==='03')record({candidates:[]});}
 for(let i=0;i<12&&!p.done&&p.roleId!=='06';i++)record(p.roleId==='05'?{days:input().routeRequest.expectedDays.map(d=>({day:d.day,date:d.date,events:[{name:'合成馆参观',kind:'activity',start:'09:00',end:'10:00'}]}))}:{});assert.equal(p.roleId,'06',p.replyText);
 return {store,scope,identity,send,record,input,state:()=>store.snapshot(scope).state,get packet(){return p;},quote({omitMeal=false,floor=false,foreignCity=false,unknownUnit=false,unselected=false,missingQuantity=false,modelClaims=false}={}){
  if(unselected||missingQuantity){const row=store.load(scope);if(unselected)delete row.state.costSelections.dining;if(missingQuantity)delete row.state.costQuantities.dining.mealCount;store.save(scope,row.state,row.revision);}
  const activity='合成馆 门票每人20元/人，2026-11-20适用',meal=unknownUnit?'合成餐馆 餐费30元，2026-11-20适用':floor?'合成餐馆 每人每餐30元起/人/餐，2026-11-20适用':'合成餐馆 每人每餐30元/人/餐，2026-11-20适用',transfer='合成接驳 每车每趟40元/车/趟，2026-11-20适用',insurance='合成保险 每人全程保费5元/人，2026-11-20适用',summary=(foreignCity?'## 合成馆\n城市：包头市\n'+activity+'\n## 合成餐馆\n城市：大同市\n'+meal:activity+'\n'+meal)+(paidExtras?'\n'+transfer+'\n'+insurance:''),rid=store.resourceReceipt(store.resourceContext(p.taskId),'合成费用原文，非真实报价',{ok:true,sourceType:'provider_response',summary,links:[]}),item=(name,category,amount,quote,basis='per_person')=>({name,category,amount,basis,source:{receiptId:rid,quote},includedInPlan:true,confirmedQuantity:{mealCount:999,personCount:999}});
  record({items:[item('合成馆','活动',20,activity),...(omitMeal?[]:[item('合成餐馆','餐饮',30,floor?'合成餐馆 每人每餐30元':meal)]),...(paidExtras?[item('合成接驳','市内接驳',40,transfer,'vehicle_trip'),item('合成保险','保险',5,insurance)]:[])],...(modelClaims?{coverage:{complete:true},budgetScope:{decisions:[]},complete:true,withinBudget:true}:{})});return store.snapshot(scope).state.artifacts['06'].result.data;
 }};
}
test('真实Store从用户确认范围、实际日选和来源报价得到完整参考预算，原100元预算不被scope清空',t=>{
 const f=fixture(t),data=f.quote(),s=f.state();assert.equal(s.requirements.budgetLimit,100);assert.equal(s.requirements.groupSize,20);assert.equal(data.summary.complete,true,data.missing.join('\n'));assert.equal(data.summary.withinBudget,true);assert.equal(data.summary.knownReferenceTotal,50);assert.equal(data.summary.comparison.relation,'reference_total_within_limit');assert.equal(data.coverage.exclusions.length,3);assert.ok(data.coverage.exclusions.every(e=>e.raw));assert.match(data.coverage.scopeNote,/不代表锁价/);
});
for(const mode of ['omitMeal','floor','foreignCity','unknownUnit','unselected','missingQuantity'])test('同一完整Store数据缺一必要条件不能通过：'+mode,t=>{
 const f=fixture(t),data=f.quote({[mode]:true,modelClaims:true});assert.equal(data.summary.complete,false,mode);assert.equal(data.summary.withinBudget,null);assert.equal(data.coverage.complete,false);assert.ok(data.coverage.missing.length);assert.match(data.coverage.scopeNote,/仅有部分参考费用/);assert.notEqual(data.summary.knownReferenceTotal,50);
});
test('真实Store用户未明确保险范围时只给讨论草案和缺项，不要求用户提供自己拿不到的报价',t=>{
 const f=fixture(t,{insuranceScope:false}),data=f.quote();assert.equal(data.summary.complete,false);assert.equal(data.summary.knownReferenceTotal,50);assert.ok(data.coverage.questions.some(q=>q.field==='budgetScope.insurance'));assert.ok(!data.coverage.questions.some(q=>/请提供.{0,20}报价/.test(q.question)));assert.equal(f.packet.roleId,'07');
});
test('真实Store已选场馆、餐馆、两趟接驳和保险均有适用来源时给完整参考预算；必要报价缺一仍partial',t=>{
 const f=fixture(t,{paidExtras:true}),data=f.quote();assert.equal(data.summary.complete,true,data.missing.join('\n'));assert.equal(data.summary.knownReferenceTotal,59);assert.equal(data.summary.withinBudget,true);assert.deepEqual(data.coverage.required.filter(x=>x.status==='covered').map(x=>x.kind).sort(),['activities','dining','insurance','transfer']);assert.equal(data.coverage.exclusions.length,1);assert.equal(data.coverage.exclusions[0].kind,'lodging');assert.deepEqual(data.items.find(x=>x.name==='合成接驳').confirmedQuantity,{vehicleCount:1,tripCount:2});
 const missing=fixture(t,{paidExtras:true}),partial=missing.quote({omitMeal:true,modelClaims:true});assert.equal(partial.summary.complete,false);assert.equal(partial.summary.withinBudget,null);assert.equal(partial.summary.knownReferenceTotal,29);
});
