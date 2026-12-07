'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Store} = require('./core.cjs');
const secret='test-only-secret-not-used-for-production-00000000';
const identity=(conversationId='test-a',actorId='test-user')=>({tenantId:'353067',actorId,conversationId});
const response=(role,data={},reply='合成回包：仅测试状态交接')=>JSON.stringify({role,status:'draft',data:role==='05'&&!Object.keys(data).length?{days:[{day:1,events:[],note:'合成测试第1天，活动待安排'},{day:2,events:[],note:'合成测试第2天，活动待安排'}]}:data,questions:[],reply});
function fixture(){ return new Store(':memory:',secret); }
const message='20名师生2026-11-14从呼和浩特去包头，两天包含往返，人均500元，11月15日18点前返校，方向文化研学；已选择包头博物馆和北方兵器城。请直接生成讨论草案。';
const normalized={requirementsPatch:{departCity:'呼和浩特',destination:'包头',travelDate:'2026-11-14',travelDateExact:'2026-11-14',tripDays:2,travelTimeIncluded:true,groupSize:20,budget:'人均500元',budgetLimit:500,budgetBasis:'per_person',returnBy:'11月15日18点前返校',studyDirection:'文化研学'},selection:{spots:['包头博物馆','北方兵器城']}};

test('不同用户、不同会话必须隔离；空身份拒绝',()=>{
 const s=fixture(), a=s.open(identity()), b=s.open(identity('test-b'));
 assert.notEqual(a.scope,b.scope);
 assert.throws(()=>s.authorize(identity('test-b'),a.scopeToken),e=>e.code==='SCOPE_MISMATCH');
 assert.throws(()=>s.authorize(identity('test-a','another-user'),a.scopeToken),e=>e.code==='SCOPE_MISMATCH');
 assert.throws(()=>s.open(identity('')),e=>e.code==='IDENTITY_REQUIRED');
 assert.equal(s.authorize(identity(),a.scopeToken),a.scope);s.db.close();
});
test('用户消息重试不重复；同一编号不能对应其他消息',()=>{
 const s=fixture();const a=s.begin(identity(),message,'m1'),b=s.begin(identity(),message,'m1');
 assert.equal(a.taskId,b.taskId);const scope=s.authorize(identity(),a.scopeToken);
 assert.equal(s.history(scope).messages.length,1);
 assert.throws(()=>s.begin(identity(),'不同内容','m1'),e=>e.code==='MESSAGE_ID_CONFLICT');
 assert.throws(()=>s.append(scope,'user','不同内容','m1'),e=>e.code==='MESSAGE_ID_CONFLICT');s.db.close();
});
test('八角色状态交接保留城市、人数、预算、选馆及月日返校；不等于真实模型验收',()=>{
 const s=fixture();let packet=s.begin(identity(),message,'chain');const scope=s.authorize(identity(),packet.scopeToken),ids=[];
 for(let n=1;n<=8;n++){
   const id=String(n).padStart(2,'0');ids.push(packet.taskId);assert.equal(packet.roleId,id);
   packet=s.record(scope,packet.taskId,response(id,n===1?normalized:{},n===8?'测试行程草案':'合成状态回包'));
 }
 assert.equal(packet.done,true);assert.equal(packet.status,'draft');
 const state=s.snapshot(scope).state;assert.equal(state.requirements.groupSize,20);assert.equal(state.requirements.destination,'包头');assert.equal(state.requirements.returnBy,'11月15日18点前返校');
 assert.deepEqual(state.selectedSpots,['包头博物馆','北方兵器城']);assert.equal(Object.keys(state.artifacts).length,8);
 assert.equal(s.db.prepare('SELECT count(*) AS n FROM tasks WHERE status=?').get('completed').n,8);
 assert.match(packet.replyText,/讨论草案/);s.db.close();
});
test('更改条件后的旧角色回包拒绝，历史版本不会覆盖',()=>{
 const s=fixture(),a=s.begin(identity(),message,'old'),scope=s.authorize(identity(),a.scopeToken);
 const newer=s.begin(identity(),'人数改成18人','new');
 assert.throws(()=>s.record(scope,a.taskId,response('01',normalized)),e=>e.code==='STALE_TASK');
 assert.equal(s.snapshot(scope).state.run.requestId,'new');assert.notEqual(a.taskId,newer.taskId);s.db.close();
});
test('乐观并发更新只允许一个旧版本写成功',()=>{
 const s=fixture(),a=s.open(identity());s.patch(a.scope,{groupSize:20},0);
 assert.throws(()=>s.patch(a.scope,{groupSize:12},0),e=>e.code==='REVISION_CONFLICT');
 assert.equal(s.snapshot(a.scope).state.requirements.groupSize,20);s.db.close();
});
test('角色错误、损坏JSON均不写入；正确角色可以重试',()=>{
 const s=fixture(),a=s.begin(identity(),message,'x'),scope=s.authorize(identity(),a.scopeToken);
 assert.throws(()=>s.record(scope,a.taskId,'not json'),e=>e.code==='MODEL_JSON_INVALID');
 assert.throws(()=>s.record(scope,a.taskId,response('08')),e=>e.code==='ROLE_MISMATCH');
 assert.equal(Object.keys(s.snapshot(scope).state.artifacts).length,0);
 const b=s.record(scope,a.taskId,response('01',normalized));assert.equal(b.roleId,'02');s.db.close();
});
test('目的地和场馆必须由用户确认，模型候选不能自动确认',()=>{
 const s=fixture();let a=s.begin(identity(),'周末从呼和浩特出发，两天包含往返，文化研学，目的地未定','u1');const scope=s.authorize(identity(),a.scopeToken);
 a=s.record(scope,a.taskId,response('01',{requirementsPatch:{departCity:'呼和浩特',travelDate:'周末',tripDays:2,travelTimeIncluded:true,studyDirection:'文化研学',destinationUndecided:true}}));
 a=s.record(scope,a.taskId,response('02',{candidates:[{city:'包头',studyAngle:'文化比较'},{city:'大同',studyAngle:'历史比较'}]}));
 assert.equal(a.roleId,'02');a=s.record(scope,a.taskId,response('02',{candidates:[{city:'包头',studyAngle:'团体组织便利'}]}));
 assert.equal(a.awaitingUser,true);assert.equal(s.snapshot(scope).state.confirmedDestination,false);
 a=s.begin(identity(),'1','u2');a=s.record(scope,a.taskId,response('01',{selection:{destination:'包头'}}));
 assert.equal(s.snapshot(scope).state.requirements.destination,'包头');assert.equal(s.snapshot(scope).state.confirmedDestination,true);s.db.close();
});
test('研学不是城市；人数和往返字段不接受错误类型',()=>{
 const s=fixture(),a=s.open(identity());s.patch(a.scope,{destination:'研学',groupSize:'二十',travelTimeIncluded:'包含'},0);
 const r=s.snapshot(a.scope).state.requirements;assert.equal(r.destination,undefined);assert.equal(r.groupSize,undefined);assert.equal(r.travelTimeIncluded,undefined);s.db.close();
});
test('查询凭据绑定实际任务；过期任务不能继续查询',()=>{
 const s=fixture();let a=s.begin(identity(),message,'resources');const scope=s.authorize(identity(),a.scopeToken);
 a=s.record(scope,a.taskId,response('01',normalized));a=s.record(scope,a.taskId,response('02'));
 const match=/taskContext：([^。\s]+)/.exec(a.prompt);assert.ok(match);
 assert.equal(s.resourceTask(match[1]).role,'03');
 const receipt=s.resourceReceipt(match[1],'合成资源查询',{ok:true,links:['https://example.invalid/test-only']});assert.ok(receipt);
 a=s.record(scope,a.taskId,response('03'));
 assert.equal(s.snapshot(scope).state.artifacts['03'].resourceReceipts.length,1);
 assert.throws(()=>s.resourceTask(match[1]),e=>e.code==='STALE_TASK');
 assert.match(a.prompt,/authoritativeResourceReceipts/);s.db.close();
});
test('相同角色回包重试不重发后续任务、不重复记回复',()=>{
 const s=fixture(),a=s.begin(identity(),message,'retry'),scope=s.authorize(identity(),a.scopeToken);
 const out=response('01',normalized),b=s.record(scope,a.taskId,out),c=s.record(scope,a.taskId,out);
 assert.equal(b.taskId,c.taskId);assert.equal(s.history(scope).messages.length,1);s.db.close();
});

