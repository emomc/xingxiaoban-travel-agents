'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {resourcePlan,exactDate,travelWindow,requestedModes,executeQueries,pendingQueries}=require('./resource-queries.cjs');
const state=(patch={})=>({confirmedDestination:true,selectedSpots:['合成场馆'],requirements:{departCity:'呼和浩特',destination:'包头',travelDateExact:'2026-11-20',tripDays:28,travelTimeIncluded:true,groupSize:20,returnBy:'2026年12月17日18点前返校',...patch}});
test('查询只使用有效明确日期，28天跨月不截断；不含交通不猜返程',()=>{
 assert.equal(exactDate('2026-02-30'),null);assert.equal(exactDate('2026-2-3'),null);assert.equal(exactDate('2028-02-29'),'2028-02-29');
 assert.deepEqual(travelWindow(state().requirements),{from:'2026-11-20',to:'2026-12-17'});
 for(const patch of [{travelDateExact:null},{travelDateExact:'周末'},{travelTimeIncluded:false},{tripDays:null}]){const p=resourcePlan('04',state(patch));assert.deepEqual(p.queries,[]);assert.match(p.notes.join(''),/未查询具体班次/);}
});
test('未确认目的地或出发地不编具体班次、地点；团体人数未定不用假人数',()=>{
 assert.deepEqual(resourcePlan('03',{confirmedDestination:false,requirements:{destination:'包头'}}).queries,[]);
 assert.deepEqual(resourcePlan('04',state({departCity:null})).queries,[]);
 const p=resourcePlan('03',state({groupSize:null}));assert.match(p.queries[0].query,/人数未确认/);assert.doesNotMatch(p.queries[0].query,/团体名师生|20名/);
});
test('按明确的航空、公路、铁路偏好查询；多个备选保留比较，不替用户选中',()=>{
 for(const [transportMode,kind,word]of[['乘飞机','air','航空'],['坐高铁','rail','铁路'],['师生包车','road','公路']]){const p=resourcePlan('04',state({transportMode}));assert.equal(p.queries[0].kind,kind);assert.match(p.queries[0].query,new RegExp(word));assert.match(p.queries[0].query,/2026-11-20.*2026-12-17/);}
 const p=resourcePlan('04',state({transportMode:'高铁或者飞机都可以'}));assert.equal(p.queries.length,1);assert.equal(p.queries[0].kind,'transport_comparison');assert.match(p.queries[0].query,/铁路.*航空/);assert.equal(requestedModes('高铁或者飞机').length,2);
 const fallback=resourcePlan('04',state());assert.match(fallback.notes.join(''),/尚未选择交通方式/);
});
test('同城研学查询本地接驳，不把同一城市硬排一套城际去返票',()=>{
 const p=resourcePlan('04',state({destination:'呼和浩特'}));assert.equal(p.queries[0].kind,'local_transport');assert.match(p.queries[0].query,/本地/);assert.doesNotMatch(p.queries[0].query,/返程的铁路/);
});
test('预算住宿和餐饮分别查询；不把研学天数推成晚数、房数和餐次数',()=>{
 const p=resourcePlan('06',state());assert.deepEqual(p.queries.map(x=>x.kind),['lodging','dining']);
 assert.match(p.queries[0].query,/实际入住退房、房型和房间数未确认/);assert.doesNotMatch(p.queries[0].query,/27晚|28晚|10间|双人间/);
 assert.match(p.queries[1].query,/单人\/桌\/份/);assert.doesNotMatch(p.queries[1].query,/84餐|56餐|每餐50/);
 assert.deepEqual(resourcePlan('06',state({tripDays:1})).queries.map(x=>x.kind),['dining']);
 const unknown=resourcePlan('06',state({travelDateExact:null}));assert.ok(unknown.queries.every(x=>x.query.includes('年月日未确认')));assert.match(unknown.notes.join(''),/不能作为指定日期可订价/);
});
test('每条查询守200字限制和只读边界，不截断城市或场馆名拼错地名',()=>{
 const p=resourcePlan('06',state({destination:'一'.repeat(39),preference:['很多偏好'.repeat(20)]}));
 for(const q of p.queries){assert.ok(q.query.length<=200);assert.ok(q.query.startsWith('只读查询，不预订、不购票。'));assert.ok(q.query.includes('一'.repeat(39)));}
 assert.ok(p.queries.length<=2);
});
test('两条独立查询并行，保留各自成功或失败；一个失败不会抹掉另一条来源',async()=>{
 const queries=resourcePlan('06',state()).queries;let active=0,max=0;
 const rows=await executeQueries(queries,async q=>{active++;max=Math.max(max,active);await new Promise(resolve=>setTimeout(resolve,5));active--;if(q.kind==='lodging')throw Object.assign(new Error('not printed'),{code:'TEST_FAILURE'});return {ok:true,receiptId:'synthetic-only',links:['https://example.invalid/test-only']};});
 assert.equal(max,2);assert.equal(rows[0].errorCode,'TEST_FAILURE');assert.equal(rows[1].result.receiptId,'synthetic-only');
 await assert.rejects(()=>executeQueries([...queries,queries[0]],()=>{}),RangeError);
});
test('统一时限通过AbortSignal取消慢上游，失败保留为超时而不是空成功回包',async()=>{
 const [q]=resourcePlan('03',state()).queries;
 const rows=await executeQueries([q],async (_,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(new Error('not printed'),{name:'AbortError'})),{once:true})),{timeoutMs:10});
 assert.equal(rows[0].errorCode,'RESOURCE_LOOKUP_TIMEOUT');assert.equal(rows[0].result,undefined);
});
test('部分查询已保存时只续办缺失项；格式重试复用失败回执，不把失败改成成功',()=>{
 const queries=resourcePlan('06',state()).queries;
 const evidence=[{query:queries[0].query,ok:false,code:'SYNTHETIC_TIMEOUT'}];
 assert.deepEqual(pendingQueries(queries,evidence),[queries[1]]);assert.equal(evidence[0].ok,false);
 assert.deepEqual(pendingQueries(queries,[...evidence,{query:queries[1].query,ok:true}]),[]);
});
test('R10：净研学天数不含交通时，明确实际去返两日期即可查票，不能偷换成研学末日',()=>{
 const p=resourcePlan('04',state({travelTimeIncluded:false,tripDays:3,activityStartDateExact:'2026-11-21',returnDateExact:'2026-11-25'}));assert.equal(p.queries.length,1);assert.match(p.queries[0].query,/2026-11-20.*2026-11-25/);assert.doesNotMatch(p.queries[0].query,/2026-11-22|2026-11-23/);
 const missing=resourcePlan('04',state({travelTimeIncluded:false,tripDays:3,activityStartDateExact:'2026-11-21'}));assert.equal(missing.queries.length,0);assert.match(missing.notes.join(''),/实际返程日期/);
});
test('R10：日期矛盾时说明冲突，不查拼凑班次；含交通的明确返程也须与总天数一致',()=>{
 const tooEarly=resourcePlan('04',state({travelTimeIncluded:false,tripDays:3,activityStartDateExact:'2026-11-21',returnDateExact:'2026-11-22'}));assert.equal(tooEarly.queries.length,0);assert.match(tooEarly.notes.join(''),/净研学3天/);
 const conflict=resourcePlan('04',state({tripDays:2,returnDateExact:'2026-11-25'}));assert.equal(conflict.queries.length,0);assert.match(conflict.notes.join(''),/含往返2天/);
});
test('景点换批真实查询以城市和方向为主体，明确完整排除旧候选，不重查旧已选场馆',()=>{
 const s=state({studyDirection:'动手实验与工程实践'});s.selectedSpots=['旧已选合成场馆'];s.candidateRefresh={kind:'spots',status:'pending',excludeNames:['上一候选甲','上一候选乙','上一候选甲']};const original=JSON.stringify(s);
 const p=resourcePlan('03',s);assert.equal(p.queries.length,1);const q=p.queries[0].query;assert.match(q,/包头.*动手实验与工程实践/);assert.match(q,/换一批候选.*必须排除：上一候选甲、上一候选乙/);assert.doesNotMatch(q,/旧已选合成场馆/);assert.equal((q.match(/上一候选甲/g)||[]).length,1);assert.equal(JSON.stringify(s),original);assert.match(p.notes.join(''),/不擅自取消用户已选项目/);
});
test('已结束的换批标记不改变普通03检索；排除名单超长时不发漏项或截名的查询',()=>{
 const s=state({studyDirection:'实践'});s.candidateRefresh={kind:'spots',status:'completed',excludeNames:['上一候选甲']};const ordinary=resourcePlan('03',s);assert.match(ordinary.queries[0].query,/合成场馆/);assert.doesNotMatch(ordinary.queries[0].query,/必须排除|上一候选甲/);
 s.candidateRefresh={kind:'spots',status:'pending',excludeNames:Array.from({length:15},(_,i)=>'需要排除的完整合成场馆'+i)};const tooLong=resourcePlan('03',s);assert.equal(tooLong.queries.length,0);assert.match(tooLong.notes.join(''),/完整排除名单超过查询长度限制/);
});
test('学段、无障碍、节奏及饮食按查询类别最小传入，需核实不写成已保证满足',()=>{
 const s=state({studentStage:'初中二年级',accessibilityNeeds:['轮椅上下车与无障碍通道'],dietaryNeeds:['坚果过敏'],pacePreference:'轻松少走路'});
 const attraction=resourcePlan('03',s);const a=attraction.queries[0].query;assert.match(a,/学段：初中二年级/);assert.match(a,/无障碍要求：轮椅上下车与无障碍通道/);assert.match(a,/节奏意向：轻松少走路/);assert.doesNotMatch(a,/坚果过敏/);
 const transport=resourcePlan('04',s);const t=transport.queries[0].query;assert.match(t,/2026-11-20呼和浩特至包头及2026-12-17/);assert.match(t,/2026年12月17日18点前返校/);assert.match(t,/学段：初中二年级/);assert.match(t,/无障碍要求/);assert.match(t,/节奏意向/);assert.doesNotMatch(t,/坚果过敏/);
 const budget=resourcePlan('06',s);const lodging=budget.queries.find(x=>x.kind==='lodging').query,dining=budget.queries.find(x=>x.kind==='dining').query;assert.match(lodging,/学段：初中二年级/);assert.match(lodging,/无障碍要求/);assert.doesNotMatch(lodging,/坚果过敏|轻松少走路/);assert.match(dining,/餐食要求：坚果过敏/);assert.doesNotMatch(dining,/轻松少走路/);
 for(const p of [attraction,transport,budget]){assert.match(p.notes.join(''),/仍须核实/);for(const q of p.queries){assert.ok(q.query.length<=200);assert.match(q.query,/需核实/);assert.doesNotMatch(q.query,/保证满足|已满足|已确认接待/);}}
});
test('相关需求放不下时整项保留为待核实，不截断否定条件，日期和城市仍保留',()=>{
 const s=state({studentStage:'初中',accessibilityNeeds:['不要安排台阶'.repeat(50)],dietaryNeeds:['不要提供坚果'.repeat(50)],pacePreference:'轻松'});
 for(const role of ['03','04','06']){const p=resourcePlan(role,s);assert.ok(p.queries.length);for(const q of p.queries){assert.ok(q.query.length<=200);assert.match(q.query,/包头/);assert.match(q.query,/2026-11-20/);assert.match(q.query,/2026-12-17/);assert.doesNotMatch(q.query,/不要安排台阶/);}assert.match(p.notes.join(''),/未完整传给供应方/);}
 const dining=resourcePlan('06',s).queries.find(x=>x.kind==='dining').query;assert.doesNotMatch(dining,/不要提供坚果/);assert.match(resourcePlan('06',s).notes.join(''),/餐食要求/);
});
test('餐饮查询不携带无关交通偏好，保留明确餐食偏好',()=>{
 const p=resourcePlan('06',state({preference:['不坐飞机','午餐清淡']}));const dining=p.queries.find(x=>x.kind==='dining').query;assert.match(dining,/午餐清淡/);assert.doesNotMatch(dining,/不坐飞机/);
});
const timedJourney=patch=>state({
 travelDate:'2026年11月20日',travelDateExact:'2026-11-20',activityStartDate:'2026年11月21日',activityStartDateExact:'2026-11-21',tripDays:2,travelTimeIncluded:false,
 returnDate:'2026年11月23日10:00',returnDateExact:'2026-11-23',arrivalAt:'2026年11月21日13:00抵达包头',departureAt:'2026年11月23日10:00离开包头返程',returnBy:'2026年11月23日18点前返校',
 groupSize:20,studentStage:'高中生',studentCount:18,teacherCount:2,accessibilityNeeds:['无台阶'],dietaryNeeds:['素食'],pacePreference:'轻松',budget:'人均不超过500元',budgetLimit:500,budgetBasis:'per_person',studyDirection:'注重实践',planningMode:'draft',...patch,
});
test('正式0.6.3同款完整条件：04把23日10:00离开作为硬条件送供应方，不按净研学2天猜返程',()=>{
 const s=timedJourney(),before=JSON.stringify(s),p=resourcePlan('04',s);assert.equal(p.queries.length,1);const q=p.queries[0].query;
 assert.match(q,/2026-11-20呼和浩特至包头及2026-11-23返程/);assert.ok(q.includes('抵达硬条件：'+s.requirements.arrivalAt));assert.ok(q.includes('离开硬条件：'+s.requirements.departureAt));assert.ok(q.includes('返校原要求：'+s.requirements.returnBy));assert.match(q,/11月23日10:00离开包头返程/);assert.doesNotMatch(q,/2026-11-21返程|2026-11-22返程/);
 assert.match(q,/学段：高中生/);assert.match(q,/无障碍要求：无台阶/);assert.match(q,/节奏意向：轻松/);assert.doesNotMatch(q,/素食/);assert.ok(q.length<=200);assert.ok(q.startsWith('只读查询，不预订、不购票。'));assert.equal(JSON.stringify(s),before);assert.match(p.notes.join(''),/不能放宽时刻/);
});
test('软条件再长也不能挤掉实际抵离、返校时刻或去返日期；未传软条件有明确说明',()=>{
 const s=timedJourney({studentStage:'需核实学段要求'.repeat(40),accessibilityNeeds:['不能安排台阶'.repeat(40)],pacePreference:'必须轻松'.repeat(40)}),p=resourcePlan('04',s);assert.equal(p.queries.length,1);const q=p.queries[0].query;
 for(const text of [s.requirements.arrivalAt,s.requirements.departureAt,s.requirements.returnBy,'2026-11-20','2026-11-23','呼和浩特','包头'])assert.ok(q.includes(text),text);assert.ok(q.length<=200);assert.match(p.notes.join(''),/学段、无障碍要求、节奏意向未完整传给供应方/);assert.doesNotMatch(q,/必须轻松必须轻松/);
});
test('整套硬条件超长可按去返两段检索，多方式也不扩成四次；每段完整保留对应硬条件',()=>{
 const s=timedJourney({transportMode:'高铁或者飞机',arrivalAt:'2026年11月21日13:00抵达包头；'+'抵达前不安排外出活动'.repeat(4),departureAt:'2026年11月23日10:00离开包头返程；'+'不能放宽离开时刻'.repeat(4)}),p=resourcePlan('04',s);
 assert.equal(p.queries.length,2);const out=p.queries.find(x=>x.query.includes('查询去程')),back=p.queries.find(x=>x.query.includes('查询返程'));assert.ok(out&&back);assert.match(out.query,/2026-11-20呼和浩特至包头/);assert.ok(out.query.includes(s.requirements.arrivalAt));assert.match(back.query,/2026-11-23包头至呼和浩特/);assert.ok(back.query.includes(s.requirements.departureAt));assert.ok(back.query.includes(s.requirements.returnBy));
 for(const q of p.queries){assert.equal(q.kind,'transport_comparison');assert.match(q.query,/铁路.*航空/);assert.ok(q.query.length<=200);assert.ok(q.query.startsWith('只读查询，不预订、不购票。'));}assert.match(p.notes.join(''),/拆成两条查询/);assert.match(p.notes.join(''),/不能保证查到符合条件的班次/);
});
test('单个硬条件已超上限时不发只剩另一段的查询，不截断23日10点约束来凑长度',()=>{
 const s=timedJourney({departureAt:'2026年11月23日10:00离开包头返程；'+'必须完整保留的离开限制'.repeat(30)}),p=resourcePlan('04',s);assert.equal(p.queries.length,0);assert.match(p.notes.join(''),/无法在200字内完整传入/);assert.match(p.notes.join(''),/未发出任何删减或截断硬约束/);assert.ok(p.notes.join('').includes(s.requirements.departureAt));
});
test('同城交通也携带明确抵离条件；无实际返程或硬条件格式不对时不自行猜值',()=>{
 const s=timedJourney({destination:'呼和浩特',arrivalAt:'2026年11月21日13:00抵达',departureAt:'2026年11月23日10:00离开'}),p=resourcePlan('04',s);assert.equal(p.queries.length,1);assert.equal(p.queries[0].kind,'local_transport');assert.ok(p.queries[0].query.includes(s.requirements.arrivalAt));assert.ok(p.queries[0].query.includes(s.requirements.departureAt));assert.ok(p.queries[0].query.includes(s.requirements.returnBy));
 const missing=resourcePlan('04',timedJourney({returnDateExact:undefined,departureAt:'23日10:00离开包头'}));assert.equal(missing.queries.length,0);assert.match(missing.notes.join(''),/实际返程日期/);
 const invalid=resourcePlan('04',timedJourney({departureAt:{hour:10}}));assert.equal(invalid.queries.length,0);assert.match(invalid.notes.join(''),/离开硬条件不是可完整引用的原话文本/);
});
function journeyTask(leg,tripId='synthetic-trip'){return {kind:'transport_leg',legId:leg.id,signature:leg.signature,leg,tripId,conditionRevision:7,target:{fromCity:leg.from,toCity:leg.to,departureDateExact:leg.dateExact,transportMode:leg.mode}};}
const journeyLeg=(extra={})=>({id:'leg-a',signature:'signature-a',source:'user_constraint',from:'呼和浩特',to:'包头',dateExact:'2026-11-20',mode:'高铁或飞机或包车',hardConditions:{groupSize:20},ready:true,problems:[],...extra});
test('R11每task单腿不拼往返，多方式同查并盖leg/signature/trip/revision来源目标',()=>{
 const s=state();s.conditionRevision=7;const j=journeyTask(journeyLeg()),p=resourcePlan('04',s,{journeyTask:j,resourceContext:{tripId:'synthetic-trip',conditionRevision:7}});assert.equal(p.queries.length,1);const q=p.queries[0];assert.match(q.query,/2026-11-20呼和浩特至包头/);assert.match(q.query,/高铁或飞机或包车/);assert.doesNotMatch(q.query,/返程|2026-12-17/);assert.deepEqual(q.resourceTarget,{kind:'transport_leg',legId:j.legId,signature:j.signature,tripId:j.tripId,conditionRevision:7,fromCity:'呼和浩特',toCity:'包头',departureDateExact:'2026-11-20'});assert.ok(q.query.length<=200);
});
test('R11三城与异地返回四腿分批均有查询，不遗漏腿、不默认回原出发地',()=>{
 const {buildJourneyLegs}=require('./journey-legs.cjs'),s={conditionRevision:7,confirmedDestination:true,requirements:{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',returnDate:'2026年11月26日',returnDateExact:'2026-11-26',transportMode:'高铁或飞机或包车'},journeyStops:['包头','大同','北京'].map((city,i)=>({id:'stop-'+i,order:i+1,city,source:'user_constraint'})),journeyReturnIntent:{city:'天津',source:'user_constraint'}};
 let built=buildJourneyLegs(s);s.journeyLegIntents=built.legs.slice(1,-1).map((leg,i)=>({legId:leg.id,from:leg.from,to:leg.to,dateRaw:`2026年11月${22+i*2}日`,dateExact:`2026-11-${22+i*2}`,source:'user_constraint'}));built=buildJourneyLegs(s);assert.equal(built.legs.length,4);const queried=[];
 for(const leg of built.legs){const p=resourcePlan('04',s,{journeyTask:journeyTask(leg)});assert.ok(p.queries.length>=1&&p.queries.length<=2);for(const q of p.queries){assert.ok(q.query.includes(leg.dateExact));assert.ok(q.query.includes(leg.from+'至'+leg.to));assert.equal(q.resourceTarget.legId,leg.id);}queried.push(leg.id);}
 assert.equal(new Set(queried).size,4);assert.equal(built.legs.at(-1).to,'天津');
});
test('R11日期不明确/目标或条件过期不查票，绝不回退成全局单城交通',()=>{
 const s=state();s.conditionRevision=7;
 for(const leg of [journeyLeg({dateExact:null,problems:['date_missing']}),journeyLeg({source:'model'}),journeyLeg({to:'大同'})]){const j=journeyTask(leg);if(leg.to==='大同')j.target.toCity='包头';const p=resourcePlan('04',s,{journeyTask:j});assert.equal(p.queries.length,0);}
 const j=journeyTask(journeyLeg());assert.equal(resourcePlan('04',s,{journeyTask:{...j,conditionRevision:6}}).queries.length,0);assert.equal(resourcePlan('04',s,{journeyTask:j,resourceContext:{tripId:'other-trip',conditionRevision:7}}).queries.length,0);
});
test('R11长硬条件同一leg最多拆两次，城市/实际日期/方式不被挤掉，超出则明确不查',()=>{
 const s=state();s.conditionRevision=7;const leg=journeyLeg({problems:['hard_conditions_too_long'],ready:false,hardConditions:{leg_arrivalAt:'必须在2026年11月20日16点前抵达包头并保留团体出站接驳核实'.repeat(2),leg_departureAt:'必须在2026年11月20日09点前离开呼和浩特并保留校门接送核实'.repeat(2)}}),p=resourcePlan('04',s,{journeyTask:journeyTask(leg)});assert.equal(p.queries.length,2);for(const q of p.queries){assert.ok(q.query.length<=200);assert.match(q.query,/2026-11-20呼和浩特至包头/);assert.match(q.query,/高铁或飞机或包车/);}for(const raw of Object.values(leg.hardConditions))assert.ok(p.queries.some(q=>q.query.includes(raw)));
 leg.hardConditions.leg_arrivalAt='不能删去的完整条件'.repeat(40);assert.equal(resourcePlan('04',s,{journeyTask:journeyTask(leg)}).queries.length,0);
});
test('R11 03与06按本站target city和日期/馆名检索，不混入首城或全局已选馆',()=>{
 const s=state();s.conditionRevision=7;s.selectedSpots=['首站旧已选馆'];s.journeyStops=[{id:'stop-b',city:'大同',source:'user_constraint'}];
 for(const [role,kind]of [['03','city_venues'],['06','city_budget']]){const j={kind,stopId:'stop-b',signature:'stop-b-signature',tripId:'synthetic-trip',conditionRevision:7,target:{city:'大同',startDateExact:'2026-11-22',endDateExact:'2026-11-23',selectedSpots:['大同手工馆']}};const p=resourcePlan(role,s,{journeyTask:j});assert.ok(p.queries.length&&p.queries.length<=2);for(const q of p.queries){assert.equal(q.city,'大同');assert.match(q.query,/大同/);assert.match(q.query,/2026-11-22.*2026-11-23/);assert.doesNotMatch(q.query,/包头|首站旧已选馆|2026-11-20|2026-12-17/);assert.equal(q.resourceTarget.stopId,'stop-b');assert.equal(q.resourceTarget.signature,j.signature);}}
});
test('R11相同查询文字但不同leg来源不能复用，失败回执也只属于原目标',()=>{
 const s=state();s.conditionRevision=7;const [q]=resourcePlan('04',s,{journeyTask:journeyTask(journeyLeg())}).queries;
 assert.equal(pendingQueries([q],[{query:q.query,resourceTarget:{...q.resourceTarget,legId:'other-leg'},ok:true}]).length,1);assert.equal(pendingQueries([q],[{query:q.query,resourceTarget:q.resourceTarget,ok:false}]).length,0);
});
test('R11供应方忽略AbortSignal也受总deadline限制，迟到结果不伪装完成',async()=>{
 const s=state();s.conditionRevision=7;const p=resourcePlan('04',s,{journeyTask:journeyTask(journeyLeg())});const rows=await executeQueries(p.queries,async()=>new Promise(()=>{}),{timeoutMs:10});assert.equal(rows[0].errorCode,'RESOURCE_LOOKUP_TIMEOUT');assert.equal(rows[0].result,undefined);
});
