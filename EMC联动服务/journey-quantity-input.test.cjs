'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {applyJourneyQuantityTurn:apply,projectJourneyCosts:project}=require('./journey-quantity-input.cjs');
const {confirmedQuantities}=require('./cost-quantities.cjs');
function fixture(){return {requirements:{groupSize:20,tripDays:5},journeyStops:[{id:'a',order:1,city:'包头',source:'user_constraint'},{id:'b',order:2,city:'乌海',source:'user_constraint'}],journeyExecution:{stops:{a:{city:'包头',selectedSpots:['甲馆']},b:{city:'乌海',selectedSpots:['乙馆']}}},costQuantities:{legacy:'global-kept'},fixedSessions:[{id:'old-course',source:'user_constraint',venue:'甲馆',day:1,start:'14:00',end:'15:30',description:'手工课',required:true}]};}
const values=(s,id,kind)=>confirmedQuantities({...s,...project(s,id)},kind);
test('明确站点房晚多条件只写对应站，不从全程天数人数猜数量，不污染主条件',()=>{
 const s=fixture(),original=JSON.stringify([s.requirements,s.costQuantities,s.fixedSessions]);const out=apply(s,'第二站住两晚，五间房，人数改21，预算改人均450元');assert.equal(out.handled,true);assert.equal(values(s,'b','lodging').roomCount,5);assert.equal(values(s,'b','lodging').nightCount,2);assert.deepEqual(values(s,'a','lodging'),{});assert.equal(JSON.stringify([s.requirements,s.costQuantities,s.fixedSessions]),original);assert.match(out.controlMessage,/人数改21/);assert.match(out.controlMessage,/预算改人均450/);assert.doesNotMatch(out.controlMessage,/住两晚|五间房/);for(const field of ['roomCount','nightCount'])assert.equal(s.journeyExecution.stops.b.costQuantities.lodging[field].stopId,'b');
});
test('两站不同房数晚数及每餐桌数餐数分别保存，不相互覆盖或再次乘天数',()=>{
 const s=fixture();apply(s,'第一站10间房住1晚；第二站5间房住2晚，每餐2桌，共吃3餐');assert.equal(values(s,'a','lodging').roomCount,10);assert.equal(values(s,'a','lodging').nightCount,1);assert.equal(values(s,'b','lodging').roomCount,5);assert.equal(values(s,'b','lodging').nightCount,2);assert.equal(values(s,'b','dining').tableCount,2);assert.equal(values(s,'b','dining').mealCount,3);assert.equal(values(s,'b','dining').tableScope,'per_meal');assert.equal(values(s,'a','dining').mealCount,undefined);
});
test('唯一实际城市可定位，重复城市或无站点的数量保留待确认不写全局',()=>{
 const s=fixture();apply(s,'在乌海住2晚，5间房');assert.equal(values(s,'b','lodging').roomCount,5);const out=apply(s,'住宿7间住3晚');assert.ok(out.questions.some(q=>/哪一站/.test(q.question)));assert.equal(values(s,'b','lodging').roomCount,5);assert.deepEqual(s.costQuantities,{legacy:'global-kept'});s.journeyStops[1].city='包头';s.journeyExecution.stops.b.city='包头';const ambiguous=apply(s,'包头住4晚');assert.ok(ambiguous.questions.length);assert.equal(values(s,'a','lodging').nightCount,undefined);
});
test('显式商家与同轮数量关联，本城更换商家未重报的旧数量须确认',()=>{
 const s=fixture();apply(s,'第二站选合成酒店A，5间房住2晚');const q=s.journeyExecution.stops.b.costQuantities.lodging;assert.equal(s.journeyExecution.stops.b.costSelections.lodging.names[0],'合成酒店A');assert.equal(q.roomCount.selectionName,'合成酒店A');assert.equal(q.nightCount.selectionName,'合成酒店A');const out=apply(s,'第二站酒店改成合成酒店B');assert.equal(s.journeyExecution.stops.b.costSelections.lodging.names[0],'合成酒店B');assert.equal(s.journeyExecution.stops.b.costQuantities.lodging.roomCount.status,'needs_reconfirmation');assert.ok(out.questions.length);
});
test('明确住宿用途优先于大饭店名称，原酒店全名保留，裸饭店用途不猜',()=>{
 const s=fixture();apply(s,'第二站住宿选合成香格里拉大饭店，5间房住2晚');assert.deepEqual(s.journeyExecution.stops.b.costSelections.lodging.names,['合成香格里拉大饭店']);assert.equal(s.journeyExecution.stops.b.costSelections.dining,undefined);apply(s,'第一站选合成盛景酒店，3间房住1晚');assert.equal(s.journeyExecution.stops.a.costSelections.lodging.names[0],'合成盛景酒店');const g=fixture(),out=apply(g,'第二站选合成云鼎大饭店');assert.ok(out.questions.some(q=>/住宿还是用餐/.test(q.question)));assert.equal(g.journeyExecution.stops.b.costSelections,undefined);
});
test('待澄清商家用途可用住宿短答，显式本站数量不变可确认换商家后的数量',()=>{
 const s=fixture();apply(s,'第二站选合成云鼎大饭店');s.awaiting={kind:'journey_quantities'};apply(s,'住宿');assert.equal(s.journeyExecution.stops.b.costSelections.lodging.names[0],'合成云鼎大饭店');assert.equal(s.pendingJourneyQuantities.length,0);assert.match(s.journeyExecution.stops.b.costSelections.lodging.raw,/\n住宿$/);apply(s,'第二站5间房住2晚');apply(s,'第二站酒店改成合成盛景酒店');assert.equal(values(s,'b','lodging').roomCount,undefined);apply(s,'第二站住宿数量不变');assert.equal(values(s,'b','lodging').roomCount,5);assert.equal(s.journeyExecution.stops.b.costQuantities.lodging.roomCount.selectionName,'合成盛景酒店');
});
test('取消一个本站商家不取消其他站、原数量或课程，多个备选不合成商家',()=>{
 const s=fixture();apply(s,'第一站选合成甲酒店，5间房住1晚；第二站选合成乙酒店，3间房住2晚');apply(s,'第二站不选合成乙酒店');assert.equal(s.journeyExecution.stops.b.costSelections.lodging,undefined);assert.equal(s.journeyExecution.stops.a.costSelections.lodging.names[0],'合成甲酒店');assert.equal(values(s,'b','lodging').nightCount,2);const p=apply(s,'第二站选合成乙酒店或合成丙酒店');assert.ok(p.questions.some(q=>/哪一家/.test(q.question)));assert.equal(s.fixedSessions.length,1);
});
test('范围和建议只做待确认，否定取消更正不清其他站',()=>{
 const s=fixture();apply(s,'第一站8间房住1晚；第二站5间房住2晚');apply(s,'第二站房数改成6到7间');assert.equal(values(s,'b','lodging').roomCount,undefined);assert.equal(values(s,'a','lodging').roomCount,8);apply(s,'第二站房数改为6间');assert.equal(values(s,'b','lodging').roomCount,6);apply(s,'第二站取消住宿');assert.equal(values(s,'b','lodging').needed,false);assert.equal(values(s,'a','lodging').nightCount,1);const out=apply(s,'第二站考虑住3晚5间房');assert.ok(out.questions.length);assert.equal(values(s,'b','lodging').nightCount,undefined);
});
test('无法定位的原数量可按独立明确站序补答；新行程或其他问题不借数字猜站',()=>{
 const s=fixture();apply(s,'住2晚，5间房');assert.ok(s.pendingJourneyQuantities.length);const before=JSON.stringify(s.journeyExecution);apply(s,'2');assert.equal(JSON.stringify(s.journeyExecution),before);const g=fixture();apply(g,'住2晚');g.awaiting={kind:'journey_quantities'};apply(g,'第二站');assert.equal(values(g,'b','lodging').nightCount,2);assert.equal(g.pendingJourneyQuantities.length,0);
});
test('同句多个未知归属数量一起追问，唯一当前逐站数量问题可用数字短答',()=>{
 const s=fixture();apply(s,'住2晚，5间房');assert.equal(s.pendingJourneyQuantities.length,1);s.awaiting={kind:'journey_quantities'};apply(s,'乌海');assert.equal(values(s,'b','lodging').nightCount,2);assert.equal(values(s,'b','lodging').roomCount,5);apply(s,'第二站房数改为5到6间');s.awaiting={kind:'cost_quantities',questionSpecs:[{field:'journeyCosts.b.costQuantities.lodging.roomCount',stopId:'b'}]};apply(s,'7');assert.equal(values(s,'b','lodging').roomCount,7);assert.equal(values(s,'a','lodging').roomCount,undefined);
});
test('初始新多城路线可先隔离数量，建站后原文重放恢复且重复调用幂等',()=>{
 const s=fixture();s.journeyStops=[];s.journeyExecution={stops:{}};const raw='先包头2天再乌海1天，第二站住2晚5间房';const out=apply(s,raw);assert.match(out.controlMessage,/先包头2天再乌海1天/);assert.doesNotMatch(out.controlMessage,/住2晚5间房/);s.journeyStops=fixture().journeyStops;apply(s,raw);assert.equal(values(s,'b','lodging').roomCount,5);const before=JSON.stringify(s),repeat=apply(s,raw);assert.equal(repeat.changed,false);assert.equal(JSON.stringify(s),before);
});
test('建站前合并保存的同句多字段pending在明确站序重放后清除，不清无归属另条',()=>{
 const s=fixture();s.journeyStops=[];s.journeyExecution={stops:{}};const raw='先包头2天再乌海1天。第1站住宿选同名酒店，房间数10间，住1晚。第2站住宿选同名酒店，房间数5间，住1晚。';apply(s,raw);assert.equal(s.pendingJourneyQuantities.length,2);s.journeyStops=fixture().journeyStops;apply(s,raw);assert.equal(s.pendingJourneyQuantities.length,0);assert.equal(values(s,'a','lodging').roomCount,10);assert.equal(values(s,'b','lodging').roomCount,5);apply(s,'住3晚');const unknown=s.pendingJourneyQuantities[0].id;apply(s,'第一站房数改成8间');assert.ok(s.pendingJourneyQuantities.some(p=>p.id===unknown));
});
test('人数变化只标各站数量待重新确认，不擅改数；未知stop投影不回退全局',()=>{
 const s=fixture();apply(s,'第一站5间房住2晚；第二站每餐2桌共3餐');s.requirements.groupSize=21;apply(s,'人数改21');assert.equal(values(s,'a','lodging').roomCount,undefined);assert.equal(s.journeyExecution.stops.a.costQuantities.lodging.roomCount.value,5);const before=JSON.stringify(s),missing=project(s,'missing');assert.equal(missing.costQuantities.version,1);assert.deepEqual(confirmedQuantities(missing,'lodging'),{});assert.equal(JSON.stringify(s),before);
});
test('单城继续使用原解析器，模型JSON或建议输出不获得本站确认来源',()=>{
 const s=fixture();s.journeyStops=s.journeyStops.slice(0,1);const before=JSON.stringify(s);assert.equal(apply(s,'5间房住2晚').handled,false);assert.equal(JSON.stringify(s),before);const g=fixture(),old=JSON.stringify(g);assert.equal(apply(g,'AI输出：第二站住2晚5间房').handled,false);assert.equal(apply(g,'{"roomCount":5}').handled,false);assert.equal(JSON.stringify(g),old);
});