test('明确年月日范围提取出发日期；改成周末清除旧精确日期',()=>{
 const s=fixture(),a=s.open(identity());
 s.patch(a.scope,{travelDate:'2026年11月14日至15日'},0);
 assert.equal(s.snapshot(a.scope).state.requirements.travelDateExact,'2026-11-14');
 s.patch(a.scope,{travelDate:'下个月某个周末'},1);
 assert.equal(s.snapshot(a.scope).state.requirements.travelDateExact,undefined);
 s.patch(a.scope,{travelDate:'2026年2月30日'},2);
 assert.equal(s.snapshot(a.scope).state.requirements.travelDateExact,undefined);s.db.close();
});

test('预算改成未定金额后不沿用旧上限和人均口径',()=>{
 const s=fixture(),a=s.open(identity());
 s.patch(a.scope,{budget:'人均不超过500元',budgetLimit:500,budgetBasis:'per_person'},0);
 s.patch(a.scope,{budget:'预算还没定'},1);
 const r=s.snapshot(a.scope).state.requirements;
 assert.equal(r.budget,'预算还没定');assert.equal(r.budgetLimit,undefined);assert.equal(r.budgetBasis,undefined);s.db.close();
});

test('资源角色损坏模型回包有界重试，不写入假资源或推进角色',()=>{
 const s=fixture();let a=s.begin(identity(),message,'bounded-retry');const scope=s.authorize(identity(),a.scopeToken);
 a=s.record(scope,a.taskId,response('01',normalized));a=s.record(scope,a.taskId,response('02'));
 let r=s.retryTask(scope,a.taskId);assert.equal(r.roleId,'03');assert.equal(r.status,'retry_task');
 r=s.retryTask(scope,a.taskId);assert.equal(r.retryAttempt,2);
 r=s.retryTask(scope,a.taskId);assert.equal(r.done,true);assert.equal(r.status,'model_output_error');
 assert.equal(s.snapshot(scope).state.artifacts['03'],undefined);s.db.close();
});

