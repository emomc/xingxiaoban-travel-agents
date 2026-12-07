'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
const identity={tenantId:'353067',actorId:'quantity-controller-only',conversationId:'synthetic-no-network'};
const base='20名师生2026年11月20日从呼和浩特出发去包头，研学2天包含往返，人均不超过500元，注重实践，已选包头博物馆，先出讨论草案。';
function fixture(t){
 const store=new Store(':memory:','quantity-core-test-only-secret-00000000000000000'),scope=store.scope(identity);t.after(()=>store.db.close());let packet,n=0;
 return {store,scope,get packet(){return packet;},state:()=>store.snapshot(scope).state,
  send(message,id){packet=store.begin(identity,message,id||'quantity-turn-'+(++n),packet?{entryMode:'continue',tripId:packet.tripId}:{entryMode:'start'});return packet;},
  record(data={},status='draft',questions=[]){packet=store.record(scope,packet.taskId,{role:packet.roleId,status,questions,data});return packet;},
  input:()=>JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(packet.taskId).input),
  receipt(text){const token=/taskContext：([^。\s]+)/.exec(packet.prompt)?.[1];assert.ok(token);return store.resourceReceipt(token,'合成预算来源验收，非真实报价',{ok:true,sourceType:'provider_response',provider:'synthetic_test_no_network',markdown:text,summary:'',links:[]});},
  toBudget(){for(let i=0;i<12&&!packet.done&&packet.roleId!=='06';i++){if(packet.roleId==='05')this.record({days:this.input().routeRequest.expectedDays.map(x=>({day:x.day,events:[],note:'合成行程留白待安排'}))});else this.record({});}assert.equal(packet.roleId,'06',packet.replyText);},
  finish(){for(let i=0;i<15&&!packet.done;i++){if(packet.roleId==='05')this.record({days:this.input().routeRequest.expectedDays.map(x=>({day:x.day,events:[],note:'合成行程留白待安排'}))});else this.record({});}return packet;},
  mutate(fn){store.tx(()=>{const row=store.load(scope);fn(row.state);store.save(scope,row.state,row.revision);});}
 };
}
const quoted=(name,category,amount,basis,quote,receiptId,extra={})=>({name,category,amount,basis,source:{receiptId,quote},...extra});
const find=(c,name)=>c.state().artifacts['06'].result.data.items.find(x=>x.name===name);
test('real Store saves current raw quantities once, masks lodging dates and meal attendance from main facts, and rejects model replacement',t=>{
 const c=fixture(t);c.send(base+'2026年11月21日入住，2026年11月23日退房，10间双床房，住2晚，全程4餐，每餐人数17。');
 assert.equal(c.state().requirements.travelDateExact,'2026-11-20');assert.equal(c.state().requirements.groupSize,20);assert.equal(c.state().costQuantities.dining.personCount.value,17);const count=c.state().costQuantities.lodging.roomCount;
 c.record({requirementsPatch:{travelDate:'2026年11月21日',groupSize:17,costQuantities:{roomCount:999}},costQuantities:{lodging:{roomCount:999}},costSelections:{lodging:['模型酒店']}});
 const s=c.state();assert.equal(s.requirements.travelDateExact,'2026-11-20');assert.equal(s.requirements.groupSize,20);assert.deepEqual(s.costQuantities.lodging.roomCount,count);assert.equal(s.costSelections,undefined);assert.equal(s.artifacts['01'].result.data.costQuantities,undefined);assert.equal(s.artifacts['01'].result.data.requirementsPatch.costQuantities,undefined);
 assert.equal(c.input().costQuantities.lodging.roomCount.value,10);assert.equal(c.input().costQuantities.confirmed.lodging.nightCount,2);assert.equal(c.input().costQuantities.verification,'user_quantity_intent_only');
});
test('quantity conflicts and proposals ask at most two questions with scoped short answers and no merchant requirement',t=>{
 const c=fixture(t);let p=c.send(base+'建议10间双床房，预计住2晚。');assert.equal(p.done,true);assert.equal(c.state().awaiting.kind,'cost_quantities');assert.ok(c.state().awaiting.questionSpecs.length<=2);assert.equal(c.state().costQuantities.lodging.roomCount.status,'proposal');
 p=c.send('确认住宿数量');assert.equal(p.roleId,'01');assert.equal(c.state().costQuantities.lodging.roomCount.status,'confirmed');assert.equal(c.state().costQuantities.lodging.nightCount.value,2);assert.match(c.input().costQuantities.lodging.roomCount.raw,/10间/);
});
test('missing merchant and supplier quotes do not make a draft visitor invent room or meal quantities',t=>{
 const c=fixture(t);c.send(base);c.toBudget();c.record({items:[],inputRequests:[{field:'nightCount',question:'需要住几晚？'}]},'needs_input',['需要住几晚？']);assert.equal(c.packet.roleId,'07');assert.equal(c.state().awaiting,null);assert.equal(c.state().costQuantities.lodging.nightCount,undefined);c.finish();assert.equal(c.packet.status,'draft');assert.match(c.packet.replyText,/待报价/);
});
test('half-day and incomplete fixed-session questions retain priority over quantity proposals without dropping them',t=>{
 const c=fixture(t);c.send('20名师生2026年11月20日从呼和浩特出发去包头，研学半天包含往返，人均500元，注重实践，建议10间标间。');assert.ok(c.state().awaiting.questionSpecs.some(q=>q.field==='partialPortion'));assert.equal(c.state().costQuantities.lodging.roomCount.status,'proposal');
 const other=fixture(t);other.send(base+'我们要在合成馆参加木工课程，建议10间标间。');assert.equal(other.state().awaiting.kind,'fixed_session');assert.equal(other.state().costQuantities.lodging.roomCount.status,'proposal');
});
test('hotel and meal dates in the same turn cannot damage fixed control-message isolation',t=>{
 const c=fixture(t);c.send(base+'2026年11月21日14:00-15:00在合成馆参加讲座，必须参加。2026年11月20日入住，2026年11月22日退房，住2晚，10间标间，每餐17人。');
 const s=c.state();assert.equal(s.requirements.travelDateExact,'2026-11-20');assert.equal(s.requirements.groupSize,20);assert.equal(s.fixedSessions[0].date,'2026-11-21');assert.equal(s.fixedSessions[0].start,'14:00');assert.equal(s.costQuantities.lodging.checkOut.exact,'2026-11-22');assert.equal(s.costQuantities.dining.personCount.value,17);assert.doesNotMatch(s.run.controlMessage,/11月22日退房|每餐17人|14:00/);
});
test('only explicitly selected unique source-backed merchants receive confirmed quantities in actual budget task',t=>{
 const c=fixture(t);c.send(base+'选合成酒店A纳入方案，选合成餐馆A纳入方案，选合成接驳A纳入方案，10间双床房，住2晚，全程4餐，每餐20人，1辆车往返2趟。');c.toBudget();
 const hotel='合成酒店A 双床房100元/间夜',alternative='合成酒店B 双床房80元/间夜',meal='合成餐馆A 每人每餐30元/人/餐',car='合成接驳A 每车每趟600元/车/趟',receipt=c.receipt([hotel,alternative,meal,car].join('\n'));
 c.record({items:[quoted('合成酒店A','住宿',100,'room_night',hotel,receipt,{quantity:999,confirmedQuantity:{roomCount:999},includedInPlan:true}),quoted('合成酒店B','住宿',80,'room_night',alternative,receipt),quoted('合成餐馆A','餐饮',30,'per_person',meal,receipt),quoted('合成接驳A','市内接驳',600,'vehicle_trip',car,receipt)]});
 assert.deepEqual(find(c,'合成酒店A').confirmedQuantity,{roomCount:10,nightCount:2});assert.equal(find(c,'合成酒店A').includedInPlan,true);assert.equal(find(c,'合成酒店B').includedInPlan,false);assert.deepEqual(find(c,'合成酒店B').confirmedQuantity,{});assert.deepEqual(find(c,'合成餐馆A').confirmedQuantity,{mealCount:4,personCount:20});assert.deepEqual(find(c,'合成接驳A').confirmedQuantity,{vehicleCount:1,tripCount:2});assert.equal(c.state().artifacts['06'].result.data.summary.knownReferenceTotal,280);assert.equal(c.state().artifacts['06'].result.data.summary.complete,false);assert.equal(c.state().artifacts['06'].result.data.summary.withinBudget,null);assert.match(find(c,'合成酒店A').verification,/不代表预订/);
});
test('confirmed counts alone never select all hotel candidates or trust an invented quote',t=>{
 const c=fixture(t);c.send(base+'10间标间，住2晚。');c.toBudget();const a='合成酒店A 标间100元/间夜',b='合成酒店B 标间80元/间夜',receipt=c.receipt(a+'\n'+b);c.record({items:[quoted('合成酒店A','住宿',100,'room_night',a,receipt),quoted('合成酒店B','住宿',80,'room_night',b,receipt)]});assert.equal(find(c,'合成酒店A').includedInPlan,false);assert.equal(find(c,'合成酒店B').includedInPlan,false);assert.equal(c.state().artifacts['06'].result.data.summary.knownReferenceTotal,null);
 const invalid=fixture(t);invalid.send(base+'选合成酒店A纳入方案，10间标间，住2晚。');invalid.toBudget();const r=invalid.receipt('资料中没有这家酒店报价');invalid.record({items:[quoted('合成酒店A','住宿',100,'room_night',a,r)]});assert.equal(find(invalid,'合成酒店A').amount,null);assert.equal(find(invalid,'合成酒店A').includedInPlan,false);
});
test('several selected same-category merchants ask which original name and do not become a combined lodging bill',t=>{
 const c=fixture(t);c.send(base+'选合成酒店A、合成酒店B纳入方案，10间标间，住2晚。');assert.equal(c.packet.done,true);assert.equal(c.state().costSelections.lodging.status,'needs_choice');assert.match(c.packet.replyText,/采用哪一家/);c.send('选合成酒店A纳入方案');assert.equal(c.packet.roleId,'01');assert.deepEqual(c.state().costSelections.lodging.names,['合成酒店A']);assert.equal(c.state().costSelections.pending.lodging,undefined);
});
test('manual compound merchant selection preserves brand names and negated cancellation cannot remove the selected merchant',t=>{
 const c=fixture(t);c.send(base+'我选和颐酒店和全季酒店纳入方案。');assert.equal(c.state().costSelections.lodging.status,'needs_choice');assert.deepEqual(c.state().costSelections.lodging.names,['和颐酒店','全季酒店']);c.send('我选和颐酒店纳入方案');assert.deepEqual(c.state().costSelections.lodging.names,['和颐酒店']);c.send('不要取消和颐酒店');assert.deepEqual(c.state().costSelections.lodging.names,['和颐酒店']);
});
test('source-backed each-car price without a per-trip billing unit does not multiply by explicit trip count',t=>{
 const c=fixture(t);c.send(base+'选合成接驳A纳入方案，1辆车往返2趟。');c.toBudget();const quote='合成接驳A 整车600元/车',receipt=c.receipt(quote);c.record({items:[quoted('合成接驳A','市内接驳',600,'vehicle_trip',quote,receipt)]});assert.equal(find(c,'合成接驳A').includedInPlan,false);assert.equal(find(c,'合成接驳A').unit,null);assert.deepEqual(find(c,'合成接驳A').confirmedQuantity,{});assert.equal(c.state().artifacts['06'].result.data.summary.knownReferenceTotal,null);
});
test('same-name distinct room quotes require a type choice; one quantity never applies to both offers',t=>{
 const c=fixture(t);c.send(base+'选合成酒店A纳入方案，10间客房，住2晚。');c.toBudget();const a='合成酒店A 双床房100元/间夜',b='合成酒店A 大床房120元/间夜',receipt=c.receipt(a+'\n'+b);c.record({items:[quoted('合成酒店A','住宿',100,'room_night',a,receipt),quoted('合成酒店A','住宿',120,'room_night',b,receipt)]});assert.equal(c.packet.done,true);assert.equal(c.state().awaiting.kind,'cost_quantities');assert.match(c.packet.replyText,/多个不同报价/);assert.ok(c.state().artifacts['06'].result.data.items.filter(x=>x.name==='合成酒店A').every(x=>!x.includedInPlan));
 c.send('房型改成双床房');assert.equal(c.packet.roleId,'06');const next=c.receipt(a+'\n'+b);c.record({items:[quoted('合成酒店A','住宿',100,'room_night',a,next),quoted('合成酒店A','住宿',120,'room_night',b,next)]});const rows=c.state().artifacts['06'].result.data.items.filter(x=>x.name==='合成酒店A');assert.equal(rows.filter(x=>x.includedInPlan).length,1);assert.equal(rows.find(x=>x.includedInPlan).amount,100);
});
test('quantity-only edits resume budget without recalling earlier traffic or route, and same request is idempotent',t=>{
 const c=fixture(t);c.send(base+'10间标间，住2晚。');c.toBudget();c.record();c.finish();const before=c.state(),route=before.artifacts['05'].taskId,traffic=before.artifacts['04'].taskId;
 const p=c.send('房数改为8间','quantity-repeat');assert.equal(p.roleId,'06');assert.equal(c.state().artifacts['04'].taskId,traffic);assert.equal(c.state().artifacts['05'].taskId,route);assert.equal(c.state().artifacts['05'].stale,false);assert.equal(c.state().costQuantities.lodging.roomCount.value,8);const count=c.store.db.prepare('SELECT COUNT(*) n FROM tasks').get().n;c.send('房数改为8间','quantity-repeat');assert.equal(c.store.db.prepare('SELECT COUNT(*) n FROM tasks').get().n,count);assert.equal(c.state().costQuantities.lodging.roomCount.value,8);
});
test('party-size edit marks old counts for reconfirmation and preserves previous traffic and route artifacts',t=>{
 const c=fixture(t);c.send(base+'10间标间，住2晚。');c.toBudget();c.record();c.finish();const previous=c.state(),route=previous.artifacts['05'].taskId,traffic=previous.artifacts['04'].taskId;
 c.send('人数改21，其他条件照旧。');const s=c.state();assert.equal(s.requirements.groupSize,21);assert.equal(s.costQuantities.lodging.roomCount.status,'needs_reconfirmation');assert.equal(s.costQuantities.lodging.nightCount.status,'needs_reconfirmation');assert.equal(s.artifacts['04'].taskId,traffic);assert.equal(s.artifacts['04'].stale,false);assert.equal(s.artifacts['05'].taskId,route);assert.equal(s.artifacts['05'].stale,false);assert.equal(s.artifacts['06'].stale,true);assert.equal(s.partySizeNeedsRecheck,true);assert.equal(s.awaiting.kind,'cost_quantities');assert.ok(s.awaiting.questionSpecs.length<=2);c.send('确认住宿数量不变');assert.equal(c.packet.roleId,'06');assert.equal(c.input().costQuantities.confirmed.lodging.roomCount,10);
});
test('task projection excludes arbitrary quantity metadata and new trip clears all prior cost selections and counts',t=>{
 const c=fixture(t);c.send(base+'选合成酒店A纳入方案，10间标间，住2晚。');c.mutate(s=>{s.costQuantities.secret='synthetic-hidden-marker';s.costQuantities.lodging.roomCount.providerRawHtml='<script>bad</script>';s.costQuantities.lodging.unknownSecret={source:'user_text',value:'synthetic-hidden-marker',status:'confirmed'};});c.record();assert.ok(!JSON.stringify(c.input().costQuantities).includes('synthetic-hidden-marker'));assert.ok(!JSON.stringify(c.input().costQuantities).includes('providerRawHtml'));c.send('重新开始一次师生研学');assert.deepEqual(c.state().requirements,{});assert.equal(c.state().costQuantities,undefined);assert.equal(c.state().costSelections,undefined);
});
