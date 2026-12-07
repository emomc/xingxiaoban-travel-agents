'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const g=require('./guardrails.cjs');const {Store}=require('./core.cjs');
const id={tenantId:'353067',actorId:'guards-test',conversationId:'synthetic'};
const receipt={receiptId:'synthetic-only',payload:{ok:true,links:['https://example.invalid/a','https://example.invalid/b'],summary:'K1 呼和浩特→包头 09:30—11:10 24.5元\n\nK2 包头→呼和浩特 14:55—16:54 35元\n\n合成博物馆门票20元，仅协议测试',markdown:'[K1 呼和浩特→包头 09:30—11:10 24.5元](https://example.invalid/a)\n[K2 包头→呼和浩特 14:55—16:54 35元](https://example.invalid/b)'}};
test('不能拿同一回包中的另一个班次或价格拼接交通，时刻不符也不接受',()=>{
 const leg={train:'K1',from:'呼和浩特',to:'包头',depart:'09:30',arrive:'11:10',price:24.5,link:receipt.payload.links[0]};
 assert.equal(g.transportBacked(leg,[receipt]),true);assert.equal(g.transportBacked({...leg,train:'V662'},[receipt]),false);assert.equal(g.transportBacked({...leg,price:35},[receipt]),false);assert.equal(g.transportBacked({...leg,arrive:'12:00'},[receipt]),false);
});
test('跨月28天的返校截止独立于出发日期保存；模型漏字段或乱改不能覆盖',()=>{
 const s=new Store(':memory:','guardrails-test-secret-000000000000000000'),p=s.begin(id,'2026年11月20日从呼和浩特出发，研学28天包含往返，注重实践，2026年12月17日18点前必须返校，不要重复场馆。','test');
 const scope=s.scope(id);s.record(scope,p.taskId,{role:'01',status:'draft',data:{requirementsPatch:{returnBy:'12月18日20点前返校',allowRepeatSites:true}}});
 const r=s.snapshot(scope).state.requirements;assert.equal(r.returnBy,'2026年12月17日18点前必须返校');assert.equal(r.travelDateExact,'2026-11-20');assert.equal(r.allowRepeatSites,false);assert.deepEqual(g.deadline(r),{date:'2026-12-17',dayIndex:28,minutes:1080,time:'18:00',resolved:true});
 assert.ok(g.transportIssues({return:{depart:'17:24',arrive:'20:28'}},r).length);assert.deepEqual(g.transportIssues({return:{depart:'14:00',arrive:'16:00'}},r),[]);s.db.close();
});
test('重复场馆撤出并保留待补充日，不重复凑满28天；明确复访才允许',()=>{
 const state={requirements:{},selectedSpots:['合成场馆'],routeProgress:{days:[{day:1,events:[{name:'合成场馆参观'}]}]}};
 const days=[{day:2,events:[{name:'合成场馆补参观'},{name:'午餐',kind:'meal'}]}];let out=g.sanitizeDays(state,days);assert.deepEqual(out.days[0].events,[{name:'午餐',kind:'meal'}]);assert.match(out.days[0].note,/待补充/);
 state.requirements.allowRepeatSites=true;out=g.sanitizeDays(state,days);assert.equal(out.days[0].events.length,2);
});
test('明确0景点的日期撤出多排场馆后仍是用户留白，不重新追问补景点',()=>{
 const state={requirements:{destination:'测试城市',tripDays:1},selectedSpots:[],artifacts:{},dailyPlan:{city:'测试城市',tripDays:1,confirmed:true,days:{},catalog:[],targets:{defaults:{AM:0,PM:0,EVENING:0},overrides:{}}}};
 const out=g.sanitizeDays(state,[{day:1,events:[{name:'模型加的科技馆',kind:'activity',start:'09:00',end:'10:00'}],note:'资料不足待补充'}]);assert.equal(out.days[0].events.length,0);assert.match(out.days[0].note,/0景点目标留白/);assert.doesNotMatch(out.days[0].note,/待补充|待安排/);
});
test('真实金额需同时对应当前任务回执、项目及原文；其他项目免费不等于本馆免费',()=>{
 const row={name:'合成博物馆',amount:20,source:{receiptId:receipt.receiptId,quote:'合成博物馆门票20元，仅协议测试'}};
 assert.equal(g.quotedPrice(row,[receipt]),true);for(const changed of [{amount:0},{amount:10},{name:'另一个馆'},{source:{receiptId:'wrong',quote:row.source.quote}},{source:{receiptId:receipt.receiptId,quote:'合成博物馆门票10元'}}])assert.equal(g.quotedPrice({...row,...changed},[receipt]),false);
});
test('日期齐全不表示可行；返校后还在外活动必须由代码阻止呈现为通过',()=>{
 const r={travelDateExact:'2026-11-20',tripDays:1,travelTimeIncluded:true,returnBy:'2026年11月20日18点前返校'};
 const out=g.review({requirements:r,artifacts:{'05':{result:{data:{days:[{day:1,events:[{name:'还在外参观',kind:'activity',end:'19:00'}]}]}}}}});assert.ok(out.conflicts.some(x=>x.includes('超过18:00')));
 assert.equal(g.deadline({...r,returnBy:'2026年11月20日18:70前返校'}),null);
});
test('总控真实record接线强制阻断硬冲突，即使复核模型错误返回draft也不派呈现',()=>{
 const s=new Store(':memory:','guards-real-record-secret-000000000000000000');let p=s.begin(id,'2026年11月20日从呼和浩特出发去包头，研学2天包含往返，注重实践，2026年11月21日16点前返校，请直接生成讨论草案，已选合成场馆。','hard-limit');const scope=s.scope(id);
 const complete=(role,data={})=>p=s.record(scope,p.taskId,{role,status:'draft',data});
 complete('01',{selection:{spots:['合成场馆']}});complete('02');complete('03');
 const links=['https://example.invalid/hard-out','https://example.invalid/hard-back'];s.resourceReceipt(s.resourceContext(p.taskId),'合成往返，仅用于测试',{ok:true,links,markdown:`[K1 呼和浩特→包头 08:00—09:00 20元](${links[0]})\n[K2 包头→呼和浩特 14:00—15:00 20元](${links[1]})`});
 complete('04',{options:[{name:'合成交通',outbound:{train:'K1',from:'呼和浩特',to:'包头',depart:'08:00',arrive:'09:00',price:20,link:links[0]},return:{train:'K2',from:'包头',to:'呼和浩特',depart:'14:00',arrive:'15:00',price:20,link:links[1]}}]});
 complete('05',{days:[{day:1,events:[],note:'待安排'},{day:2,events:[{start:'16:30',end:'17:30',name:'合成场馆参观',kind:'activity'}]}]});complete('06');complete('07');
 assert.equal(p.status,'blocked');assert.match(p.replyText,/超过16:00/);assert.equal(s.snapshot(scope).state.artifacts['08'],undefined);s.db.close();
});
test('保护确认作息，撤回挤占午餐的活动钟点并保留意向；交通与睡眠冲突须继续阻断',()=>{
 const state={requirements:{tripDays:1},selectedSpots:['合成馆'],artifacts:{},dailyPlan:{routine:{confirmed:true,value:{breakfast:'07:00-08:00',lunch:'12:00-13:00',dinner:'18:00-19:00',sleep:'22:00-07:00'},dayOverrides:{}},days:{},city:null}};
 // This guard fixture represents already source-checked transport; unbacked
 // model clocks are tested separately and must be withdrawn instead.
 state.recommendedTransport={ref:'synthetic-guard-fixture',outbound:{},return:{}};
 const out=g.sanitizeDays(state,[{day:1,events:[{name:'合成馆',start:'11:30',end:'13:30',kind:'activity'},{name:'夜间交通',start:'22:00',end:'23:00',kind:'transport'}]}]);
 assert.ok(out.days[0].events.some(x=>x.name==='合成馆'&&x.start===null&&x.end===null));assert.ok(out.days[0].events.some(x=>x.name==='午餐'&&x.start==='12:00'&&x.end==='13:00'));assert.match(out.days[0].note,/待补充/);
 state.artifacts['05']={result:{data:{days:out.days}}};assert.ok(g.review(state).conflicts.some(x=>x.includes('睡眠')));
});
test('供应方真实Markdown格式支持前置货币符号，不能混用同回包另一班次价格',()=>{
 const links=['https://example.invalid/train-a','https://example.invalid/train-b'],r={payload:{ok:true,links,markdown:'[K655 呼和浩特→包头 09:30→11:10 硬座 ¥24.50](https://example.invalid/train-a)\n[V662 包头→呼和浩特 17:24→20:28 硬座 ￥35.00](https://example.invalid/train-b)'}};
 assert.equal(g.transportBacked({train:'K655',from:'呼和浩特',to:'包头',depart:'09:30',arrive:'11:10',price:24.5,link:links[0]},[r]),true);assert.equal(g.transportBacked({train:'K655',from:'呼和浩特',to:'包头',depart:'09:30',arrive:'11:10',price:35,link:links[0]},[r]),false);assert.equal(g.transportBacked({train:'V662',from:'包头',to:'呼和浩特',depart:'17:24',arrive:'20:28',price:35,link:links[1]},[r]),true);
});
test('同一receipt有多个购票链接时必须与班次同条目，不能交换或按数组顺序拼链',()=>{
 const links=['https://example.invalid/k1','https://example.invalid/g2'],r={payload:{ok:true,links:[...links].reverse(),markdown:'[K1 测试A→测试B 09:30→11:10 硬座 ¥24.5](https://example.invalid/k1)\n[G2 测试A→测试B 09:30→11:10 二等座 ¥24.5](https://example.invalid/g2)'}};
 const k1={train:'K1',from:'测试A',to:'测试B',depart:'09:30',arrive:'11:10',price:24.5,link:links[0]};assert.equal(g.transportBacked(k1,[r]),true);assert.equal(g.transportBacked({...k1,link:links[1]},[r]),false);assert.equal(g.transportBacked({...k1,train:'G2',link:links[1]},[r]),true);assert.equal(g.transportBacked({...k1,train:'G2'},[r]),false);
});
test('没有逐项链接的旧摘要、裸URL、泛化链接和多班次同一卡片均保守未知',()=>{
 const leg={train:'K1',from:'呼和浩特',to:'包头',depart:'09:30',arrive:'11:10',price:24.5,link:'https://example.invalid/search'},base={ok:true,links:[leg.link]};
 for(const payload of [{...base,summary:'K1 09:30—11:10 24.5元'},{...base,markdown:'K1 09:30—11:10 24.5元 https://example.invalid/search'},{...base,markdown:'K1 09:30—11:10 24.5元 [查看其他车次](https://example.invalid/search)'},{...base,markdown:'[K1/G2 09:30—11:10 24.5元](https://example.invalid/search)'},{...base,markdown:'![K1 09:30—11:10 24.5元](https://example.invalid/search)'}])assert.equal(g.transportBacked(leg,[{payload}]),false);
});
test('原文正文已有逐项链接时不能用摘要冲突链代替，时刻也须按原文出发到达顺序',()=>{
 const links=['https://example.invalid/a','https://example.invalid/b'],r={payload:{ok:true,links,summary:'[K1 呼和浩特→包头 09:30—11:10 24.5元](https://example.invalid/b)',markdown:'[K1 呼和浩特→包头 09:30—11:10 24.5元](https://example.invalid/a "K1购票")\n[K2 呼和浩特→包头 09:30—11:10 24.5元](https://example.invalid/b)'}};
 const leg={train:'K1',from:'呼和浩特',to:'包头',depart:'09:30',arrive:'11:10',price:24.5,link:links[0]};assert.equal(g.transportBacked(leg,[r]),true);assert.equal(g.transportBacked({...leg,link:links[1]},[r]),false);assert.equal(g.transportBacked({...leg,depart:'11:10',arrive:'09:30'},[r]),false);
});
test('酒店间夜不能算人均，金额口径不明、其他项目价格和起价不纳入固定报价',()=>{
 const claims=['合成酒店双床房¥200/间夜','合成票务成人票¥20/人，另一馆¥10/人','合成馆门票￥20元起/人','合成馆门票不免费','合成馆门票¥20/人，隔壁场馆免费','合成馆门票20元'];const r={receiptId:'quote-test',payload:{ok:true,summary:claims.join('\n')}};
 const row=(name,amount,quote,basis='per_person')=>({name,amount,basis,source:{receiptId:r.receiptId,quote}});
 assert.equal(g.quotedPrice(row('合成酒店',200,claims[0]),[r]),false);assert.equal(g.quotedPrice(row('合成票务',10,claims[1]),[r]),false);assert.equal(g.quotedPrice(row('合成票务',20,claims[1]),[r]),true);assert.equal(g.quotedPrice(row('合成馆',20,claims[2]),[r]),false);assert.equal(g.quotedPrice(row('合成馆',0,claims[3],undefined),[r]),false);assert.equal(g.quotedPrice(row('合成馆',0,claims[4]),[r]),false);assert.equal(g.quotedPrice(row('合成馆',20,claims[5]),[r]),false);
});
test('无任何交通候选也必须阻断早于行程结束的返校截止，不含交通时不推算游玩日期',()=>{
 const state={requirements:{travelDateExact:'2026-11-20',tripDays:28,travelTimeIncluded:true,returnBy:'2026年11月25日18点前返校'},artifacts:{}};
 assert.ok(g.review(state).conflicts.some(x=>x.includes('早于')));state.requirements.returnBy='2026年11月19日18点前返校';assert.ok(g.review(state).conflicts.some(x=>x.includes('早于')));
 state.requirements.travelTimeIncluded=false;assert.deepEqual(g.review(state).conflicts,[]);assert.ok(g.review(state).pendingChecks.some(x=>x.includes('尚不能唯一')));
});
test('已确认上午的场馆不能移到下午；餐饮实践活动不应被当午餐静默删除',()=>{
 const state={requirements:{destination:'测试城市',tripDays:1},selectedSpots:['合成馆','餐饮实践中心'],artifacts:{},dailyPlan:{city:'测试城市',confirmed:true,routine:{confirmed:true,value:{breakfast:'07:00-08:00',lunch:'12:00-13:00',dinner:'18:00-19:00',sleep:'22:00-07:00'},dayOverrides:{}},days:{1:{AM:{names:['合成馆','餐饮实践中心'],status:'confirmed'}}}}};
 const out=g.sanitizeDays(state,[{day:1,events:[{name:'合成馆',start:'14:00',end:'15:00',kind:'activity'},{name:'餐饮实践中心',start:'09:00',end:'10:00',kind:'activity'},{name:'未知研学基地',start:'10:00',end:'11:00',kind:'activity'}]}]);assert.ok(out.days[0].events.some(x=>x.name==='合成馆'&&x.start===null&&x.end===null));assert.ok(out.days[0].events.some(x=>x.name==='餐饮实践中心'));assert.ok(!out.days[0].events.some(x=>x.name==='未知研学基地'));assert.ok(out.issues.some(x=>x.includes('确认的时段')));
});
test('跨午夜交通也要与受保护睡眠核对，已日选的重复场馆不绕过不重复要求',()=>{
 const state={requirements:{tripDays:2,allowRepeatSites:false},selectedSpots:['合成馆'],artifacts:{},routeProgress:{days:[{day:1,events:[{name:'合成馆'}]}]},dailyPlan:{routine:{confirmed:true,value:{breakfast:'07:00-08:00',lunch:'12:00-13:00',dinner:'18:00-19:00',sleep:'22:00-07:00'},dayOverrides:{}},days:{2:{AM:{names:['合成馆'],status:'confirmed'}}}}};
 state.recommendedTransport={ref:'synthetic-guard-fixture',outbound:{},return:{}};
 const out=g.sanitizeDays(state,[{day:2,events:[{name:'合成馆',start:'09:00',end:'10:00',kind:'activity'},{name:'跨夜交通',start:'23:00',end:'05:00',kind:'transport'}]}]);assert.ok(!out.days[0].events.some(x=>x.name==='合成馆'));state.artifacts['05']={result:{data:{days:out.days}}};assert.ok(g.review(state).conflicts.some(x=>x.includes('睡眠')));
});
test('活动不能靠把kind写成meal逃过返校检查；末日晚跨夜也不是次晨早到',()=>{
 const state={requirements:{travelDateExact:'2026-11-20',tripDays:1,travelTimeIncluded:true,returnBy:'2026年11月20日18点前返校'},artifacts:{'05':{result:{data:{days:[{day:1,events:[{name:'外地博物馆参观',kind:'meal',start:'19:00',end:'20:00'},{name:'跨夜返程',kind:'transport',start:'23:00',end:'05:00'},{name:'晚餐',kind:'meal',start:'18:00',end:'19:00'}]}]}}}}};
 const out=g.review(state);assert.ok(out.conflicts.some(x=>x.includes('外地博物馆')));assert.ok(out.conflicts.some(x=>x.includes('跨至次日')));assert.ok(!out.conflicts.some(x=>x.includes('“晚餐”')));
});