test('路线和预算沿用同一套有来源的交通，拒绝混用候选班次',()=>{
 const s=fixture();let p=s.begin(identity(),message,'transport-consistency');const scope=s.authorize(identity(),p.scopeToken);
 p=s.record(scope,p.taskId,response('01',normalized));p=s.record(scope,p.taskId,response('02'));p=s.record(scope,p.taskId,response('03'));
 const links=['https://example.invalid/high-out','https://example.invalid/high-back','https://example.invalid/slow-out','https://example.invalid/slow-back'];
 s.resourceReceipt(s.resourceContext(p.taskId),'合成交通查询，仅用于测试',{ok:true,links,markdown:`[G1 呼和浩特→包头 单人48.5元](${links[0]})\n[G2 包头→呼和浩特 单人45.5元](${links[1]})\n[K1 呼和浩特→包头 单人24.5元](${links[2]})\n[K2 包头→呼和浩特 单人24.5元](${links[3]})`});
 const leg=(train,price,link)=>({train,price,link,from:train.endsWith('1')?'呼和浩特':'包头',to:train.endsWith('1')?'包头':'呼和浩特'});
 p=s.record(scope,p.taskId,response('04',{options:[{name:'高铁方案',outbound:leg('G1',48.5,links[0]),return:leg('G2',45.5,links[1])},{name:'普速方案',outbound:leg('K1',24.5,links[2]),return:leg('K2',24.5,links[3])}]}));
 assert.equal(s.snapshot(scope).state.recommendedTransport.total,49);
 assert.throws(()=>s.record(scope,p.taskId,response('05',{days:[{day:1,events:[{name:'乘G1出发'}]}]})),e=>e.code==='MODEL_SCHEMA_INVALID');
 p=s.record(scope,p.taskId,response('05',{days:[{day:1,events:[{name:'乘K1出发'}]},{day:2,events:[{name:'乘K2返程'}]}]}));
 p=s.record(scope,p.taskId,response('06',{items:[{category:'交通',amount:94,basis:'per_person',quantity:20},{category:'活动',amount:10,basis:'per_person',quantity:20}]}));
 const budget=s.snapshot(scope).state.artifacts['06'].result.data;
 assert.equal(budget.items[0].amount,49);assert.equal(budget.items[1].amount,null);assert.equal(budget.summary.knownReferenceTotal,49);assert.ok(budget.items.some(x=>x.category==='住宿'&&x.amount===null));
 p=s.record(scope,p.taskId,response('07'));p=s.record(scope,p.taskId,response('08',{},'模型误写G1和104元，不应覆盖总控结构化结果'));
 assert.match(p.replyText,/K1/);assert.doesNotMatch(p.replyText,/G1|104元/);assert.match(p.replyText,/49元\/人/);s.db.close();
});

