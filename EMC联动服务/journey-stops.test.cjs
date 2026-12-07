'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {interpretJourneyTurn,applyJourneyTurn}=require('./journey-stops.cjs');
const state=(requirements={})=>({requirements:{departCity:'呼和浩特',tripDays:5,travelTimeIncluded:true,...requirements},journeyStops:[],pendingJourneyStops:[],artifacts:{}});
const apply=(s,message)=>applyJourneyTurn(s,message).nextState;
const codes=out=>out.pending.map(p=>p.code);

test('逐站逐日的交互说明不是额外站点，泛指每站不覆盖已声明真实城市',()=>{
 const prefix='第1站包头2天，2026年11月20日至2026年11月21日；第2站乌海1天，2026年11月22日。';
 for(const instruction of ['请按步骤让我确认每一站的团队作息、分时段景点数量，再逐日选择场馆。','先逐站确认作息，再每天选景点。','请先确认各站的团队作息，然后按日选择场馆。']){
  const out=interpretJourneyTurn(state({tripDays:3}),prefix+instruction);
  assert.deepEqual(out.stops.map(s=>[s.city,s.stayDays]),[['包头',2],['乌海',1]],instruction);
  assert.ok(!codes(out).includes('invalid_stop_order'),instruction);
  assert.ok(out.consumedSpans.every(p=>!instruction.includes(p.raw)),instruction);
 }
});

