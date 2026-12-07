'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');const {Store}=require('./fixture-activity-window.cjs');
test('引导全链：作息→数量→手填景点→整单确认→交通确认→路线→本轮报价→复核；否定不批准',()=>{
 const store=new Store(':memory:','guided-e2e-synthetic-key-00000000000000000000'),id={tenantId:'353067',actorId:'synthetic-guided',conversationId:'test-only'};let n=0,p=store.begin(id,'2026年11月20日从呼和浩特出发去包头，20名师生研学2天包含往返，注重实践，2026年11月21日18点前返校，人均不超过500元。','initial');const scope=store.scope(id);
 const finish=(role,data={})=>p=store.record(scope,p.taskId,{role,status:'draft',data});const send=text=>p=store.begin(id,text,'guided-'+(++n),{entryMode:'continue',tripId:p.tripId});
 finish('01');finish('02');assert.equal(store.snapshot(scope).state.awaiting.kind,'daily_routine');
 send('使用这份作息');send('每天上午0，下午0，晚上0；第1天下午1');while(p.roleId==='03'&&!p.done)finish('03',{candidates:[]});send('手填合成实践场馆');assert.equal(store.snapshot(scope).state.awaiting.kind,'daily_review');
 send('确认每日景点');assert.equal(p.roleId,'04');const context=store.resourceContext(p.taskId),links=['https://example.invalid/out','https://example.invalid/back'];
 store.resourceReceipt(context,'合成交通回执，不可用于出行',{ok:true,links,markdown:`[K1 呼和浩特→包头 2026-11-20 09:30出发 2026-11-20 11:10到达 单人¥24.5](${links[0]})\n[K2 包头→呼和浩特 2026-11-21 14:00出发 2026-11-21 16:00到达 单人¥24.5](${links[1]})`});
 const leg=(train,start,end,link)=>({train,depart:start,arrive:end,price:24.5,link,from:train==='K1'?'呼和浩特':'包头',to:train==='K1'?'包头':'呼和浩特'});
 finish('04',{options:[{name:'合成普速方案',outbound:leg('K1','09:30','11:10',links[0]),return:leg('K2','14:00','16:00',links[1])}]});
 assert.equal(p.awaitingUser,true);assert.equal(store.snapshot(scope).state.awaiting.kind,'transport');assert.equal(store.snapshot(scope).state.artifacts['05'],undefined);
 send('不要选1');assert.equal(store.snapshot(scope).state.confirmedTransport,null);assert.equal(p.awaitingUser,true);
 send('1');assert.equal(p.roleId,'05');assert.ok(store.snapshot(scope).state.confirmedTransport.ref);
 finish('05',{days:[{day:1,events:[{start:'09:30',end:'11:10',name:'乘K1出发',kind:'transport'},{start:'14:00',end:'15:00',name:'合成实践场馆',kind:'activity'}]},{day:2,events:[{start:'14:00',end:'16:00',name:'乘K2返程',kind:'transport'}],note:'其他活动明确留白'}]});
 assert.equal(p.roleId,'06');const foodReceipt=store.resourceReceipt(store.resourceContext(p.taskId),'合成用餐参考价',{ok:true,links:['https://example.invalid/food'],summary:'合成餐馆人均20元，仅合成单次价格'});
 finish('06',{items:[{name:'合成餐馆',category:'餐饮',amount:20,basis:'per_person',source:{receiptId:foodReceipt,quote:'合成餐馆人均20元，仅合成单次价格'}}]});
 const budget=store.snapshot(scope).state.artifacts['06'].result.data;assert.equal(budget.items.find(x=>x.category==='餐饮').amount,20);assert.equal(budget.items.find(x=>x.category==='餐饮').referenceOnly,true);assert.equal(budget.summary.knownReferenceTotal,49);
 finish('07');assert.equal(p.roleId,'08');finish('08');assert.match(p.replyText,/讨论草案/);assert.match(p.replyText,/合成实践场馆/);assert.equal(store.snapshot(scope).state.artifacts['05'].result.data.days.length,2);
 const old=store.snapshot(scope).state,routeId=old.artifacts['05'].taskId,ref=old.confirmedTransport.ref;send('预算改成人均不超过400元，其他照旧');finish('01');assert.equal(p.roleId,'06');const next=store.snapshot(scope).state;assert.equal(next.artifacts['05'].taskId,routeId);assert.equal(next.confirmedTransport.ref,ref);assert.equal(next.dailyPlan.confirmed,true);store.db.close();
});
test('交通选项名称和明确待核实控制语优先于需求NLP，不能陷入反复确认或偷偷采用车次',()=>{
 for(const message of ['采用合成高铁方案','交通待核实先出草案']){
   const s=new Store(':memory:','control-priority-synthetic-00000000000000000000'),id={tenantId:'353067',actorId:'control-test',conversationId:'synthetic'},opened=s.open(id),state=opened.snapshot.state;
   const option={name:'合成高铁方案',ref:'validated-synthetic-ref',total:100,outbound:{train:'G1',from:'呼和浩特',to:'包头',depart:'08:00',arrive:'10:00',price:50,link:'https://example.invalid/out'},return:{train:'G2',from:'包头',to:'呼和浩特',depart:'15:00',arrive:'17:00',price:50,link:'https://example.invalid/back'}};
   state.requirements={tripDays:2,departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',travelTimeIncluded:true,studyDirection:'实践'};state.confirmedDestination=true;state.awaiting={kind:'transport'};state.transportOptions=[option];state.recommendedTransport=option;
   state.artifacts['04']={taskId:'synthetic-04',result:{role:'04',status:'draft',data:{}},stale:false,complete:true,resourceReceipts:[{receiptId:'synthetic-only',payload:{ok:true,queryKind:'rail',links:[option.outbound.link,option.return.link],markdown:`[G1 呼和浩特→包头 2026-11-20 08:00出发 2026-11-20 10:00到达 单人50元](${option.outbound.link})\n[G2 包头→呼和浩特 2026-11-21 15:00出发 2026-11-21 17:00到达 单人50元](${option.return.link})`}}]};s.save(opened.scope,state,0);
   const p=s.begin(id,message,'control',{entryMode:'continue',tripId:opened.snapshot.tripId}),now=s.snapshot(opened.scope).state;
   assert.equal(p.roleId,'05');assert.equal(now.requirements.transportMode,undefined);assert.equal(now.awaiting,null);
   if(message.includes('待核实')){assert.equal(now.transportDeferred,true);assert.equal(now.recommendedTransport,null);assert.equal(now.confirmedTransport,null);}else assert.equal(now.confirmedTransport.ref,option.ref);
   s.db.close();
 }
});