test('同一会话重新选城市清除旧目的地；明确结束保留条件',()=>{
 const s=fixture(),a=s.open(identity());s.patch(a.scope,{destination:'包头'},0);
 s.patch(a.scope,{destinationUndecided:true},1);assert.equal(s.snapshot(a.scope).state.requirements.destination,undefined);
 s.patch(a.scope,{groupSize:20},2);const p=s.begin(identity(),'结束','close');
 assert.equal(p.finished,true);assert.equal(p.status,'closed');assert.equal(s.snapshot(a.scope).state.requirements.groupSize,20);s.db.close();
});

test('交通兼容departure和time字段；没有来源时不接受路线车次或预算',()=>{
 const s=fixture(),state={requirements:{departCity:'呼和浩特',destination:'包头'},recommendedTransport:null};
 const links=['https://example.invalid/a','https://example.invalid/b'];
 s.chooseTransport(state,{data:{options:[{name:'普速',departure:{train:'K1',from:'呼和浩特',to:'包头',time:'11.14 09:30-11:10',price:'24.5',link:links[0]},return:{train:'K2',from:'包头',to:'呼和浩特',time:'11.15 14:55-16:54',price:24.5,link:links[1]}}]}},[{payload:{ok:true,links,markdown:`[K1 呼和浩特→包头 09:30-11:10 24.5元](${links[0]})\n[K2 包头→呼和浩特 14:55-16:54 24.5元](${links[1]})`}}]);
 assert.equal(state.recommendedTransport.total,49);assert.equal(state.recommendedTransport.outbound.depart,'09:30');assert.equal(state.recommendedTransport.return.arrive,'16:54');
 state.requirements.transportMode='飞机';
 s.chooseTransport(state,{data:{options:[{name:'普速',outbound:{train:'K1',price:24.5,link:links[0]},return:{train:'K2',price:24.5,link:links[1]}}]}},[{payload:{ok:true,links}}]);
 assert.equal(state.recommendedTransport,null);
 const budget={data:{items:[{category:'交通',amount:70,basis:'per_person'}]}};s.normalizeBudget(state,budget);assert.equal(budget.data.items[0].amount,null);
 let p=s.begin(identity(),message,'no-transport');const scope=s.authorize(identity(),p.scopeToken);
 p=s.record(scope,p.taskId,response('01',normalized));p=s.record(scope,p.taskId,response('02'));p=s.record(scope,p.taskId,response('03'));p=s.record(scope,p.taskId,response('04'));
 assert.throws(()=>s.record(scope,p.taskId,response('05',{days:[{day:1,events:[{name:'乘K1出发'}]}]})),e=>e.code==='MODEL_SCHEMA_INVALID');s.db.close();
});
test('模型多条交通费用不能绕过来源重复计入；人均单价不乘模型随意填的人数',()=>{
 const s=fixture(),state={requirements:{departCity:'呼和浩特',destination:'包头'},artifacts:{},recommendedTransport:null},links=['https://example.invalid/budget-source-out','https://example.invalid/budget-source-back'];
 // A marker named "validated" is not transport evidence. Supply the actual
 // synthetic entries so this case continues testing duplicate fee rejection.
 const receipts=[{receiptId:'budget-source-synthetic',payload:{ok:true,links,markdown:`[K1 呼和浩特→包头 单人24.5元](${links[0]})\n[K2 包头→呼和浩特 单人24.5元](${links[1]})`}}];
 s.chooseTransport(state,{data:{options:[{outbound:{train:'K1',from:'呼和浩特',to:'包头',price:24.5,link:links[0]},return:{train:'K2',from:'包头',to:'呼和浩特',price:24.5,link:links[1]}}]}},receipts);
 const result={data:{items:[{category:'交通',amount:94,basis:'per_person'},{category:'火车',amount:999,basis:'per_person'},{category:'机票',amount:888,basis:'per_person',quantityIsUnitCount:true,quantity:20}]}};
 s.normalizeBudget(state,result,receipts);assert.equal(result.data.items.filter(x=>typeof x.amount==='number').length,1);assert.equal(result.data.summary.knownReferenceTotal,49);s.db.close();
});

