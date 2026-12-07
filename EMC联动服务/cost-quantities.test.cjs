'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {applyQuantityTurn,quantityQuestions,confirmedQuantities}=require('./cost-quantities.cjs');
const {summarizeBudget}=require('./budget-math.cjs');
const state=(groupSize=20)=>({requirements:{groupSize,tripDays:2},selectedSpots:['合成馆'],artifacts:{'03':{stale:false}},routeProgress:{complete:true}});
const apply=(s,text)=>applyQuantityTurn(s,text);
test('unrelated group size and trip days never manufacture rooms, nights, meals, tables or vehicles',()=>{
 const s=state(),before=JSON.stringify({requirements:s.requirements,selectedSpots:s.selectedSpots,artifacts:s.artifacts,routeProgress:s.routeProgress});const out=apply(s,'20名师生研学2天，周末从呼和浩特去包头，人均不超过500元');
 assert.equal(out.handled,false);assert.deepEqual(confirmedQuantities(s),{lodging:{},dining:{},transport:{}});assert.equal(JSON.stringify({requirements:s.requirements,selectedSpots:s.selectedSpots,artifacts:s.artifacts,routeProgress:s.routeProgress}),before);assert.equal(quantityQuestions(s).length,0);
});
test('explicit rooms, nights and room type are user-confirmed quantities, never booking confirmation',()=>{
 const s=state();const out=apply(s,'需要10间双床房，住2晚');assert.equal(out.handled,true);assert.equal(confirmedQuantities(s,'lodging').roomCount,10);assert.equal(confirmedQuantities(s,'lodging').nightCount,2);assert.equal(confirmedQuantities(s,'lodging').roomType,'双床房');assert.equal(s.costQuantities.lodging.roomCount.source,'user_text');assert.equal(s.costQuantities.lodging.roomCount.status,'confirmed');assert.equal(out.verification,'user_quantity_intent_only');assert.equal(s.costQuantities.lodging.providerConfirmation,undefined);
});
test('hotel unit price is not a room count, night count or lump-sum quote',()=>{
 const s=state();apply(s,'酒店200元/间夜，每人80元/晚，餐饮30元/人/餐，用车500元/车/趟');assert.deepEqual(confirmedQuantities(s),{lodging:{},dining:{},transport:{}});
});
test('dates retain full raw expressions and do not infer nights from trip days or date difference',()=>{
 const s=state();apply(s,'2026年11月20日入住，2026年11月22日退房');const q=confirmedQuantities(s,'lodging');assert.equal(q.checkIn,'2026年11月20日');assert.equal(q.checkInExact,'2026-11-20');assert.equal(q.checkOutExact,'2026-11-22');assert.equal(q.nightCount,undefined);assert.ok(quantityQuestions(s).some(q=>q.field.endsWith('nightCount')));
 apply(s,'住2晚');assert.equal(confirmedQuantities(s,'lodging').nightCount,2);assert.equal(s.costQuantities.pending['lodging.nightCount'],undefined);
});
test('partial dates never borrow current or departure year; checkout-only reply never borrows a month',()=>{
 const s=state();s.requirements.travelDateExact='2026-11-20';apply(s,'11月20日入住，21日退房');assert.equal(s.costQuantities.lodging.checkIn.value,'11月20日');assert.equal(s.costQuantities.lodging.checkIn.exact,null);assert.equal(s.costQuantities.lodging.checkOut.value,'21日');assert.equal(s.costQuantities.lodging.checkOut.exact,null);assert.equal(s.costQuantities.pending['lodging.checkIn'].type,'date_partial');assert.equal(s.costQuantities.pending['lodging.checkOut'].type,'date_partial');
});
test('invalid and conflicting lodging dates or nights ask rather than replace one fact silently',()=>{
 const s=state();apply(s,'2026年2月30日入住');assert.equal(confirmedQuantities(s,'lodging').checkIn,undefined);assert.equal(s.costQuantities.pending['lodging.checkIn'].type,'invalid');
 apply(s,'2026年11月20日入住，2026年11月22日退房，住3晚');assert.equal(confirmedQuantities(s,'lodging').nightCount,undefined);assert.equal(s.costQuantities.pending['lodging.nightCount'].type,'conflict');apply(s,'晚数改成2晚');assert.equal(confirmedQuantities(s,'lodging').nightCount,2);
 apply(s,'退房改成2026年11月19日');assert.equal(confirmedQuantities(s,'lodging').nightCount,undefined);assert.equal(s.costQuantities.pending['lodging.checkOut'].type,'conflict');
});
test('date conflicts disappear when the user corrects the other date rather than being forced to repeat an unchanged count',()=>{
 const s=state();apply(s,'2026年11月20日入住，2026年11月22日退房，住3晚');assert.equal(confirmedQuantities(s,'lodging').nightCount,undefined);apply(s,'退房改成2026年11月23日');assert.equal(confirmedQuantities(s,'lodging').nightCount,3);assert.equal(s.costQuantities.pending['lodging.nightCount'],undefined);
 apply(s,'入住改成2026年11月24日');assert.equal(s.costQuantities.pending['lodging.checkOut'].type,'conflict');apply(s,'入住改成2026年11月20日');assert.equal(s.costQuantities.pending['lodging.checkOut'],undefined);assert.equal(confirmedQuantities(s,'lodging').nightCount,3);
});
test('user proposals stay out of budget until explicitly confirmed, with exact confirmation provenance',()=>{
 const s=state();apply(s,'先按10间双床房，预计住2晚');assert.equal(confirmedQuantities(s,'lodging').roomCount,undefined);assert.equal(confirmedQuantities(s,'lodging').nightCount,undefined);assert.equal(s.costQuantities.lodging.roomCount.status,'proposal');
 apply(s,'确认住宿数量');assert.equal(confirmedQuantities(s,'lodging').roomCount,10);assert.equal(confirmedQuantities(s,'lodging').nightCount,2);assert.equal(s.costQuantities.lodging.roomCount.confirmationRaw,'确认住宿数量');
});
test('confirming a date proposal retains its exact date metadata and negating an old count withdraws only that count',()=>{
 const s=state();apply(s,'建议2026年11月20日入住，预计住2晚，10间标间');apply(s,'确认住宿数量');assert.equal(confirmedQuantities(s,'lodging').checkInExact,'2026-11-20');apply(s,'不要住2晚');assert.equal(confirmedQuantities(s,'lodging').nightCount,undefined);assert.equal(confirmedQuantities(s,'lodging').roomCount,10);assert.equal(confirmedQuantities(s,'lodging').checkInExact,'2026-11-20');assert.ok(quantityQuestions(s).some(x=>x.field.endsWith('nightCount')));
});
test('ambiguous blanket confirmation does not approve proposals in two separate expense domains',()=>{
 const s=state();apply(s,'建议住2晚，建议安排4餐');apply(s,'确认数量');assert.equal(confirmedQuantities(s,'lodging').nightCount,undefined);assert.equal(confirmedQuantities(s,'dining').mealCount,undefined);apply(s,'确认全部费用数量');assert.equal(confirmedQuantities(s,'lodging').nightCount,2);assert.equal(confirmedQuantities(s,'dining').mealCount,4);
});
test('confirming one named quantity or saying its value is unchanged does not approve other proposed fields',()=>{
 const s=state();apply(s,'先按10间标间，预计住2晚');apply(s,'确认房数');assert.equal(confirmedQuantities(s,'lodging').roomCount,10);assert.equal(confirmedQuantities(s,'lodging').nightCount,undefined);assert.equal(confirmedQuantities(s,'lodging').roomType,undefined);
 s.requirements.groupSize=21;apply(s,'人数改21');apply(s,'房数不变');assert.equal(confirmedQuantities(s,'lodging').roomCount,10);assert.equal(confirmedQuantities(s,'lodging').nightCount,undefined);
});
test('headcount change marks existing quantities for renewed confirmation while preserving date and room-type intentions',()=>{
 const s=state();apply(s,'2026年11月20日入住，10间双床房，住1晚，安排3餐，每餐20人，用1辆车往返2趟');s.requirements.groupSize=21;apply(s,'人数改21，其他条件保留');const q=confirmedQuantities(s);assert.equal(q.lodging.roomCount,undefined);assert.equal(q.lodging.nightCount,undefined);assert.equal(q.lodging.roomType,'双床房');assert.equal(q.lodging.checkInExact,'2026-11-20');assert.equal(q.dining.mealCount,undefined);assert.equal(q.transport.vehicleCount,undefined);assert.equal(s.costQuantities.lodging.roomCount.value,10);assert.equal(s.costQuantities.lodging.roomCount.status,'needs_reconfirmation');
 apply(s,'确认住宿数量不变');assert.equal(confirmedQuantities(s,'lodging').roomCount,10);assert.equal(confirmedQuantities(s,'dining').mealCount,undefined);
});
test('even without a mutation turn the read-only quantity API excludes quantities tied to an old group size',()=>{
 const s=state();apply(s,'10间双床房，住2晚');s.requirements.groupSize=21;assert.equal(confirmedQuantities(s,'lodging').roomCount,undefined);assert.equal(confirmedQuantities(s,'lodging').nightCount,undefined);
});
test('explicit corrections update only the targeted number and cancellation preserves other fields',()=>{
 const s=state();apply(s,'10间双床房，住2晚，安排4餐');apply(s,'房数改为8间');assert.equal(confirmedQuantities(s,'lodging').roomCount,8);assert.equal(confirmedQuantities(s,'lodging').nightCount,2);assert.equal(confirmedQuantities(s,'dining').mealCount,4);
 apply(s,'取消住宿晚数');assert.equal(confirmedQuantities(s,'lodging').nightCount,undefined);assert.equal(confirmedQuantities(s,'lodging').roomCount,8);assert.equal(confirmedQuantities(s,'dining').mealCount,4);
 apply(s,'取消住宿');assert.deepEqual(confirmedQuantities(s,'lodging'),{needed:false});assert.equal(confirmedQuantities(s,'dining').mealCount,4);
});
test('range, fractional, negative and multiple alternatives never become effective integer quantities',()=>{
 for(const text of ['住1到2晚','房数2或3间','用1.5辆车','住-2晚','每餐人数21.5','10间双床房和8间大床房']){const s=state();apply(s,text);const groups=confirmedQuantities(s);assert.ok(quantityQuestions(s).length>0,text);if(/住/.test(text))assert.equal(groups.lodging.nightCount,undefined,text);if(/房数|间/.test(text))assert.equal(groups.lodging.roomCount,undefined,text);if(/辆/.test(text))assert.equal(groups.transport.vehicleCount,undefined,text);if(/人数/.test(text))assert.equal(groups.dining.personCount,undefined,text);}
});
test('mixed room types with equal counts are not collapsed into a single-room-type billable room count',()=>{
 const s=state();apply(s,'10间双床房和10间大床房，住2晚');assert.equal(confirmedQuantities(s,'lodging').roomCount,undefined);assert.equal(confirmedQuantities(s,'lodging').nightCount,2);assert.equal(s.costQuantities.pending['lodging.roomType'].type,'conflict');assert.ok(quantityQuestions(s,{kind:'lodging',unit:'room_night'}).length);
});
test('explicit meals, table scope and each-meal attendance stay separate quantities',()=>{
 const s=state();apply(s,'全程安排4餐，每餐2桌，每餐20人');const q=confirmedQuantities(s,'dining');assert.equal(q.mealCount,4);assert.equal(q.tableCount,2);assert.equal(q.tableScope,'per_meal');assert.equal(q.personCount,20);assert.equal(s.costQuantities.dining.mealCount.value,4);
 const bad=state();apply(bad,'每天3餐');assert.equal(confirmedQuantities(bad,'dining').mealCount,undefined);assert.match(quantityQuestions(bad)[0].question,/全程/);
});
test('table quantity without per-meal versus whole-trip scope asks and never masquerades as meal count',()=>{
 const s=state();apply(s,'订2桌');assert.equal(confirmedQuantities(s,'dining').tableCount,2);assert.equal(confirmedQuantities(s,'dining').mealCount,undefined);assert.equal(s.costQuantities.pending['dining.tableScope'].type,'scope');apply(s,'桌数是每餐使用');assert.equal(confirmedQuantities(s,'dining').tableScope,'per_meal');
});
test('each-car trips and fleet-total trips cannot be multiplied interchangeably',()=>{
 const s=state();apply(s,'用2辆车，每辆车3趟');assert.equal(confirmedQuantities(s,'transport').vehicleCount,2);assert.equal(confirmedQuantities(s,'transport').tripCount,3);assert.equal(confirmedQuantities(s,'transport').tripCountScope,'per_vehicle');
 const fleet=state();apply(fleet,'用2辆车，所有车辆共4趟');assert.equal(confirmedQuantities(fleet,'transport').vehicleCount,2);assert.equal(confirmedQuantities(fleet,'transport').tripCount,undefined);assert.ok(quantityQuestions(fleet).length);apply(fleet,'每辆车2趟');assert.equal(confirmedQuantities(fleet,'transport').tripCount,2);
 const one=state();apply(one,'1辆车往返2趟');assert.equal(confirmedQuantities(one,'transport').tripCount,2);
});
test('numeric short answer is accepted only for the one active quantity field, not a date or attendee question',()=>{
 const s=state();apply(s,'房数未定');s.awaiting={kind:'cost_quantities',questionSpecs:[{field:'costQuantities.lodging.roomCount'}]};apply(s,'10');assert.equal(confirmedQuantities(s,'lodging').roomCount,10);s.awaiting={kind:'requirements',questionSpecs:[{field:'groupSize'}]};apply(s,'21');assert.equal(confirmedQuantities(s,'lodging').roomCount,10);assert.equal(s.requirements.groupSize,20);
});
test('one active yes confirms only that proposal, while bare yes outside quantity context approves nothing',()=>{
 const s=state();apply(s,'建议10间房，预计住2晚');apply(s,'好的');assert.equal(confirmedQuantities(s,'lodging').roomCount,undefined);s.awaiting={kind:'cost_quantities',questionSpecs:[{field:'costQuantities.lodging.roomCount'}]};apply(s,'是');assert.equal(confirmedQuantities(s,'lodging').roomCount,10);assert.equal(confirmedQuantities(s,'lodging').nightCount,undefined);
});
test('same-turn trip conditions are not swallowed and model-style quantity fields never qualify as user facts',()=>{
 const s=state();const before=JSON.stringify(s.requirements);apply(s,'目的地改成包头，预算人均450元，10间标间，住2晚，用1辆车共2趟');assert.equal(JSON.stringify(s.requirements),before);assert.equal(confirmedQuantities(s,'lodging').roomCount,10);assert.equal(confirmedQuantities(s,'transport').tripCount,2);
 s.costQuantities.lodging.roomCount={value:50,status:'confirmed',source:'platform_model',groupSizeAtConfirmation:20};assert.equal(confirmedQuantities(s,'lodging').roomCount,undefined);
});
test('unit-driven questions and budget integration keep unknown quantities missing rather than zero',()=>{
 const s=state();apply(s,'10间双床房');const missing=quantityQuestions(s,{kind:'lodging',unit:'room_night'});assert.ok(missing.some(x=>x.field.endsWith('nightCount')));
 const make=()=>({name:'合成酒店',unit:'room_night',amount:100,includedInPlan:true,confirmedQuantity:confirmedQuantities(s,'lodging')});let out=summarizeBudget({requirements:s.requirements,items:[make()]});assert.equal(out.knownGroupReferenceTotal,null);apply(s,'住2晚');out=summarizeBudget({requirements:s.requirements,items:[make()]});assert.equal(out.knownGroupReferenceTotal,2000);assert.equal(out.knownReferenceTotal,100);assert.equal(out.complete,false);assert.equal(out.withinBudget,null);
});
