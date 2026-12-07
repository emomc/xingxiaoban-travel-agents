'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const quality=require('./itinerary-quality.cjs'),guards=require('./guardrails.cjs'),{Store}=require('./core.cjs');
const {renderItineraryHtml,renderItineraryCsv,projectItinerary}=require('./itinerary-display.cjs');
const {prepareNativeExport}=require('./native-export.cjs'),{singleFareBasis}=require('./transport-fare-basis.cjs');
function fixture(){
 const out='https://example.invalid/out',back='https://example.invalid/back',t={ref:'synthetic-roundtrip',total:769,outbound:{train:'D2798',from:'呼和浩特东',to:'西安北',depart:'07:08',arrive:'14:03',price:386,link:out},return:{train:'D2810',from:'西安北',to:'呼和浩特东',depart:'10:05',arrive:'16:38',price:383,link:back}};
 const receipt={receiptId:'synthetic-seat-cards',payload:{ok:true,queryKind:'rail',links:[out,back],markdown:`去程2026-12-20，返程2026-12-27。\n[D2798 呼和浩特东→西安北 12.20 07:08→14:03 总6h55m 二等座 ¥386](${out})\n[D2810 西安北→呼和浩特东 12.27 10:05→16:38 总6h33m 二等座 ¥383](${back})`}};
 const routine={breakfast:'07:00-08:00',lunch:'12:00-13:00',dinner:'18:00-19:00',sleep:'22:00-07:00'};
 const days=Array.from({length:8},(_,i)=>({day:i+1,date:`2026-12-${20+i}`,events:[{name:'早餐',kind:'meal',start:'07:00',end:'08:00'},{name:'午餐',kind:'meal',start:'12:00',end:'13:00'},{name:'晚餐',kind:'meal',start:'18:00',end:'19:00'}]}));
 days[1].events.push({name:'广新园民族村',kind:'activity',start:'09:00',end:'11:00'},{name:'秦始皇帝陵博物院',kind:'activity',start:'14:00',end:'16:00'});
 return {requirements:{departCity:'呼和浩特',destination:'西安',travelDateExact:'2026-12-20',travelDate:'2026年12月20日',tripDays:8,travelTimeIncluded:true,groupSize:15,studyDirection:'动手实践'},selectedSpots:['广新园民族村','秦始皇帝陵博物院','陕西历史博物馆秦汉馆'],recommendedTransport:t,transportOptions:[t],confirmedTransport:{ref:t.ref},dailyPlan:{confirmed:true,routine:{value:routine,confirmed:true,dayOverrides:{}},targets:{defaults:{AM:1,PM:1,EVENING:0},overrides:{}},days:{2:{AM:{status:'confirmed',names:['广新园民族村']},PM:{status:'confirmed',names:['秦始皇帝陵博物院']}},4:{AM:{status:'confirmed',names:['陕西历史博物馆秦汉馆']}}},catalog:[]},artifacts:{'03':{result:{data:{candidates:[{name:'广新园民族村',location:'西安市长安区沣峪',locationReceiptId:'synthetic-address-a'},{name:'秦始皇帝陵博物院',location:'西安市临潼区秦陵北路',locationReceiptId:'synthetic-address-b'}]}}},'04':{transportStage:'before_scenic_counts',resourceReceipts:[receipt],result:{data:{}}},'05':{complete:true,result:{data:{days}}},'06':{result:{data:{items:[],missing:[]}}},'07':{result:{data:{pendingChecks:[],conflicts:[]}}}}};
}
test('西安8天原案例：早餐冲突撤回时刻，途中午餐和返抵晚餐保留意向且不改原作息',()=>{
 const s=fixture(),before=JSON.stringify(s),view=quality.report(s),first=view.days[0],last=view.days[7];
 assert.equal(first.events[0].start,null);assert.match(first.events[0].verification,/07:00—08:00.*交通边界冲突/);
 assert.equal(first.events[1].start,'12:00');assert.match(first.events[1].name,/途中用餐建议/);assert.match(first.events[1].verification,/不代表已订餐/);
 assert.match(last.events[1].name,/途中/);assert.match(last.events[2].name,/返抵后自行安排/);assert.equal(JSON.stringify(s),before);
});
test('无实际供应方抵离日期时不照信模型sourceDates，也不擅自重命名餐休',()=>{
 const s=fixture();s.artifacts['04'].resourceReceipts=[];s.recommendedTransport.sourceDates={outbound:{arrivalDateExact:'2026-12-20'}};
 assert.equal(quality.transportTimeline(s).length,0);assert.equal(quality.report(s).days[0].events[0].name,'早餐');assert.equal(quality.lodgingProposal(s),null);
});
test('临近发车的餐休窗口提示候车建议缓冲，不捏造精确接驳时间或直接提前确认',()=>{
 const s=fixture();s.artifacts['05'].result.data.days[0].events[0]={name:'早餐',kind:'meal',start:'06:00',end:'06:30'};
 const e=quality.report(s).days[0].events[0];assert.equal(e.start,null);assert.match(e.verification,/90分钟.*建议缓冲/);assert.match(e.verification,/不是实际接驳耗时/);
});
test('选定秦汉馆缺排时明确点名并要求补排或取消，不把缺失当0目标留白',()=>{
 const s=fixture(),r=quality.report(s);assert.deepEqual(r.selection.missing,['陕西历史博物馆秦汉馆']);assert.equal(r.selection.ready,false);assert.match(r.selection.issues[0],/补排、改时段.*明确取消/);
});
test('源地址跨区只能提示转场复核，180分钟间隔不当成已核实车程',()=>{
 const r=quality.report(fixture()).transfers[0];assert.equal(r.crossArea,true);assert.equal(r.gapMinutes,180);assert.equal(r.status,'pending');assert.match(r.text,/不等于可用车程/);assert.match(r.text,/不同区县/);
});
test('住宿7晚只作日期建议，房间数和计费晚数不从15人或8天推算',()=>{
 const s=fixture(),before=JSON.stringify(s),p=quality.lodgingProposal(s);assert.equal(p.nights,7);assert.equal(p.checkIn,'2026-12-20');assert.equal(p.checkOut,'2026-12-27');assert.equal(p.confirmed,false);assert.equal(p.roomCount,null);assert.equal(p.confirmedNightCount,null);assert.equal(JSON.stringify(s),before);
});
test('源班次坐席单价明确时核算769元/人和11535元/团，不承诺同价余量或预算达标',t=>{
 const s=fixture(),store=new Store(':memory:','quality-budget-synthetic-secret-000000');t.after(()=>store.db.close());const result={data:{items:[],missing:[]}};
 store.normalizeBudget(s,result);const row=result.data.items.find(x=>x.category==='城际交通');assert.equal(row.referenceOnly,false);assert.equal(row.amount,769);assert.equal(result.data.summary.knownReferenceTotal,769);assert.equal(result.data.summary.knownGroupReferenceTotal,11535);assert.equal(result.data.coverage.complete,false);assert.match(row.verification,/余量|出票/);
});
test('无单位裸价、套餐、起价、优惠与多种金额的席别卡片不能混入人均参考小计',()=>{
 for(const quote of ['D2798 ¥386','D2798 二等座 ¥386 起价','D2798 二等座 ¥386起（参考）','D2798 单人386元起（库存待查）','D2798 二等座 ¥386 往返总价','D2798 二等座 ¥386 限学生','D2798 二等座 ¥386 一等座 ¥500','D2798 二等座 ¥386 全团'])assert.equal(singleFareBasis({serviceCode:'D2798',quote},386),null,quote);
});
test('餐休冲突的已选活动保留名称并撤回时刻，不静默从时间轴删除',()=>{
 const s=fixture();s.artifacts['05'].result.data.days[1].events=[{name:'广新园民族村',kind:'activity',start:'12:00',end:'13:00'}];
 const checked=guards.sanitizeDays(s,s.artifacts['05'].result.data.days.slice(1,2)),e=checked.days[0].events.find(x=>x.name==='广新园民族村');assert.ok(e);assert.equal(e.start,null);assert.match(e.verification,/保留/);
});
test('研学任务明确为系统自主观察建议，不声称供应方有课程或允许拆解采集',()=>{
 const cards=quality.learningCards(fixture());assert.equal(cards.length,3);assert.match(cards[0].question,/动手实践/);assert.match(cards[0].verification,/不代表场馆提供课程/);assert.doesNotMatch(JSON.stringify(cards),/拆解装备|采集岩石|免费课程|已预约/);
});
test('HTML、CSV及Word插件输入同步保留遗漏、预售、抵离日期、7晚建议和研学任务',()=>{
 const s=fixture(),before=JSON.stringify(s),html=renderItineraryHtml(s),csv=renderItineraryCsv(s),word=prepareNativeExport(s,'word').inputs.content;
 for(const out of [html,csv,word]){assert.match(out,/秦汉馆/);assert.match(out,/未排入时间轴/);assert.match(out,/共7晚/);assert.match(out,/15天/);assert.match(out,/2026-12-27/);assert.match(out,/观察记录|小组展示/);}
 assert.match(html,/出发日期：2026-12-20/);assert.match(html,/打开原始页面/);assert.doesNotMatch(html,/>https:\/\/example.invalid\/out<\/a>/);assert.equal(JSON.stringify(s),before);
});
test('质量报告重复计算幂等，投影无内部身份与原始上下文，不重设用户选择',()=>{
 const s=fixture();s.scopeToken='PRIVATE-QUALITY-TOKEN';s.identity={conversationId:'PRIVATE-CONVERSATION'};
 const a=quality.reconcileRoutine(s,s.artifacts['05'].result.data.days);assert.deepEqual(quality.reconcileRoutine(s,a.days).days,a.days);
 const view=projectItinerary(s);assert.doesNotMatch(JSON.stringify(view),/PRIVATE-QUALITY-TOKEN|PRIVATE-CONVERSATION/);assert.deepEqual(s.selectedSpots,fixture().selectedSpots);
});
test('读取确认作息不能调用流程初始化、清空历史日期或重置景点确认',()=>{
 const s=fixture(),before=JSON.stringify(s);delete s.dailyPlan.city;const input=JSON.stringify(s);assert.equal(guards.routineProfile(s,1).value.breakfast,'07:00-08:00');assert.equal(JSON.stringify(s),input);assert.ok(before.includes('confirmed'));
});
test('真实控制层：排程遗漏会停下给短选项，保留全部景点重新排时可重新派发05',t=>{
 const store=new Store(':memory:','quality-repair-synthetic-secret-000000'),identity={tenantId:'test',actorId:'quality',conversationId:'repair'},opened=store.open(identity);t.after(()=>store.db.close());
 const s=fixture(),original=s.artifacts['05'].result.data.days;delete s.artifacts['05'];Object.assign(s.dailyPlan,{city:'西安',tripDays:8});s.run={id:'synthetic-run',message:'测试排程',requestId:'synthetic-start'};s.conditionRevision=0;s.confirmedDestination=true;
 store.save(opened.scope,s,0);const task=store.prepare(opened.scope,'05','quality-route');assert.equal(task.roleId,'05');
 let current=task,reply;
 for(let n=0;n<8&&current.roleId==='05';n++){const request=JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(current.taskId).input).routeRequest;reply=store.record(opened.scope,current.taskId,{role:'05',status:'draft',data:{days:original.filter(d=>d.day>=request.fromDay&&d.day<=request.toDay),conflicts:[]}});current=reply;}
 assert.equal(reply.status,'needs_input');assert.match(reply.replyText,/秦汉馆/);
 const {workflowInteractionOptions}=require('./workflow-interaction.cjs');assert.deepEqual(workflowInteractionOptions(reply).map(x=>x.text),['保留景点重新排时','取消未排入景点','自己修改','保留待核实项，进入下一步','先提问或聊聊']);
 const next=store.begin(identity,'保留景点重新排时','quality-retry',{entryMode:'continue',tripId:store.snapshot(opened.scope).tripId});assert.equal(next.roleId,'05');assert.notEqual(next.taskId,task.taskId);assert.deepEqual(store.snapshot(opened.scope).state.selectedSpots,fixture().selectedSpots);
});
test('路线模型只读查询相邻场馆，最多两组，不附加购票操作',()=>{
 const s=fixture(),{resourcePlan}=require('./resource-queries.cjs');s.confirmedDestination=true;
 const p=resourcePlan('05',s,{routeRequest:{fromDay:1,toDay:8}});assert.equal(p.queries.length,1);assert.equal(p.queries[0].kind,'local_transfer');assert.match(p.queries[0].query,/广新园民族村.*秦始皇帝陵博物院/);assert.ok(p.queries[0].query.length<=200);assert.match(p.notes.join('\n'),/不等于已取得真实车程/);
});
test('已保存的旧费用行读取时升级单坐席口径，原预算和会话不被覆盖',t=>{
 const s=fixture(),store=new Store(':memory:','saved-budget-synthetic-secret-000000000');t.after(()=>store.db.close());const result={data:{items:[],missing:[]}};store.normalizeBudget(s,result);
 const row=result.data.items.find(x=>x.category==='城际交通');row.referenceOnly=true;row.includedInPlan=false;result.data.summary.knownReferenceTotal=null;result.data.summary.knownGroupReferenceTotal=null;s.artifacts['06'].result=result;
 const before=JSON.stringify(s),p=projectItinerary(s),csv=renderItineraryCsv(s),word=prepareNativeExport(s,'word').inputs.content,chat=store.renderFinal(s);
 assert.equal(p.totals.perPerson,'769.00');assert.equal(p.totals.group,'11535.00');for(const out of [csv,word,chat])assert.match(out,/11535/);assert.equal(JSON.stringify(s),before);
});
test('已验证列车上的午餐是途中用餐待核实，不能当成无法避开的活动餐休硬冲突',()=>{
 const s=fixture();s.artifacts['05'].result.data.days[0].events.push({name:'D2798赴西安',kind:'transport',start:'07:08',end:'14:03'});const review=guards.review(s);assert.ok(!review.conflicts.some(x=>x.includes('D2798')&&x.includes('睡眠')));assert.match(review.pendingChecks.join('\n'),/途中用餐/);
});
test('住宿卡片区分已选与候选，已确认房间数不复制到其他酒店，未知字段保持待核实',()=>{
 const s=fixture();s.costSelections={lodging:{source:'user_text',status:'confirmed',names:['合成甲酒店']}};s.costQuantities={lodging:{roomCount:{source:'user_text',status:'confirmed',value:8},nightCount:{source:'user_text',status:'confirmed',value:7}},pending:{}};
 s.artifacts['06'].result.data.items=[{category:'住宿',name:'合成甲酒店',amount:200},{category:'住宿',name:'合成乙酒店',amount:null}];
 const cards=quality.lodgingCards(s);assert.equal(cards[0].selected,true);assert.equal(cards[0].roomCount,8);assert.equal(cards[1].selected,false);assert.equal(cards[1].roomCount,null);assert.equal(cards[1].roomType,'待核实');assert.equal(cards[1].quote,'待报价');assert.match(prepareNativeExport(s,'word').inputs.content,/住宿候选比较/);
});
test('集中展示通用作息时仍保留第一天与其他日期的用户单日例外，Word不把例外省略',t=>{
 const s=fixture(),store=new Store(':memory:','routine-exceptions-synthetic-secret-0000');t.after(()=>store.db.close());
 s.dailyPlan.routine.dayOverrides={1:{dinner:'17:00-18:00'},2:{lunch:'11:30-12:30'}};Object.assign(s.artifacts['05'].result.data.days[0].events[2],{start:'17:00',end:'18:00'});Object.assign(s.artifacts['05'].result.data.days[1].events[1],{start:'11:30',end:'12:30'});
 const before=JSON.stringify(s),chat=store.renderFinal(s),html=renderItineraryHtml(s),word=prepareNativeExport(s,'word').inputs.content;
 for(const out of [chat,html,word]){assert.match(out,/11:30—12:30/);assert.match(out,/17:00—18:00/);}assert.match(chat,/通用作息意向.*晚餐 18:00-19:00/);assert.equal(JSON.stringify(s),before);
});
test('历史已完成行程继续呈现时先拦住漏排，允许直接请求保留景点重排，无需重建行程',t=>{
 const store=new Store(':memory:','saved-repair-synthetic-secret-0000000'),id={tenantId:'test',actorId:'quality',conversationId:'saved-repair'},opened=store.open(id),s=fixture();t.after(()=>store.db.close());s.conditionRevision=0;s.confirmedDestination=true;s.run={id:'saved-run',message:'保存行程',requestId:'saved'};Object.assign(s.dailyPlan,{city:'西安',tripDays:8});store.save(opened.scope,s,0);
 const packet=store.prepare(opened.scope,'08','old-final-view');assert.equal(packet.status,'needs_input');assert.match(packet.replyText,/秦汉馆/);const saved=store.load(opened.scope);saved.state.awaiting=null;store.save(opened.scope,saved.state,saved.revision);
 const next=store.begin(id,'保留景点重新排时','saved-retry',{entryMode:'continue',tripId:store.snapshot(opened.scope).tripId});assert.equal(next.roleId,'05');assert.equal(store.snapshot(opened.scope).tripId,opened.snapshot.tripId);assert.deepEqual(store.snapshot(opened.scope).state.selectedSpots,fixture().selectedSpots);
});
test('原案例复现：目录含西安科技馆简称时，完整已选名不会因未选简称被删除',()=>{
 const s=fixture(),name='长安云·西安科技馆';s.selectedSpots=[name];s.dailyPlan.catalog=[{name},{name:'西安科技馆'}];s.dailyPlan.days={2:{AM:{status:'confirmed',names:[name]}}};
 const checked=guards.sanitizeDays(s,[{day:2,date:'2026-12-21',events:[{name,kind:'activity',start:null,end:null}]}]);
 assert.ok(checked.days[0].events.some(e=>e.name===name));assert.deepEqual(quality.selectionReview(s,checked.days).missing,[]);assert.doesNotMatch(checked.issues.join('；'),/不在该日确认名单/);
});
test('跨批次去重只记录具体场馆，不把前一批简称误算为另一个完整场馆已去过',()=>{
 const s=fixture(),name='长安云·西安科技馆';s.requirements.allowRepeatSites=false;s.selectedSpots=[name];s.dailyPlan.catalog=[{name},{name:'西安科技馆'}];s.dailyPlan.days={3:{AM:{status:'confirmed',names:[name]}}};s.routeProgress={days:[{day:2,events:[{name:'西安科技馆',kind:'activity'}]}]};
 const checked=guards.sanitizeDays(s,[{day:3,date:'2026-12-22',events:[{name,kind:'activity',start:'08:00',end:'12:00'}]}]);assert.ok(checked.days[0].events.some(e=>e.name===name));
 const duplicate=guards.sanitizeDays({...s,routeProgress:{days:[{day:2,events:[{name,kind:'activity'}]}]}},[{day:3,date:'2026-12-22',events:[{name,kind:'activity',start:'08:00',end:'12:00'}]}]);assert.ok(!duplicate.days[0].events.some(e=>e.name===name));assert.match(duplicate.issues.join('；'),/重复/);
});
test('取消吧在只有一处漏排时作用于该景点，数量同步减一且保留其他条件和已选往返',t=>{
 const store=new Store(':memory:','route-cancel-synthetic-secret-000000'),id={tenantId:'test',actorId:'repair',conversationId:'cancel-one'},opened=store.open(id),s=fixture();t.after(()=>store.db.close());
 Object.assign(s,{conditionRevision:0,confirmedDestination:true,awaiting:{kind:'route_repair',missing:['陕西历史博物馆秦汉馆']},run:{id:'cancel-run',message:'已确认景点',requestId:'before-cancel'}});Object.assign(s.dailyPlan,{city:'西安',tripDays:8});s.dailyPlan.requiredSpots=['陕西历史博物馆秦汉馆'];store.save(opened.scope,s,0);
 const before=JSON.stringify([s.requirements,s.recommendedTransport,s.confirmedTransport,s.dailyPlan.routine]),next=store.begin(id,'你帮我取消吧','cancel-one',{entryMode:'continue',tripId:opened.snapshot.tripId}),after=store.snapshot(opened.scope).state;
 assert.equal(next.roleId,'05');assert.deepEqual(after.selectedSpots,['广新园民族村','秦始皇帝陵博物院']);assert.deepEqual(after.dailyPlan.requiredSpots,[]);assert.deepEqual(after.dailyPlan.days[4].AM.names,[]);assert.equal(after.dailyPlan.targets.overrides[4].AM,0);assert.equal(after.dailyPlan.confirmed,true);assert.equal(JSON.stringify([after.requirements,after.recommendedTransport,after.confirmedTransport,after.dailyPlan.routine]),before);assert.equal(after.artifacts['04'].stale,undefined);assert.deepEqual(after.routeRepairChanges[0].names,['陕西历史博物馆秦汉馆']);
});
test('多处漏排时只追问取消范围一次，明确取消未排入景点后不取消已排入景点',t=>{
 const store=new Store(':memory:','route-cancel-many-synthetic-secret-00'),id={tenantId:'test',actorId:'repair',conversationId:'cancel-many'},opened=store.open(id),s=fixture();t.after(()=>store.db.close());
 s.selectedSpots.push('补选实践馆');Object.assign(s,{conditionRevision:0,confirmedDestination:true,awaiting:{kind:'route_repair'},run:{id:'many-run',message:'已确认',requestId:'before-many'}});Object.assign(s.dailyPlan,{city:'西安',tripDays:8});store.save(opened.scope,s,0);
 const reply=store.begin(id,'你帮我取消吧','cancel-many',{entryMode:'continue',tripId:opened.snapshot.tripId});assert.equal(reply.status,'needs_input');assert.match(reply.replyText,/要取消哪一处/);assert.deepEqual(store.snapshot(opened.scope).state.selectedSpots,s.selectedSpots);assert.match(store.reopenPrompt(store.snapshot(opened.scope).state),/其他已选景点保留/);
 const next=store.begin(id,'取消未排入景点','cancel-missing',{entryMode:'continue',tripId:opened.snapshot.tripId});assert.equal(next.roleId,'05');assert.deepEqual(store.snapshot(opened.scope).state.selectedSpots,['广新园民族村','秦始皇帝陵博物院']);
});
test('询问、否定、取消整个行程及混合条件修改不误执行景点删除',()=>{
 const {cancellationIntent}=require('./route-repair.cjs'),s=fixture();s.awaiting={kind:'route_repair'};
 for(const text of ['不要取消吧','你能不能帮我取消吧？','取消行程','取消陕西历史博物馆秦汉馆，人数改成20人','可以取消陕西历史博物馆秦汉馆吗？'])assert.equal(cancellationIntent(s,text),null,text);
 assert.deepEqual(cancellationIntent(s,'帮我取消陕西历史博物馆秦汉馆吧').names,['陕西历史博物馆秦汉馆']);
});
test('重排任务携带上一版实际漏排与未定时原因，不把其他批次重复发送',t=>{
 const store=new Store(':memory:','route-feedback-synthetic-secret-0000'),id={tenantId:'test',actorId:'repair',conversationId:'feedback'},opened=store.open(id),s=fixture();t.after(()=>store.db.close());
 Object.assign(s,{conditionRevision:0,confirmedDestination:true,awaiting:{kind:'route_repair'},run:{id:'feedback-run',message:'已确认',requestId:'before-feedback'}});Object.assign(s.dailyPlan,{city:'西安',tripDays:8});store.save(opened.scope,s,0);
 const next=store.begin(id,'保留景点重新排时','feedback-retry',{entryMode:'continue',tripId:opened.snapshot.tripId}),input=JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(next.taskId).input);
 assert.deepEqual(input.routeRepairContext.missing,['陕西历史博物馆秦汉馆']);assert.ok(input.routeRepairContext.previousDays.every(d=>input.routeRequest.expectedDays.some(x=>x.day===d.day)));assert.match(input.routeRepairContext.note,/完整名称/);assert.match(next.prompt||next.modelPrompt||JSON.stringify(next),/120|建议钟点/);
});
function repairFixture(){
 const s=fixture(),names=['长安云·西安科技馆','西北大学太白校区博物馆','西安九号宇宙航天科普馆','陕西自然博物馆','长安十二时辰主题街区','曲江动物园（探索动物城）'];
 s.requirements.tripDays=5;s.artifacts['04'].resourceReceipts=JSON.parse(JSON.stringify(s.artifacts['04'].resourceReceipts).replaceAll('2026-12-27','2026-12-24').replaceAll('12.27','12.24'));
 s.selectedSpots=names;s.dailyPlan.catalog=names.map((name,i)=>({name,suggestedMinutes:[240,180,240,240,240,180][i]}));s.dailyPlan.catalog.push({name:'西安科技馆',suggestedMinutes:240});s.dailyPlan.days={};
 for(let day=2;day<=4;day++)s.dailyPlan.days[day]={AM:{status:'confirmed',names:[names[(day-2)*2]]},PM:{status:'confirmed',names:[names[(day-2)*2+1]]}};
 Object.assign(s.dailyPlan,{city:'西安',tripDays:5});s.artifacts['05'].result.data.days=s.artifacts['05'].result.data.days.slice(0,5).map(d=>({...d,events:d.events.filter(e=>['meal','rest','sleep'].includes(e.kind))}));
 for(let day=2;day<=4;day++)for(const [period,slot]of Object.entries(s.dailyPlan.days[day]))if(day!==2||period!=='AM')s.artifacts['05'].result.data.days[day-1].events.push({name:slot.names[0],kind:'activity',start:null,end:null});
 Object.assign(s,{confirmedDestination:true,conditionRevision:0,awaiting:{kind:'route_repair',missing:[names[0]]},run:{id:'repair-run',message:'保留景点重新排时',requestId:'before-repair'}});return s;
}
test('旧失败行程点重排直接恢复六处建议钟点，不再生成05重复空转任务',t=>{
 const store=new Store(':memory:','confirmed-repair-synthetic-secret-00'),id={tenantId:'test',actorId:'repair',conversationId:'rebuild'},opened=store.open(id),s=repairFixture();t.after(()=>store.db.close());store.save(opened.scope,s,0);
 const unchanged=JSON.stringify([s.requirements,s.recommendedTransport,s.confirmedTransport,s.dailyPlan.routine,s.selectedSpots]),next=store.begin(id,'保留景点重新排时','rebuild-old',{entryMode:'continue',tripId:opened.snapshot.tripId}),after=store.snapshot(opened.scope).state;
 assert.equal(next.roleId,'06');assert.equal(store.db.prepare("SELECT count(*) AS n FROM tasks WHERE role='05'").get().n,0);assert.equal(quality.selectionReview(after).ready,true);assert.equal(after.artifacts['05'].result.data.generationMethod,'confirmed_selection_schedule');assert.equal(after.artifacts['05'].result.data.days.length,5);
 const days=after.artifacts['05'].result.data.days;assert.equal(days[1].events.find(e=>e.name===s.selectedSpots[0]).start,'08:00');assert.equal(days[1].events.find(e=>e.name===s.selectedSpots[1]).end,'16:00');for(const d of [days[0],days[4]])assert.ok(d.events.every(e=>['meal','rest','sleep','transport','traffic'].includes(e.kind)));
 assert.equal(JSON.stringify([after.requirements,after.recommendedTransport,after.confirmedTransport,after.dailyPlan.routine,after.selectedSpots]),unchanged);assert.match(JSON.stringify(days),/场馆开放、预约和费用政策仍需核实/);
});
test('两项合计时长加规划缓冲超过窗口时，给出具体失败和可执行的取消选项',t=>{
 const store=new Store(':memory:','confirmed-shortfall-synthetic-secret'),id={tenantId:'test',actorId:'repair',conversationId:'rebuild-short'},opened=store.open(id),s=repairFixture();t.after(()=>store.db.close());
 s.dailyPlan.days[2].AM.names.push(s.selectedSpots[1]);s.dailyPlan.days[2].PM.names=[];s.dailyPlan.targets.overrides={2:{AM:2,PM:0}};store.save(opened.scope,s,0);
 const next=store.begin(id,'保留景点重新排时','rebuild-shortfall',{entryMode:'continue',tripId:opened.snapshot.tripId});assert.equal(next.status,'needs_input');assert.match(next.replyText,/连续时段不足/);assert.ok(require('./workflow-interaction.cjs').workflowInteractionOptions(next).some(x=>x.text==='取消无法安排的景点'));
 const pending=store.snapshot(opened.scope).state;assert.deepEqual(pending.awaiting.unresolved,[s.selectedSpots[1]]);assert.deepEqual(require('./route-repair.cjs').cancellationIntent(pending,'取消无法安排的景点').names,[s.selectedSpots[1]]);assert.equal(pending.selectedSpots.length,6);
});
test('重排避开单日午休，不把不连续的空闲分钟拼成一场连续参观',()=>{
 const s=repairFixture();s.dailyPlan.routine.dayOverrides={2:{nap:'14:00-15:00'}};s.dailyPlan.catalog.find(x=>x.name===s.selectedSpots[1]).suggestedMinutes=180;
 const draft=require('./route-repair.cjs').rebuildConfirmedDraft(s),event=draft.days[1].events.find(e=>e.name===s.selectedSpots[1]);assert.equal(event.start,'15:00');assert.equal(event.end,'18:00');assert.equal(draft.unresolved.length,0);
 s.dailyPlan.catalog.find(x=>x.name===s.selectedSpots[1]).suggestedMinutes=240;const blocked=require('./route-repair.cjs').rebuildConfirmedDraft(s);assert.ok(blocked.unresolved.includes(s.selectedSpots[1]));assert.equal(blocked.days[1].events.find(e=>e.name===s.selectedSpots[1]).start,null);
});
test('缺参观时长或含固定场次时不凭空补钟点，保留原有模型修复路径',()=>{
 const repair=require('./route-repair.cjs'),s=repairFixture();s.dailyPlan.catalog.find(x=>x.name===s.selectedSpots[0]).suggestedMinutes=null;assert.equal(repair.rebuildConfirmedDraft(s).supported,false);
 const fixed=repairFixture();fixed.fixedSessions=[{venue:s.selectedSpots[0],required:true}];assert.equal(repair.rebuildConfirmedDraft(fixed).supported,false);
});
function openingRepairFixture(){
 const s=repairFixture(),names=s.selectedSpots,hours=['09:30-17:30','09:00-17:00','10:00-22:00'],indexes=[0,2,4],links=indexes.map(i=>'https://example.invalid/repair-venue-'+i);
 s.artifacts['03'].resourceReceipts=[{receiptId:'synthetic-repair-openings',payload:{ok:true,queryKind:'attractions',links,markdown:indexes.map((i,j)=>`[${names[i]}](${links[j]})\n开放时间：${hours[j]}\n团体需预约`).join('\n\n')}}];return s;
}
test('真实时间冲突先提出150、180、120分钟调整，确认后才采用且再次重排不重复确认',t=>{
 const store=new Store(':memory:','openings-proposal-synthetic-secret00'),id={tenantId:'test',actorId:'repair',conversationId:'opening-proposal'},opened=store.open(id),s=openingRepairFixture();t.after(()=>store.db.close());store.save(opened.scope,s,0);
 const original=JSON.stringify(s.artifacts['05'].result.data.days),first=store.begin(id,'保留景点重新排时','opening-repair',{entryMode:'continue',tripId:opened.snapshot.tripId}),pending=store.snapshot(opened.scope).state;
 assert.equal(pending.awaiting.kind,'route_repair_proposal');assert.deepEqual(pending.routeRepairProposal.adjustments.map(x=>x.suggestedMinutes),[150,180,120]);assert.equal(JSON.stringify(pending.artifacts['05'].result.data.days),original);assert.ok(require('./workflow-interaction.cjs').workflowInteractionOptions(first).some(x=>x.text==='取消需要缩短的景点'));
 const next=store.begin(id,'使用调整后的参观时长','opening-accept',{entryMode:'continue',tripId:opened.snapshot.tripId}),after=store.snapshot(opened.scope).state;assert.equal(next.roleId,'06');assert.equal(quality.selectionReview(after).ready,true);assert.equal(after.dailyPlan.days[2].AM.visitMinutes[s.selectedSpots[0]].minutes,150);assert.equal(after.dailyPlan.catalog.find(x=>x.name===s.selectedSpots[0]).suggestedMinutes,240);
 const third=store.begin(id,'保留景点重新排时','opening-retry-again',{entryMode:'continue',tripId:opened.snapshot.tripId});assert.equal(third.roleId,'06');assert.equal(store.snapshot(opened.scope).state.routeRepairProposal,null);
});
test('调整建议里的取消选项直接取消对应三处并继续，其他三处、餐休和交通保留',t=>{
 const store=new Store(':memory:','openings-cancel-synthetic-secret000'),id={tenantId:'test',actorId:'repair',conversationId:'opening-cancel'},opened=store.open(id),s=openingRepairFixture();t.after(()=>store.db.close());store.save(opened.scope,s,0);
 store.begin(id,'保留景点重新排时','opening-before-cancel',{entryMode:'continue',tripId:opened.snapshot.tripId});const next=store.begin(id,'取消需要缩短的景点','opening-cancel',{entryMode:'continue',tripId:opened.snapshot.tripId}),after=store.snapshot(opened.scope).state;
 assert.equal(next.roleId,'06');assert.deepEqual(after.selectedSpots,[s.selectedSpots[1],s.selectedSpots[3],s.selectedSpots[5]]);for(const day of [2,3,4])assert.equal(after.dailyPlan.targets.overrides[day].AM,0);assert.equal(quality.selectionReview(after).ready,true);assert.deepEqual(after.recommendedTransport,s.recommendedTransport);assert.deepEqual(after.dailyPlan.routine,s.dailyPlan.routine);
});
test('建议待确认期间日期变化会重新提出当前方案，旧确认不覆盖新条件',t=>{
 const store=new Store(':memory:','openings-stale-synthetic-secret0000'),id={tenantId:'test',actorId:'repair',conversationId:'opening-stale'},opened=store.open(id),s=openingRepairFixture();t.after(()=>store.db.close());store.save(opened.scope,s,0);store.begin(id,'保留景点重新排时','opening-stale-before',{entryMode:'continue',tripId:opened.snapshot.tripId});
 const row=store.load(opened.scope);row.state.requirements.preference=['安静参观'];store.save(opened.scope,row.state,row.revision);const next=store.begin(id,'使用调整后的参观时长','opening-stale-accept',{entryMode:'continue',tripId:opened.snapshot.tripId}),after=store.snapshot(opened.scope).state;
 assert.equal(next.status,'needs_input');assert.equal(after.awaiting.kind,'route_repair_proposal');assert.equal(after.dailyPlan.days[2].AM.visitMinutes,undefined);assert.deepEqual(after.requirements.preference,['安静参观']);
});
test('重排前有效的场馆政策回执继续校验新钟点，不因路线签名变化漏掉周一闭馆',()=>{
 const s=openingRepairFixture(),receipt=s.artifacts['03'].resourceReceipts[0];receipt.payload.markdown=receipt.payload.markdown.replace('开放时间：09:30-17:30','开放时间：09:30-17:30\n每周一闭馆');s.artifacts['03'].resourceReceipts=[];const feas=require('./feasibility-evidence.cjs');s.feasibility={signature:feas.signature(s),policyReceipts:[receipt]};
 const draft=require('./route-repair.cjs').rebuildConfirmedDraft(s);assert.ok(draft.unresolved.includes(s.selectedSpots[0]));assert.match(draft.issues.join('；'),/常规闭馆规则冲突/);assert.equal(draft.days[1].events.find(e=>e.name===s.selectedSpots[0]).start,null);
});
module.exports={fixture};