test('汇总保留复核item/detail字段，并显示基础时间重叠',()=>{
 const s=fixture();const state={requirements:{},artifacts:{'05':{result:{data:{days:[{day:'11月14日',events:[{name:'参观',start:'16:00',end:'18:30'},{name:'晚餐',start:'18:00',end:'19:00'}]}]}}},'07':{result:{data:{pendingChecks:[{item:'团体余票',detail:'16人余票未核实'}]}}}}};
 const out=s.renderFinal(state);assert.match(out,/参观.*晚餐.*时间重叠/);assert.match(out,/16人余票未核实/);assert.doesNotMatch(out,/第11月14日天/);s.db.close();
});

test('明确日期的星期由代码计算，复核中的错误星期不能当成闭馆结论',()=>{
 const s=fixture(),r={travelDateExact:'2026-11-14',tripDays:2};
 assert.deepEqual(s.dateCalendar(r).map(x=>x.weekday),['六','日']);
 const out=s.renderFinal({requirements:r,artifacts:{'07':{result:{data:{conflicts:[{desc:'11月15日周一包头博物馆闭馆，已调整'}]}}}}});
 assert.match(out,/2026-11-15是周日/);assert.doesNotMatch(out,/周一包头博物馆闭馆/);s.db.close();
});

test('有旧资源记录的会话结束时不再重复发送资源链接',()=>{
 const s=fixture();let p=s.begin(identity(),message,'close-with-links');const scope=s.authorize(identity(),p.scopeToken);
 p=s.record(scope,p.taskId,response('01',normalized));p=s.record(scope,p.taskId,response('02'));
 s.resourceReceipt(s.resourceContext(p.taskId),'仅用于回归验收',{ok:true,links:['https://example.invalid/retained-history']});
 p=s.record(scope,p.taskId,response('03'));
 p=s.begin(identity(),'结束','close-no-links');
 assert.equal(p.finished,true);assert.deepEqual(p.links,[]);assert.doesNotMatch(p.replyText,/资源|https?:/);
 assert.equal(s.snapshot(scope).state.artifacts['03'].resourceReceipts[0].payload.links.length,1);s.db.close();
});
test('最终来源优先保留已选去返程入口和住宿餐饮，不被其他方案链接挤掉；追问不附加链接',()=>{
 const s=fixture(),state={recommendedTransport:{outbound:{link:'https://example.invalid/chosen-out'},return:{link:'https://example.invalid/chosen-back'}},artifacts:{'03':{result:{data:{candidates:[]}},resourceReceipts:[{payload:{ok:true,links:['https://example.invalid/venue']}}]},'04':{resourceReceipts:[{payload:{ok:true,links:Array.from({length:12},(_,i)=>'https://example.invalid/other-'+i)}}]},'06':{resourceReceipts:[{payload:{ok:true,queryKind:'lodging',links:['https://example.invalid/hotel']}},{payload:{ok:true,queryKind:'dining',links:['https://example.invalid/dining']}}]}}};
 const links=s.sourceLinks(state);assert.deepEqual(links.slice(0,2).map(x=>x.url),['https://example.invalid/chosen-out','https://example.invalid/chosen-back']);assert.ok(links.some(x=>x.label==='住宿候选'));assert.ok(links.some(x=>x.label==='餐饮候选'));assert.ok(!links.some(x=>x.url.includes('other-')));
 const opened=s.open(identity('links-ui'));s.save(opened.scope,{...opened.snapshot.state,...state},0);assert.deepEqual(s.envelope(opened.scope,{done:true,status:'needs_input',awaitingUser:true}).links,[]);assert.deepEqual(s.envelope(opened.scope,{done:true,status:'snapshot'}).links,[]);s.db.close();
});

