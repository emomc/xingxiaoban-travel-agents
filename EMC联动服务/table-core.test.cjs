'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');const {Store}=require('./core.cjs');
const identity={tenantId:'353067',actorId:'table-synthetic-only',conversationId:'table-billing-no-network'};
const base='20名师生2026年11月20日从呼和浩特出发去包头，研学2天包含往返，人均预算不超过500元，注重实践，已选包头博物馆，先出讨论草案。';
function chat(t,text){
 const store=new Store(':memory:','table-core-synthetic-secret-000000000000000000'),scope=store.scope(identity);t.after(()=>store.db.close());let packet,n=0;
 const f={store,scope,get packet(){return packet;},state:()=>store.snapshot(scope).state,
 send(message){packet=store.begin(identity,message,'table-turn-'+(++n),packet?{entryMode:'continue',tripId:packet.tripId}:{entryMode:'start'});return packet;},
 record(data={}){packet=store.record(scope,packet.taskId,{role:packet.roleId,status:'draft',data});return packet;},
 budget(){for(let i=0;i<16&&!packet.done&&packet.roleId!=='06';i++){if(packet.roleId==='05'){const input=JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(packet.taskId).input);this.record({days:input.routeRequest.expectedDays.map(x=>({day:x.day,events:[],note:'合成资料留白，不代表现实行程'}))});}else this.record();}assert.equal(packet.roleId,'06',packet.replyText);},
 quote(quote,amount,basis='per_table',name='合成餐厅A',extras={}){const token=/taskContext：([^。\s]+)/.exec(packet.prompt)?.[1],receipt=store.resourceReceipt(token,'仅测试实际Store来源契约',{ok:true,sourceType:'provider_response',provider:'synthetic_test_no_network',markdown:quote,summary:'',links:[]});return this.record({items:[{name,category:'餐饮',amount,basis,source:{receiptId:receipt,quote},quantity:999,confirmedQuantity:{tableCount:999,mealCount:999,personCount:999},...extras}]});},
 row(){return this.state().artifacts['06'].result.data.items.find(x=>x.name?.startsWith('合成餐厅'));}};
 f.send(base+text);return f;
}
test('Store canonical table meals are six for two tables by three meals; raw model multiplicands are ignored',t=>{
 const f=chat(t,'选合成餐厅A纳入方案，每餐2桌，全程3餐，每餐20人。');f.budget();f.quote('合成餐厅A 每桌每餐100元/桌/餐',100);assert.equal(f.row().unit,'per_table_meal');assert.equal(f.row().includedInPlan,true);assert.deepEqual(f.row().confirmedQuantity,{tableMealCount:6});assert.equal(f.state().artifacts['06'].result.data.summary.knownGroupReferenceTotal,600);assert.equal(f.state().artifacts['06'].result.data.summary.knownReferenceTotal,30);assert.equal(f.state().artifacts['06'].result.data.summary.complete,false);
});
test('Store explicit billed table-meal total is not multiplied again by trip meal count',t=>{
 const f=chat(t,'选合成餐厅A纳入方案，全程合计6桌次，全程3餐。');f.budget();f.quote('合成餐厅A 每桌每餐100元/桌/餐',100);assert.deepEqual(f.row().confirmedQuantity,{tableMealCount:6});assert.equal(f.state().artifacts['06'].result.data.summary.knownGroupReferenceTotal,600);
});
test('plain per-table supplier price stays reference-only when a multi-meal scope is unproven',t=>{
 const f=chat(t,'选合成餐厅A纳入方案，每餐2桌，全程3餐。');f.budget();f.quote('合成餐厅A 每桌600元',600);assert.equal(f.row().includedInPlan,false);assert.equal(f.row().referenceOnly,true);assert.deepEqual(f.row().confirmedQuantity,{});assert.equal(f.state().artifacts['06'].result.data.summary.knownGroupReferenceTotal,null);assert.match(f.row().verification,/供应方|多餐/);
});
test('all-tables supplier grand total remains one group amount instead of tables times meals',t=>{
 const f=chat(t,'选合成餐厅A纳入方案，本餐2桌，全程3餐。');f.budget();f.quote('合成餐厅A 本场所有桌合计1200元',1200,'group_total');assert.equal(f.row().unit,'group_total');assert.deepEqual(f.row().confirmedQuantity,{});assert.equal(f.state().artifacts['06'].result.data.summary.knownGroupReferenceTotal,1200);
});
test('single-event or fully specified table package bills each table once and never repeats the package price per meal',t=>{
 const single=chat(t,'选合成餐厅A纳入方案，本餐2桌，全程3餐。');single.budget();single.quote('合成餐厅A 本餐整桌总价600元/桌',600);assert.equal(single.row().unit,'per_table');assert.deepEqual(single.row().confirmedQuantity,{tableCount:2});assert.equal(single.state().artifacts['06'].result.data.summary.knownGroupReferenceTotal,1200);
 const pack=chat(t,'选合成餐厅A纳入方案，2桌套餐，全程3餐。');pack.budget();pack.quote('合成餐厅A 每桌套餐总价1500元，包含3餐',1500);assert.deepEqual(pack.row().confirmedQuantity,{tableCount:2});assert.equal(pack.state().artifacts['06'].result.data.summary.knownGroupReferenceTotal,3000);
});
test('unselected table-price candidate cannot acquire user table count or a fabricated source',t=>{
 const f=chat(t,'每餐2桌，全程3餐。');f.budget();f.quote('合成餐厅A 每桌每餐100元/桌/餐',100);assert.equal(f.row().includedInPlan,false);assert.deepEqual(f.row().confirmedQuantity,{});assert.equal(f.state().artifacts['06'].result.data.summary.knownGroupReferenceTotal,null);
});
test('qualified weekday or minimum-order table rates cannot enter the actual Store subtotal',t=>{
 for(const suffix of ['，限工作日','，10桌起订']){
  const f=chat(t,'选合成餐厅A纳入方案，每餐2桌，全程3餐。');f.budget();f.quote('合成餐厅A 每桌每餐600元/桌/餐'+suffix,600);
  assert.equal(f.row().includedInPlan,false);assert.equal(f.row().referenceOnly,true);assert.equal(f.state().artifacts['06'].result.data.summary.knownGroupReferenceTotal,null);
 }
});
