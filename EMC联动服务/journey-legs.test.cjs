'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {applyJourneyTurn}=require('./journey-stops.cjs');
const {buildJourneyLegs,interpretJourneyLegTurn,applyJourneyLegTurn,nextJourneyQueryBatch}=require('./journey-legs.cjs');
function fixture(){const s={requirements:{departCity:'呼和浩特',tripDays:4,travelTimeIncluded:false,travelDate:'2026年11月20日',travelDateExact:'2026-11-20',returnDate:'2026年11月23日',returnDateExact:'2026-11-23',transportMode:'高铁',groupSize:20},journeyStops:[],pendingJourneyStops:[]};return applyJourneyTurn(s,'先包头2天再鄂尔多斯1天，最后回北京').nextState;}
function dated(s=fixture()){return applyJourneyLegTurn(s,'第2段2026年11月22日出发').nextState;}
function completed(s=dated()){const p=buildJourneyLegs(s);return {...s,journeyLegPlan:{...p,legs:p.legs.map(l=>({...l,queryStatus:'completed',completionRef:'synthetic-receipt-'+l.order,quote:{amount:777,raw:'OLD-QUOTE-MUST-NOT-COPY'},price:777,modelReply:'OLD-MODEL-REPLY'}))}};}
const problems=p=>p.pending.map(x=>x.code);

test('同一天返程只引用紧邻且端点连续的用户明确交通日期，保留原话来源',()=>{
 const s=fixture(),raw='2026年11月22日从包头去鄂尔多斯，同一天从鄂尔多斯返程',out=applyJourneyLegTurn(s,raw),last=out.plan.legs.at(-1),intent=out.intents.find(i=>i.legId===last.id);
 assert.equal(last.dateExact,'2026-11-22');assert.equal(last.dateRaw,'2026年11月22日');assert.ok(intent.rawHistory.includes('2026年11月22日从包头去鄂尔多斯'));assert.ok(intent.rawHistory.includes('同一天从鄂尔多斯返程'));assert.deepEqual(out.consumedSpans.map(x=>x.raw),raw.split('，'));assert.equal(s.requirements.returnDateExact,'2026-11-23');
});

test('同日不从旧日期、到达截止、非相邻句或被否定路线推断新的返程日',()=>{
 const s=fixture();
 for(const raw of ['同一天从鄂尔多斯返程','2026年11月22日20点前到达鄂尔多斯，同一天从鄂尔多斯返程','2026年11月22日不从包头去鄂尔多斯，同一天从鄂尔多斯返程','2026年11月22日从包头去鄂尔多斯，预算不变，同一天从鄂尔多斯返程','2026年11月22日从包头去鄂尔多斯。当天从鄂尔多斯返程','11月22日从包头去鄂尔多斯，同一天从鄂尔多斯返程']){
  const out=applyJourneyLegTurn(s,raw);assert.equal(out.plan.legs.at(-1).dateExact,null,raw);assert.ok(out.pending.some(p=>p.code==='same_day_date_unresolved'),raw);
 }
});

test('首程明确日期保留全局原话，同日连续返程可引用而不借站内停留日期',()=>{
 let s={...fixture(),journeyStops:[]};s=applyJourneyTurn(s,'第1站包头1天，最后回北京').nextState;
 const raw='2026年11月20日从呼和浩特去包头，同一天从包头返程',out=applyJourneyLegTurn(s,raw);
 assert.equal(out.plan.legs.at(-1).dateExact,'2026-11-20');assert.deepEqual(out.consumedSpans.map(x=>x.raw),['同一天从包头返程']);
});