test('复现同一会话17人测试行程结束后泛化开场：只追问，不带入任何旧条件',()=>{
 const s=fixture();let p=s.begin(identity(),message.replace('20名','17名').replace('人均500元','人均450元'),'seed-17');const scope=s.authorize(identity(),p.scopeToken);
 const data=JSON.parse(JSON.stringify(normalized));data.requirementsPatch.groupSize=17;data.requirementsPatch.budget='人均450元';data.requirementsPatch.budgetLimit=450;
 for(let n=1;n<=8;n++)p=s.record(scope,p.taskId,response(String(n).padStart(2,'0'),n===1?data:{}));
 const oldTrip=p.tripId;s.begin(identity(),'结束','end-17');
 p=s.begin(identity(),'我们想组织一次师生研学','generic-new');
 assert.equal(p.status,'needs_input');assert.equal(p.done,true);assert.equal(p.taskId,'');assert.notEqual(p.tripId,oldTrip);
 const state=s.snapshot(scope).state;assert.deepEqual(state.requirements,{});assert.deepEqual(state.selectedSpots,[]);assert.deepEqual(state.artifacts,{});assert.deepEqual(p.links,[]);
 assert.match(p.replyText,/哪个城市.*\n.*几天/);assert.doesNotMatch(p.replyText,/包头|呼和浩特|17|450|2026|K655/);
 const archived=JSON.parse(s.db.prepare('SELECT state FROM trip_archives WHERE trip_id=?').get(oldTrip).state);assert.equal(archived.requirements.groupSize,17);
 const repeated=s.begin(identity(),'我们想组织一次师生研学','generic-new');assert.equal(repeated.tripId,p.tripId);s.db.close();
});