test('已明确全程含交通不因日期有无而重复问预留天数，实际交通仍未知',()=>{
 const out=interpretJourneyTurn(state({tripDays:3}),'第1站包头2天，2026年11月20日至2026年11月21日；第2站乌海1天，2026年11月22日');
 assert.ok(!codes(out).includes('transport_allocation_unknown'));assert.ok(out.stops.every(s=>s.travelTimeIncluded===null));assert.equal(out.summary.actualTransportDatesKnown,false);assert.equal(out.summary.actualTransportTimesKnown,false);
 const undated=interpretJourneyTurn(state({tripDays:3}),'第1站包头2天；第2站乌海1天');assert.ok(codes(undated).includes('transport_timing_unverified'));assert.deepEqual(undated.questions,[]);assert.equal(undated.pending[0].blocking,false);assert.match(undated.pending[0].note,/实际班次/);
 const relative=interpretJourneyTurn(state({tripDays:3}),'第1站包头2天，这周六；第2站乌海1天，下周一');assert.ok(codes(relative).includes('transport_timing_unverified'));assert.ok(codes(relative).includes('stop_date_incomplete'));assert.ok(relative.questions.every(q=>!/预留|是否包含/.test(q)));
});
test('各站逗号后的纯日期范围绑定最近明确站点，不吞首行主出发或其他条件',()=>{
 const message='2026年11月20日从呼和浩特出发，全程4天包含往返。第一站包头2天，2026年11月20日至2026年11月21日；第二站乌海2天，2026年11月22日至2026年11月23日，人数改21。';const out=interpretJourneyTurn(state({tripDays:4}),message);assert.deepEqual(out.stops.map(s=>[s.city,s.startDateExact,s.endDateExact]),[['包头','2026-11-20','2026-11-21'],['乌海','2026-11-22','2026-11-23']]);assert.ok(out.consumedSpans.some(p=>p.raw==='第一站包头2天，2026年11月20日至2026年11月21日'));assert.ok(out.consumedSpans.every(p=>!p.raw.includes('从呼和浩特出发')&&!p.raw.includes('人数改21')&&!p.raw.includes('全程4天')));
});
test('纯日期只跨紧邻逗号，出发动作课程或句号不当作站点日期上下文',()=>{
 for(const tail of ['2026年11月22日从包头去乌海','2026年11月22日14:00参加课程','人数20人','人均预算500元']){const out=interpretJourneyTurn(state(),'第一站包头2天，'+tail+'；第二站乌海1天');assert.equal(out.stops[0].startDateExact,null,tail);assert.ok(!out.consumedSpans.some(p=>p.raw.includes(tail)),tail);}const out=interpretJourneyTurn(state(),'第一站包头2天。2026年11月22日；第二站乌海1天');assert.equal(out.stops[0].startDateExact,null);
});
test('逗号活动日期不完整仍留原话不借年月，年月日完整范围才结构化',()=>{
 const out=interpretJourneyTurn(state(),'第一站包头2天，11月20日至21日；第二站乌海1天，2026年11月23日');assert.equal(out.stops[0].startDateExact,null);assert.match(out.stops[0].dateText,/11月20日/);assert.equal(out.stops[1].startDateExact,'2026-11-23');assert.ok(out.pending.some(p=>p.code==='stop_date_incomplete'));
});
test('一天半的半天须明确站内哪一天，追问短答保留原值和城市',()=>{
 let s=apply(state({tripDays:2.5}),'先包头1.5天下午再乌海1天');assert.equal(s.journeyStops[0].stayPartialDayIndex,null);s.awaiting={kind:'journey',questionSpecs:[{stopId:s.journeyStops[0].id}]};s=apply(s,'第2天下午');assert.equal(s.journeyStops[0].stayDays,1.5);assert.equal(s.journeyStops[0].stayPartialDayIndex,2);assert.equal(s.journeyStops[0].stayPortion,'PM');assert.equal(s.journeyStops[0].city,'包头');assert.ok(!s.pendingJourneyStops.some(p=>p.code==='stay_portion_unknown'&&p.stopId===s.journeyStops[0].id));const direct=interpretJourneyTurn(state({tripDays:2.5}),'先包头1.5天第2天下午再乌海1天');assert.equal(direct.stops[0].stayPartialDayIndex,2);assert.ok(!direct.pending.some(p=>p.code==='stop_date_incomplete'));assert.equal(direct.stops[0].dateText,null);
});
test('明确先后和非原路终点分别存储，不把返回城市当第三站，不推交通或价格',()=>{
 const s=state(),before=JSON.stringify(s),out=interpretJourneyTurn(s,'先包头2天再鄂尔多斯1天，最后回北京');assert.equal(out.handled,true);assert.deepEqual(out.stops.map(x=>[x.order,x.city,x.stayDays]),[[1,'包头',2],[2,'鄂尔多斯',1]]);assert.equal(out.returnDestination,'北京');assert.equal(out.returnIntent.source,'user_constraint');assert.equal(out.returnIntent.providerConfirmation,'unknown');assert.equal(out.summary.knownStayDays,3);assert.equal(out.summary.unallocatedDays,2);assert.equal(out.summary.actualTransportDatesKnown,false);assert.equal(out.summary.actualTransportTimesKnown,false);assert.equal(out.summary.actualPricesKnown,false);for(const stop of out.stops){assert.equal(stop.source,'user_constraint');assert.equal(stop.cityVerification,'unknown');assert.equal(stop.transportVerification,'unknown');assert.equal(stop.startDateExact,null);}assert.equal(JSON.stringify(s),before);
 const applied=applyJourneyTurn(s,'先包头2天再鄂尔多斯1天，最后回北京');assert.equal(applied.nextState.requirements.departCity,'呼和浩特');assert.equal(applied.nextState.requirements.returnDestination,'北京');assert.equal(applied.nextState.requirements.destination,undefined);assert.equal(applied.nextState.requirements.tripDays,5);assert.equal(applied.nextState.journeyStops.length,2);assert.notEqual(applied.nextState,s);
});
test('原需求示例准确记录呼和浩特返程终点，城市无固定白名单并保留显式原名',()=>{
 let out=interpretJourneyTurn(state(),'先包头2天再鄂尔多斯1天，最后回呼和浩特');assert.equal(out.returnDestination,'呼和浩特');assert.deepEqual(out.stops.map(x=>x.city),['包头','鄂尔多斯']);out=interpretJourneyTurn(state(),'先根河半天上午，再阿尔山市半天下午，最后回霍林郭勒');assert.deepEqual(out.stops.map(x=>x.city),['根河','阿尔山市']);assert.equal(out.returnDestination,'霍林郭勒');assert.deepEqual(out.stops.map(x=>x.stayDays),[0.5,0.5]);assert.deepEqual(out.stops.map(x=>x.stayPortion),['AM','PM']);
});
test('全程总时长不足追问且保留各站原数值，不自动压缩或改总天数',()=>{
 const s=state({tripDays:2}),out=applyJourneyTurn(s,'先包头2天再鄂尔多斯1天');assert.ok(codes(out).includes('total_duration_conflict'));assert.deepEqual(out.stops.map(x=>x.stayDays),[2,1]);assert.equal(out.nextState.requirements.tripDays,2);assert.match(out.questions.join(''),/超过全程2天/);assert.ok(out.questions.length<=2);
 const declared=interpretJourneyTurn(state({tripDays:9}),'全程2天，先包头2天再鄂尔多斯1天');assert.equal(declared.summary.totalTripDays,2);assert.ok(codes(declared).includes('total_duration_conflict'));
});
test('北京或西安是同一站候选或待选需求，不建立两座已定城市的路线',()=>{
 for(const message of ['北京或西安','目的地考虑北京或西安','目的地还没定']){const out=interpretJourneyTurn(state(),message);assert.equal(out.handled,true,message);assert.deepEqual(out.stops,[]);assert.ok(codes(out).includes('city_selection'));}
 const out=interpretJourneyTurn(state(),'先北京或西安2天，再包头1天');assert.equal(out.stops.length,2);assert.equal(out.stops[0].city,null);assert.equal(out.stops[1].city,'包头');assert.ok(codes(out).includes('city_choice'));assert.ok(out.questions.some(x=>/不会把.*两边当作两站/.test(x)));
});
test('明确站序单站更正保留其ID以及其他站和非原路返回城市',()=>{
 const s=apply(state(),'先包头2天再鄂尔多斯1天，最后回北京'),first=JSON.stringify(s.journeyStops[0]),id=s.journeyStops[1].id,out=applyJourneyTurn(s,'只把第二站改为乌海半天下午，其他不变');assert.equal(out.stops.length,2);assert.deepEqual(out.stops[0],JSON.parse(first));assert.equal(out.stops[1].id,id);assert.equal(out.stops[1].city,'乌海');assert.equal(out.stops[1].stayDays,0.5);assert.equal(out.stops[1].stayPortion,'PM');assert.equal(out.returnDestination,'北京');assert.match(out.stops[1].rawHistory[0],/鄂尔多斯/);assert.match(out.stops[1].rawHistory.at(-1),/乌海/);
});
test('只改某站时长不把时长当城市，半天改整天会清除旧半天时段',()=>{
 let s=apply(state(),'先包头半天上午再鄂尔多斯1天');let out=applyJourneyTurn(s,'第一站改为2天');assert.equal(out.stops[0].city,'包头');assert.equal(out.stops[0].stayDays,2);assert.equal(out.stops[0].stayPortion,null);assert.equal(out.stops[1].city,'鄂尔多斯');s=out.nextState;out=applyJourneyTurn(s,'把鄂尔多斯这一站改成1.5天');assert.equal(out.stops[1].city,'鄂尔多斯');assert.equal(out.stops[1].stayDays,1.5);assert.ok(codes(out).includes('stay_portion_unknown'));assert.equal(out.stops[1].startDateExact,null);
});
test('场馆餐馆和火车经停不会截成城市并偷偷加入路线',()=>{
 for(const message of ['火车先经停包头再经停鄂尔多斯','先坐火车经停北京，再去西安研学1天','列车途经包头和鄂尔多斯']){const out=interpretJourneyTurn(state(),message);assert.deepEqual(out.stops,[],message);assert.equal(out.changed,false,message);}
 const out=interpretJourneyTurn(state(),'先包头博物馆半天再鄂尔多斯饭店1天');assert.ok(out.stops.every(s=>s.city===null));assert.ok(codes(out).includes('invalid_city_boundary'));assert.ok(!out.stops.some(s=>s.city==='包头'||s.city==='鄂尔多斯'));
});
test('非法地点边界和非法时长仅待确认，不用模糊词创建真实城市或取整',()=>{
 for(const message of ['先<北京>2天再西安1天','先预算500元2天再西安1天','先不知道2天再西安1天']){const out=interpretJourneyTurn(state(),message);assert.equal(out.stops[0].city,null,message);assert.ok(out.questions.length>0);}
 const out=interpretJourneyTurn(state(),'先根河0.25天再阿尔山市1天');assert.equal(out.stops[0].stayDays,null);assert.ok(codes(out).includes('stay_days_ambiguous'));
});
test('明确整年月日范围原样存入活动意向，不从日期范围推停留天数或交通日期',()=>{
 const out=interpretJourneyTurn(state(),'第1站包头2026年11月20日至2026年11月21日，第2站鄂尔多斯2026年11月22日，最后回北京');assert.equal(out.stops[0].startDateExact,'2026-11-20');assert.equal(out.stops[0].endDateExact,'2026-11-21');assert.equal(out.stops[0].stayDays,null);assert.equal(out.stops[1].startDateExact,'2026-11-22');assert.equal(out.stops[1].endDateExact,null);assert.equal(out.stops[1].stayDays,null);assert.equal(out.summary.actualTransportDatesKnown,false);
});
test('不完整日期不借当前年或前一站日期，改日期后清除旧精确年月日',()=>{
 let s=apply(state(),'第1站包头2026年11月20日，第2站鄂尔多斯2026年11月21日');const out=applyJourneyTurn(s,'第二站改到11月22日');assert.equal(out.stops[1].city,'鄂尔多斯');assert.equal(out.stops[1].dateText,'11月22日');assert.equal(out.stops[1].startDateExact,null);assert.equal(out.stops[1].endDateExact,null);assert.equal(out.stops[0].startDateExact,'2026-11-20');assert.ok(codes(out).includes('stop_date_incomplete'));
});
test('确认日期先后矛盾追问不自动交换站序，非法日历日期也不补正',()=>{
 let out=interpretJourneyTurn(state(),'第1站包头2026年11月22日，第2站鄂尔多斯2026年11月21日');assert.ok(codes(out).includes('stop_chronology_conflict'));assert.deepEqual(out.stops.map(x=>x.city),['包头','鄂尔多斯']);out=interpretJourneyTurn(state(),'第1站包头2026年2月30日，第2站鄂尔多斯2026年3月1日');assert.equal(out.stops[0].startDateExact,null);assert.ok(codes(out).includes('invalid_stop_date'));
});
test('重复城市按明确先后保留多次意向，按城市名更正歧义时不任改其中一站',()=>{
 const s=apply(state(),'先包头1天再鄂尔多斯1天再回包头半天下午，最后回北京');assert.equal(s.journeyStops.length,3);assert.deepEqual(s.journeyStops.map(x=>x.city),['包头','鄂尔多斯','包头']);assert.equal(s.journeyStops[2].revisitExplicit,true);assert.notEqual(s.journeyStops[0].id,s.journeyStops[2].id);const before=JSON.stringify(s.journeyStops),out=interpretJourneyTurn(s,'把包头这一站改成2天');assert.ok(codes(out).includes('ambiguous_stop_target'));assert.deepEqual(out.stops,JSON.parse(before));const exact=interpretJourneyTurn(s,'第三站改成1天');assert.equal(exact.stops[0].stayDays,1);assert.equal(exact.stops[2].stayDays,1);assert.equal(exact.stops[2].stayPortion,null);
});
test('各站半天原值保留，往返计入口径未知或互斥时不擅自补交通',()=>{
 let out=interpretJourneyTurn(state({tripDays:1,travelTimeIncluded:true}),'先包头半天上午再鄂尔多斯半天下午');assert.deepEqual(out.stops.map(x=>x.stayDays),[0.5,0.5]);assert.ok(codes(out).includes('transport_timing_unverified'));assert.deepEqual(out.questions,[]);
 out=interpretJourneyTurn(state({tripDays:1,travelTimeIncluded:false}),'先包头半天上午再鄂尔多斯半天下午');assert.ok(!codes(out).includes('transport_allocation_unknown'));assert.ok(!codes(out).includes('total_duration_conflict'));
 out=interpretJourneyTurn(state({tripDays:3,travelTimeIncluded:false}),'先包头2天含交通再鄂尔多斯1天');assert.ok(codes(out).includes('duration_basis_mismatch'));assert.equal(out.stops[0].travelTimeIncluded,true);assert.equal(out.summary.comparableStayBasis,false);
 out=interpretJourneyTurn(state({travelTimeIncluded:undefined}),'先包头2天再鄂尔多斯1天');assert.ok(codes(out).includes('journey_basis_unknown'));assert.equal(out.summary.travelTimeIncluded,null);
 out=interpretJourneyTurn(state({tripDays:3,travelTimeIncluded:true}),'先包头2天不含交通再鄂尔多斯1天');assert.ok(codes(out).includes('duration_basis_mismatch'));assert.ok(out.questions.length);assert.deepEqual(out.stops.map(s=>s.stayDays),[2,1]);assert.equal(out.stops[0].travelTimeIncluded,false);
 out=interpretJourneyTurn(state({tripDays:1,travelTimeIncluded:true}),'先包头半天再鄂尔多斯半天');assert.ok(codes(out).includes('stay_portion_unknown'));assert.ok(out.questions.some(q=>/上午还是下午/.test(q)));
});
test('净研学天数未完全分配保留空白并追问，不自动把余额变成交通天数',()=>{
 const out=interpretJourneyTurn(state({tripDays:4,travelTimeIncluded:false}),'先包头2天再鄂尔多斯1天');assert.ok(codes(out).includes('unallocated_stay_days'));assert.equal(out.summary.unallocatedDays,1);assert.equal(out.stops.length,2);assert.ok(out.stops.every(x=>x.transportVerification==='unknown'));
});
test('单独改返程终点不触碰已有城市和时间，返程目的地未定不会默认出发地',()=>{
 const s=apply(state(),'先包头2天再鄂尔多斯1天，最后回北京'),before=JSON.stringify(s.journeyStops);let out=applyJourneyTurn(s,'返程目的地改为大连');assert.equal(out.returnDestination,'大连');assert.deepEqual(out.stops,JSON.parse(before));assert.equal(out.nextState.requirements.departCity,'呼和浩特');out=applyJourneyTurn(out.nextState,'返程目的地未定');assert.equal(out.returnDestination,null);assert.equal(out.nextState.requirements.returnDestination,undefined);assert.ok(codes(out).includes('return_city_unknown'));
});
test('目的地未定站保留位置和停留意向以待选，不生成默认城市',()=>{
 const out=interpretJourneyTurn(state(),'第一站目的地未定2天，第二站鄂尔多斯1天');assert.equal(out.stops[0].city,null);assert.equal(out.stops[0].stayDays,2);assert.equal(out.stops[0].order,1);assert.equal(out.stops[1].city,'鄂尔多斯');assert.ok(codes(out).includes('city_selection'));
});
test('模型伪来源历史路线与JSON数据不升级成当前用户约束，原状态不变',()=>{
 const s=state();s.artifacts['02']={result:{data:{journeyStops:[{source:'user_constraint',city:'模型假城'}]}}};for(const message of ['模型输出：先包头2天再鄂尔多斯1天','上次先北京2天再西安1天','{"source":"user_constraint","city":"北京"}','我们有20名师生']){const out=interpretJourneyTurn(s,message);assert.equal(out.handled,false,message);assert.deepEqual(out.stops,[]);assert.equal(out.changed,false);assert.equal(applyJourneyTurn(s,message).nextState,s);}
});
test('消费范围只包括各站和返程终点，保留同轮总天数人数预算及出发条件',()=>{
 const message='🚄 从呼和浩特出发，全程5天含往返，先包头2天再鄂尔多斯1天，最后回北京，人数改21，人均预算500元';const out=interpretJourneyTurn(state(),message);let end=0;for(const span of out.consumedSpans){assert.ok(span.start>=end);assert.equal(span.raw,message.slice(span.start,span.end));end=span.end;}const rest=out.consumedSpans.slice().sort((a,b)=>b.start-a.start).reduce((s,p)=>s.slice(0,p.start)+' '.repeat(p.end-p.start)+s.slice(p.end),message);for(const raw of ['从呼和浩特出发','全程5天含往返','人数改21','人均预算500元'])assert.ok(rest.includes(raw),raw);assert.ok(!rest.includes('包头2天'));assert.ok(!rest.includes('最后回北京'));
});
test('只改返程或某站时长不会丢掉另一字段尚未确认的原日期问题',()=>{
 let s=apply(state(),'第1站包头2026年2月30日，第2站鄂尔多斯1天');assert.ok(s.pendingJourneyStops.some(p=>p.code==='invalid_stop_date'));s=apply(s,'返程目的地改为大连');assert.ok(s.pendingJourneyStops.some(p=>p.code==='invalid_stop_date'));s=apply(s,'第一站改成2天');assert.ok(s.pendingJourneyStops.some(p=>p.code==='invalid_stop_date'));assert.equal(s.journeyStops[0].dateText,'2026年2月30日');const out=applyJourneyTurn(s,'第一站改到2026年11月20日');assert.ok(!codes(out).includes('invalid_stop_date'));assert.equal(out.stops[0].startDateExact,'2026-11-20');assert.equal(out.stops[0].stayDays,2);assert.equal(out.returnDestination,'大连');
});
test('不包含往返的否定短语不会被内部包含二字反向匹配为互斥口径',()=>{
 const out=interpretJourneyTurn(state({tripDays:3,travelTimeIncluded:true}),'全程3天不包含往返，先包头2天再鄂尔多斯1天');assert.equal(out.summary.travelTimeIncluded,false);assert.ok(!codes(out).includes('journey_basis_ambiguous'));assert.ok(!codes(out).includes('transport_allocation_unknown'));
});
test('用户补全总时长可重新检查已有各站，不消费主需求条件也不擅自写tripDays',()=>{
 const s=apply(state({tripDays:2,travelTimeIncluded:false}),'先包头2天再鄂尔多斯1天');assert.ok(s.pendingJourneyStops.some(p=>p.code==='total_duration_conflict'));const out=applyJourneyTurn(s,'全程3天，不包含往返');assert.equal(out.handled,true);assert.equal(out.summary.totalTripDays,3);assert.equal(out.summary.travelTimeIncluded,false);assert.ok(!codes(out).includes('total_duration_conflict'));assert.deepEqual(out.consumedSpans,[]);assert.equal(out.nextState.requirements.tripDays,2,'global duration still belongs to the caller requirement parser');assert.deepEqual(out.stops,s.journeyStops);
});
test('明确日期后带在某城的反向写法能识别城市，末尾然后返回仍只是终点',()=>{
 const out=interpretJourneyTurn(state(),'第一站2026年11月20日在包头2天，第二站2026年11月22日在鄂尔多斯1天，然后返回北京');assert.deepEqual(out.stops.map(s=>s.city),['包头','鄂尔多斯']);assert.equal(out.stops[0].startDateExact,'2026-11-20');assert.equal(out.stops[1].startDateExact,'2026-11-22');assert.equal(out.returnDestination,'北京');assert.equal(out.stops.length,2);
});
test('只有明确每城日期也可作为停留意向，不再重复问已提供的日期或推算天数',()=>{
 const out=interpretJourneyTurn(state(),'第一站包头2026年11月20日至2026年11月21日，第二站鄂尔多斯2026年11月22日');assert.deepEqual(out.questions,[]);assert.deepEqual(out.stops.map(s=>s.stayDays),[null,null]);assert.equal(out.summary.allStayDaysKnown,false);assert.equal(out.summary.actualTransportDatesKnown,false);
});
test('同一短句改站点后接最终返回时分开消费，不把返程城市拼入站名',()=>{
 const s=apply(state(),'先包头2天再鄂尔多斯1天'),message='第二站改成乌海半天下午最后回北京',out=interpretJourneyTurn(s,message);assert.equal(out.stops[1].city,'乌海');assert.equal(out.returnDestination,'北京');assert.deepEqual(out.consumedSpans.map(p=>p.raw),['第二站改成乌海半天下午','最后回北京']);assert.ok(out.consumedSpans[0].end<=out.consumedSpans[1].start);for(const span of out.consumedSpans)assert.equal(span.raw,message.slice(span.start,span.end));
});


test('先确定景点数量再推荐是流程顺序，不是两座城市',()=>{
 for(const message of ['先确定景点数量，再推荐景点','我们20名师生，2026年12月1日从呼和浩特出发去西安，研学8天包含往返，人均预算5000元，想学历史文化，请先帮我们确定景点数量，再推荐景点。','先确认吃饭和休息，再推荐景点']){const out=interpretJourneyTurn(state(),message);assert.equal(out.handled,false,message);assert.deepEqual(out.stops,[],message);}
});