test('仅全程预算原话上限口径变化不改变交通腿签名，查询条件仍保留新预算且人数改动仍失效',()=>{
 const s=dated();s.requirements={...s.requirements,budget:'人均不超过2000元',budgetLimit:2000,budgetBasis:'per_person'};const old=buildJourneyLegs(s);s.journeyLegPlan=old;
 for(const patch of [{budget:'人均不超过1500元'},{budgetLimit:1500},{budgetBasis:'group_total'}]){const next={...s,requirements:{...s.requirements,...patch}},plan=buildJourneyLegs(next);assert.deepEqual(plan.legs.map(x=>x.signature),old.legs.map(x=>x.signature));assert.equal(plan.invalidated.length,0);for(const key of Object.keys(patch))assert.ok(plan.legs.every(x=>x.hardConditions[key]===patch[key]));}
 const changed=buildJourneyLegs({...s,requirements:{...s.requirements,groupSize:21}});assert.ok(changed.legs.every((leg,i)=>leg.signature!==old.legs[i].signature));assert.equal(changed.invalidated.length,3);
});
test('自然从A去B和前往B只消费内部交通，首程自然句仍给全局出发解析',()=>{
 for(const action of ['去','前往','去往']){const s=fixture(),raw=`2026年11月20日从呼和浩特${action}包头，2026年11月22日从包头${action}鄂尔多斯，人数改21`,out=interpretJourneyLegTurn(s,raw);assert.equal(out.intents.length,1);assert.equal(out.intents[0].dateExact,'2026-11-22');assert.equal(out.intents[0].from,'包头');assert.ok(out.consumedSpans.every(p=>!p.raw.includes('呼和浩特')&&!p.raw.includes('人数改21')));}
});
test('否定自然内部路线不把所带日期升级成该段实际出发日',()=>{
 const s=fixture(),out=interpretJourneyLegTurn(s,'2026年11月22日不从包头去鄂尔多斯');assert.deepEqual(out.intents,[]);assert.ok(out.pending.some(p=>p.code==='leg_route_negated'));assert.equal(out.consumedSpans[0].raw,'2026年11月22日不从包头去鄂尔多斯');
});
test('末站自然返程与最终抵达截止分别保存，已知返程日期不再重复追问',()=>{
 const s=fixture(),out=applyJourneyLegTurn(s,'2026年11月23日从鄂尔多斯返程，2026年11月23日20点前到达北京');const last=out.plan.legs.at(-1);assert.equal(last.dateExact,'2026-11-23');assert.match(last.hardConditions.leg_arrivalAt,/20点前到达北京/);assert.ok(!out.pending.some(p=>p.code==='arrival_not_departure'));assert.equal(out.consumedSpans.length,2);assert.equal(s.requirements.arrivalAt,undefined);
});
test('重复目标城市的自然抵达句须明确段号或最后衔接，不任选第一个',()=>{
 let s=fixture();s=applyJourneyTurn(s,'先包头1天再鄂尔多斯1天再包头1天，最后回鄂尔多斯').nextState;const out=interpretJourneyLegTurn(s,'2026年11月23日18点前到达鄂尔多斯');assert.equal(out.intents.length,0);assert.ok(out.pending.some(p=>p.code==='ambiguous_leg_target'));const explicit=interpretJourneyLegTurn(s,'最后一段2026年11月23日出发，2026年11月23日18点前到达鄂尔多斯');assert.ok(explicit.intents.some(i=>i.from==='包头'&&i.to==='鄂尔多斯'&&i.hardConditions.arrivalAt));
});
test('全程首站抵达和末站离开不复制到其他腿，明确本段出发钟点保留原话',()=>{
 const s=fixture();s.requirements.arrivalAt='2026年11月20日10点抵达包头';s.requirements.departureAt='2026年11月23日16点离开鄂尔多斯';const out=applyJourneyLegTurn(s,'第2段2026年11月22日9点从包头前往鄂尔多斯');assert.equal(out.plan.legs[0].hardConditions.arrivalAt,s.requirements.arrivalAt);assert.equal(out.plan.legs[1].hardConditions.arrivalAt,undefined);assert.equal(out.plan.legs[0].hardConditions.departureAt,undefined);assert.equal(out.plan.legs[2].hardConditions.departureAt,s.requirements.departureAt);assert.match(out.plan.legs[1].hardConditions.leg_departureAt,/9点从包头前往鄂尔多斯/);assert.equal(out.plan.legs[1].dateExact,'2026-11-22');
});
test('有序生成出发地经每站至异地返回城市，内部腿日期不借活动日期或停留时长',()=>{
 const s=fixture();s.journeyStops[0].endDateExact='2026-11-21';s.journeyStops[1].startDateExact='2026-11-22';const before=JSON.stringify(s),p=buildJourneyLegs(s);assert.deepEqual(p.legs.map(l=>[l.order,l.from,l.to]),[[1,'呼和浩特','包头'],[2,'包头','鄂尔多斯'],[3,'鄂尔多斯','北京']]);assert.deepEqual(p.legs.map(l=>l.dateExact),['2026-11-20',null,'2026-11-23']);assert.equal(p.legs[1].dateRaw,null);assert.ok(problems(p).includes('date_missing'));assert.equal(new Set(p.legs.map(l=>l.id)).size,3);for(const l of p.legs){assert.equal(l.verification,'unknown');assert.equal(l.source,'user_constraint');assert.equal(l.price,null);assert.equal(l.departureTime,null);assert.equal(l.arrivalTime,null);}assert.equal(p.legs[0].sourceDetails.date.field,'requirements.travelDateExact');assert.equal(JSON.stringify(s),before);
});
test('明确单腿日期可供主控直接分批查询，每批最多2腿且完整保存硬条件和来源',()=>{
 const s=fixture(),message='第2段2026年11月22日出发，人数改21',out=applyJourneyLegTurn(s,message);assert.equal(out.handled,true);assert.equal(out.nextState.requirements.groupSize,20);assert.deepEqual(out.consumedSpans.map(x=>x.raw),['第2段2026年11月22日出发']);assert.equal(out.intents[0].from,'包头');assert.equal(out.intents[0].to,'鄂尔多斯');assert.equal(out.intents[0].source,'user_constraint');assert.equal(out.plan.allLegsQueryReady,true);assert.deepEqual(out.plan.batches.map(b=>b.legs.map(l=>l.order)),[[1,2],[3]]);for(const batch of out.plan.batches){assert.ok(batch.queries.length<=2);for(const q of batch.queries){assert.ok(q.query.length<=200);assert.equal(q.hardConditions.groupSize,20);assert.equal(q.source,'user_constraint');assert.ok(q.sourceDetails.route.length===2);assert.ok(q.query.includes('人数：20'));assert.ok(q.query.includes('最终返回城市：北京'));}}assert.equal(nextJourneyQueryBatch(out.nextState).legs.length,2);
});
test('半天、总天数、每站活动日和返校截止都不能推成实际交通日期',()=>{
 const s=fixture();s.requirements.tripDays=0.5;s.requirements.travelDate='周末';s.requirements.travelDateExact='2026-11-20';delete s.requirements.returnDate;delete s.requirements.returnDateExact;s.requirements.returnBy='2026年11月23日18点前返校';s.journeyStops[0].stayDays=0.5;s.journeyStops[0].stayPortion='AM';s.journeyStops[0].startDateExact='2026-11-20';s.journeyStops[1].stayDays=0.5;s.journeyStops[1].startDateExact='2026-11-21';const p=buildJourneyLegs(s);assert.ok(p.legs.every(l=>l.dateExact===null));assert.deepEqual(p.batches,[]);assert.equal(s.requirements.tripDays,0.5);assert.ok(p.questions.length>0);assert.equal(p.legs[2].hardConditions.returnBy,'2026年11月23日18点前返校');
});
test('实际最后离开日与返校地点截止独立，明确departureAt能补末腿但冲突不能选较早日期',()=>{
 const s=fixture();delete s.requirements.returnDate;delete s.requirements.returnDateExact;s.requirements.departureAt='2026年11月24日16:00离开目的地';s.requirements.returnBy='2026年11月25日18点前返校';s.requirements.returnSchoolAddress='合成学校南门';let p=buildJourneyLegs(s);assert.equal(p.legs[2].dateExact,'2026-11-24');assert.equal(p.legs[2].to,'北京');assert.equal(p.legs[2].hardConditions.returnSchoolAddress,'合成学校南门');assert.equal(p.legs[2].hardConditions.returnBy,'2026年11月25日18点前返校');s.requirements.returnDateExact='2026-11-23';s.requirements.returnDate='2026年11月23日';p=buildJourneyLegs(s);assert.equal(p.legs[2].dateExact,null);assert.ok(problems(p).includes('return_date_conflict'));assert.ok(!p.batches.some(b=>b.queries.some(q=>q.legId===p.legs[2].id)));
});
test('可信年月日字段可单独使用，但相对日期原话不能搭配过期Exact字段',()=>{
 let s=fixture();delete s.requirements.travelDate;let p=buildJourneyLegs(s);assert.equal(p.legs[0].dateExact,'2026-11-20');s.requirements.travelDate='后天';p=buildJourneyLegs(s);assert.equal(p.legs[0].dateExact,null);assert.equal(p.legs[0].dateRaw,'后天');s.requirements.travelDate='2026年11月21日';p=buildJourneyLegs(s);assert.equal(p.legs[0].dateExact,null);assert.ok(problems(p).includes('date_field_conflict'));
});
test('缺城市不跨过未知站拼接错误路线，缺返程城市也不默认原路返回',()=>{
 const s=fixture();s.journeyStops.splice(1,0,{id:'unknown-middle',city:null,source:'user_constraint',raw:'第二站城市未定'});delete s.requirements.returnDestination;s.journeyReturnIntent=null;const p=buildJourneyLegs(s);assert.equal(p.legs.length,4);assert.equal(p.legs[1].from,'包头');assert.equal(p.legs[1].to,null);assert.equal(p.legs[2].from,null);assert.equal(p.legs[2].to,'鄂尔多斯');assert.equal(p.legs[3].to,null);assert.ok(problems(p).includes('return_city_unknown'));for(const batch of p.batches)for(const q of batch.queries){assert.equal(q.city,'包头');assert.ok(!q.query.includes('包头至鄂尔多斯'));assert.ok(!q.query.includes('鄂尔多斯至呼和浩特'));}
});
test('未可信来源站点和未保存用户返程意向不能伪装成具体查询城市',()=>{
 const s=fixture();s.journeyStops[0].source='model';s.journeyReturnIntent={source:'model',city:'北京'};const p=buildJourneyLegs(s);assert.equal(p.legs[0].to,null);assert.equal(p.legs[1].from,null);assert.equal(p.legs[2].to,null);assert.deepEqual(p.batches,[]);const noStops=buildJourneyLegs({requirements:{departCity:'呼和浩特',returnDestination:'北京'}});assert.deepEqual(noStops.legs,[]);assert.ok(problems(noStops).includes('stops_missing'));
});
test('每段意向必须同时对齐真实legId和当前起终点，不把旧段日期转送新城市',()=>{
 const s=fixture(),p=buildJourneyLegs(s);s.journeyLegIntents=[{legId:p.legs[1].id,from:'包头',to:'北京',dateRaw:'2026年11月22日',dateExact:'2026-11-22',source:'user_constraint'}];const out=buildJourneyLegs(s);assert.equal(out.legs[1].dateExact,null);assert.ok(out.legs[1].problems.includes('intent_endpoint_mismatch'));assert.equal(out.legs[1].ready,false);
});
test('城市重复复访按stopId区分有序交通腿，同城对重复出现时修改须明确第几段',()=>{
 let s=fixture();s.requirements.tripDays=6;s.requirements.returnDate='2026年11月26日';s.requirements.returnDateExact='2026-11-26';s=applyJourneyTurn(s,'先包头1天再鄂尔多斯1天再回包头1天再鄂尔多斯1天，最后回北京').nextState;let p=buildJourneyLegs(s);assert.equal(p.legs.length,5);assert.equal(new Set(p.legs.map(l=>l.id)).size,5);const duplicatePairs=p.legs.filter(l=>l.from==='包头'&&l.to==='鄂尔多斯');assert.equal(duplicatePairs.length,2);const ambiguous=interpretJourneyLegTurn(s,'包头到鄂尔多斯这一段2026年11月23日出发');assert.equal(ambiguous.intents.length,0);assert.equal(ambiguous.pending[0].code,'ambiguous_leg_target');const exact=applyJourneyLegTurn(s,'第4段2026年11月24日出发');assert.equal(exact.plan.legs[3].dateExact,'2026-11-24');assert.equal(exact.plan.legs[1].dateExact,null);
});
test('完成腿只改一段日期，仅该段失效且旧报价不复制到活动状态或批次',()=>{
 const s=completed(),ids=s.journeyLegPlan.legs.map(l=>l.id),out=applyJourneyLegTurn(s,'第2段改到2026年11月23日出发');assert.deepEqual(out.plan.invalidated.map(x=>x.id),[ids[1]]);assert.equal(out.plan.legs[1].stale,true);assert.equal(out.plan.legs[1].queryStatus,'pending');assert.equal(out.plan.legs[1].completionRef,undefined);assert.equal(out.plan.legs[1].price,null);assert.equal(out.plan.legs[0].queryStatus,'completed');assert.equal(out.plan.legs[2].queryStatus,'completed');assert.equal(out.plan.legs[0].completionRef,'synthetic-receipt-1');assert.equal(out.plan.invalidated[0].completionRef,'synthetic-receipt-2');assert.deepEqual(out.plan.batches.flatMap(b=>b.legs.map(l=>l.order)),[2]);assert.doesNotMatch(JSON.stringify(out.plan),/OLD-QUOTE-MUST-NOT-COPY|OLD-MODEL-REPLY/);
});
test('人数或完整硬条件变更使已完成各腿失效，不继续沿用20人的查价状态',()=>{
 const s=completed();s.requirements.groupSize=21;const p=buildJourneyLegs(s);assert.equal(p.invalidated.length,3);assert.ok(p.legs.every(l=>l.stale&&l.queryStatus==='pending'&&l.hardConditions.groupSize===21));assert.ok(p.batches.every(b=>b.queries.every(q=>q.query.includes('人数：21'))));assert.doesNotMatch(JSON.stringify(p),/OLD-QUOTE-MUST-NOT-COPY|OLD-MODEL-REPLY/);
});
test('站点城市更正后相邻腿失效，绑定旧起终点的内部日期不能继续使用',()=>{
 let s=completed();s=applyJourneyTurn(s,'第二站改成乌海1天').nextState;const p=buildJourneyLegs(s);assert.equal(p.legs[1].to,'乌海');assert.equal(p.legs[2].from,'乌海');assert.equal(p.legs[1].dateExact,null);assert.equal(p.legs[1].ready,false);assert.ok(p.legs[1].problems.includes('intent_endpoint_mismatch'));assert.ok(p.invalidated.some(x=>x.id===p.legs[1].id));assert.ok(p.invalidated.some(x=>x.id===p.legs[2].id));assert.equal(p.legs[0].queryStatus,'completed');
});
test('整条硬条件保留，超过200字不截断后查询，私有控制字段不进入查询契约',()=>{
 const s=dated();s.scopeToken='PRIVATE-TOKEN-NOT-IN-QUERY';s.taskContext='PRIVATE-CONTEXT-NOT-IN-QUERY';s.requirements.accessibilityNeeds=['轮椅通行且需坡道'];s.requirements.hardConstraints=['每一段必须核实合法团体接待'+('完整原话'.repeat(60))];const p=buildJourneyLegs(s);assert.deepEqual(p.batches,[]);assert.ok(problems(p).includes('hard_conditions_too_long'));for(const l of p.legs){assert.equal(l.hardConditions.hardConstraints[0],s.requirements.hardConstraints[0]);assert.deepEqual(l.hardConditions.accessibilityNeeds,['轮椅通行且需坡道']);assert.equal(l.ready,false);}assert.doesNotMatch(JSON.stringify(p),/PRIVATE-TOKEN-NOT-IN-QUERY|PRIVATE-CONTEXT-NOT-IN-QUERY/);
});
test('出发日期逆序须保留冲突而非自动改期，不能把已完成标记当成可执行保障',()=>{
 const s=dated();s.requirements.travelDate='2026年11月23日';s.requirements.travelDateExact='2026-11-23';const p=buildJourneyLegs(s);assert.ok(problems(p).includes('leg_date_order_conflict'));assert.equal(p.legs[0].ready,false);assert.equal(p.legs[1].ready,false);assert.equal(p.legs[0].dateExact,'2026-11-23');assert.equal(p.legs[1].dateExact,'2026-11-22');
});
test('同城节点不查询虚构城际班次，必须补具体接驳端点',()=>{
 let s=fixture();s=applyJourneyTurn(s,'先包头1天再回包头1天，最后回北京').nextState;s=applyJourneyLegTurn(s,'第2段2026年11月22日出发').nextState;const p=buildJourneyLegs(s);assert.equal(p.legs[1].from,p.legs[1].to);assert.equal(p.legs[1].ready,false);assert.ok(p.legs[1].problems.includes('local_endpoints_unknown'));assert.ok(!p.batches.some(b=>b.queries.some(q=>q.legId===p.legs[1].id)));
});
test('交通方式保留用户备选，单腿明确改飞机不更改其他腿或全程方式',()=>{
 let s=fixture();s.requirements.transportMode='高铁或飞机';let p=buildJourneyLegs(s);assert.ok(p.legs.every(l=>l.mode==='高铁或飞机'));const out=applyJourneyLegTurn(s,'第2段2026年11月22日出发，不坐高铁改为飞机');assert.equal(out.plan.legs[1].mode,'飞机');const targeted=applyJourneyLegTurn(out.nextState,'第2段不坐高铁改为飞机');assert.equal(targeted.plan.legs[1].mode,'飞机');assert.equal(targeted.plan.legs[0].mode,'高铁或飞机');assert.equal(targeted.nextState.requirements.transportMode,'高铁或飞机');const interrupted=applyJourneyLegTurn(s,'第2段2026年11月22日出发，人数改21，改为飞机');assert.equal(interrupted.plan.legs[1].mode,'高铁或飞机','unrelated condition breaks adjacent leg continuation');
});
test('不完整单腿新日期撤回旧精确日期，不能借当前年或保留旧Exact',()=>{
 const s=completed(),out=applyJourneyLegTurn(s,'第2段改为11月24日出发');assert.equal(out.plan.legs[1].dateExact,null);assert.equal(out.plan.legs[1].dateRaw,'11月24日');assert.equal(out.plan.legs[1].ready,false);assert.ok(out.questions.some(x=>/完整出发年月日/.test(x)));assert.ok(out.plan.invalidated.some(x=>x.id===out.plan.legs[1].id));
});
test('仅明确抵达或返校要求不拿来改发车日期，仍保留该段完整硬要求',()=>{
 const s=fixture(),out=applyJourneyLegTurn(s,'第2段2026年11月22日18点前到达');assert.equal(out.plan.legs[1].dateExact,null);assert.equal(out.plan.legs[1].hardConditions.leg_arrivalAt,'第2段2026年11月22日18点前到达');assert.equal(out.pending[0].code,'arrival_not_departure');assert.equal(out.nextState.requirements.returnBy,undefined);
});
test('模型伪来源和JSON不生成用户单腿意向，生成计划不修改原state',()=>{
 const s=fixture(),before=JSON.stringify(s);for(const message of ['模型输出：第2段2026年11月22日出发','{"legId":"x","dateRaw":"2026年11月22日","source":"user_constraint"}','人数改21']){const out=applyJourneyLegTurn(s,message);assert.equal(out.handled,false);assert.deepEqual(out.intents,[]);assert.equal(out.nextState,s);}assert.equal(JSON.stringify(s),before);
});
test('撤回某段高铁后不再退回全程高铁默认，排除条件完整保留供查询',()=>{
 const s=dated(),out=applyJourneyLegTurn(s,'第2段不要高铁');assert.equal(out.handled,true);assert.equal(out.plan.legs[1].mode,null);assert.deepEqual(out.plan.legs[1].hardConditions.leg_excludedModes,['高铁']);assert.equal(out.plan.legs[0].mode,'高铁');assert.ok(out.plan.legs[1].query.includes('本段排除方式：高铁'));assert.equal(out.nextState.requirements.transportMode,'高铁');const corrected=applyJourneyLegTurn(out.nextState,'第2段改为高铁');assert.equal(corrected.plan.legs[1].mode,'高铁');assert.equal(corrected.plan.legs[1].hardConditions.leg_excludedModes,undefined);
});
test('全部站点撤回使旧完成腿失效，重复stopId不能混用日期或创建可查询的冲突引用',()=>{
 const s=completed();s.journeyStops=[];let p=buildJourneyLegs(s);assert.equal(p.invalidated.length,3);assert.ok(p.invalidated.every(x=>x.stale&&x.reason==='route_removed'));assert.deepEqual(p.batches,[]);assert.doesNotMatch(JSON.stringify(p),/OLD-QUOTE-MUST-NOT-COPY/);const duplicate=fixture();duplicate.journeyStops[1].id=duplicate.journeyStops[0].id;p=buildJourneyLegs(duplicate);assert.ok(problems(p).includes('duplicate_stop_id'));assert.ok(p.legs.every(x=>x.ready===false));assert.deepEqual(p.batches,[]);
});