test('旧行程进行中普通规划开场原位恢复，明确重新开始才收集新需求',()=>{
 const s=fixture();let p=s.begin(identity(),message,'active-seed');const scope=s.authorize(identity(),p.scopeToken);
 p=s.record(scope,p.taskId,response('01',normalized));const oldTrip=p.tripId;
 const before=s.snapshot(scope);p=s.begin(identity(),'我们想组织一次师生研学','resume-generic',{entryMode:'continue',tripId:oldTrip});assert.equal(p.tripId,oldTrip);assert.deepEqual(s.snapshot(scope),before);
 p=s.begin(identity(),'重新开始一次师生研学','start-over',{entryMode:'continue',tripId:oldTrip});
 assert.equal(p.status,'needs_input');assert.deepEqual(s.snapshot(scope).state.requirements,{});
 const next=s.begin(identity(),'从北京出发，周末玩两天包含往返，历史文化方向','first-details',{entryMode:'continue',tripId:p.tripId});
 assert.equal(next.roleId,'01');const input=JSON.parse(s.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(next.taskId).input);assert.equal(input.requirements.departCity,'北京');assert.equal(input.requirements.destination,undefined);assert.equal(input.requirements.groupSize,undefined);assert.equal(input.requirements.budget,undefined);
 const after=s.record(scope,next.taskId,response('01',{requirementsPatch:{departCity:'北京',travelDate:'周末',tripDays:2,travelTimeIncluded:true,studyDirection:'历史文化'}}));
 assert.equal(after.roleId,'02');const r=s.snapshot(scope).state.requirements;assert.equal(r.departCity,'北京');assert.equal(r.destination,undefined);assert.equal(r.groupSize,undefined);assert.equal(r.budget,undefined);s.db.close();
});

test('新工作流默认新建，明确继续才沿用；继续时的修改仍保留其他条件',()=>{
 const s=fixture();let p=s.begin(identity(),message,'mode-seed');const scope=s.authorize(identity(),p.scopeToken);p=s.record(scope,p.taskId,response('01',normalized));
 s.begin(identity(),'结束','mode-end');p=s.begin(identity(),'继续规划','explicit-resume',{entryMode:'start'});
 assert.equal(s.snapshot(scope).state.requirements.groupSize,20);assert.match(p.prompt,/包头/);
 p=s.begin(identity(),'人数改成18人，其他条件不变','mode-edit',{entryMode:'continue',tripId:p.tripId});p=s.record(scope,p.taskId,response('01',{requirementsPatch:{groupSize:18}}));
 assert.equal(s.snapshot(scope).state.requirements.destination,'包头');assert.equal(s.snapshot(scope).state.requirements.groupSize,18);
 p=s.begin(identity(),'从北京出发，周末想去上海','brand-new',{entryMode:'start'});
 const input=JSON.parse(s.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input);assert.equal(input.requirements.departCity,'北京');assert.equal(input.requirements.destination,'上海');assert.equal(input.requirements.groupSize,undefined);assert.equal(input.requirements.tripDays,undefined);assert.equal(input.requirements.budget,undefined);assert.deepEqual(input.selectedSpots,[]);assert.deepEqual(input.artifacts,{});s.db.close();
});

test('新行程隔离旧问答和已完成角色回包，防止旧浏览器覆盖当前行程',()=>{
 const s=fixture();const first=s.begin(identity(),message,'stale-seed'),scope=s.authorize(identity(),first.scopeToken);const originalResult=response('01',normalized);
 const next=s.record(scope,first.taskId,originalResult);const newTrip=s.begin(identity(),'我们想组织一次师生研学','new-topic',{entryMode:'start'});
 assert.notEqual(newTrip.tripId,next.tripId);
 assert.throws(()=>s.begin(identity(),'1','old-browser',{entryMode:'continue',tripId:next.tripId}),e=>e.code==='STALE_TRIP');
 assert.throws(()=>s.record(scope,first.taskId,originalResult),e=>e.code==='STALE_TASK');
 assert.throws(()=>s.begin(identity(),message,'stale-seed'),e=>e.code==='STALE_TASK');
 assert.throws(()=>s.begin(identity(),'补充条件','missing-trip',{entryMode:'continue'}),e=>e.code==='STALE_TRIP');s.db.close();
});
