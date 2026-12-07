'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const d=require('./daily-planning.cjs');const {Store}=require('./fixture-activity-window.cjs');
const catalog=Array.from({length:6},(_,i)=>({name:'合成场馆'+(i+1),studyActivity:'合成活动，非真实出行资料',suggestedMinutes:60}));
function state(days=2){return {requirements:{destination:'测试城市',tripDays:days},selectedSpots:[],artifacts:{},awaiting:null};}
function ready(days=2){const s=state(days);d.gate(s,{candidates:catalog});d.handle(s,'使用这份作息');return s;}

test('模型规范化的午餐时间修改可执行，前置确认短语不会跳过明确修改',()=>{
 for(const message of ['午餐改为11:30—12:30，其他作息不变。','使用这份作息，但午餐时间改为11:30-12:30，其他不变','午餐时段改成11:30-12:30']){
  const s=state();d.gate(s,{candidates:catalog});const before={...s.dailyPlan.routine.value};
  const out=d.handle(s,message);assert.equal(out.changed,true);assert.equal(s.dailyPlan.routine.value.lunch,'11:30-12:30');assert.equal(s.dailyPlan.routine.confirmed,false);
  for(const key of ['breakfast','dinner','sleep'])assert.equal(s.dailyPlan.routine.value[key],before[key]);
 }
});
test('候选来源保留用户手填与供应方失败状态，没有来源不能冒充已取得供应方资料',()=>{
 const s=state(1),failed={receiptId:'synthetic-failed',ok:false,reason:'timeout'};
 d.mergeCatalog(s,[{name:'用户自填实践中心',source:'user_input',sourceType:'user_input',verificationLevel:'unverified'},{name:'失败查询候选',source:failed,sourceType:'provider_response',verificationLevel:'unverified',verification:'查询失败，开放预约待核实'},{name:'无来源模型候选'}]);
 const [manual,failure,unknown]=s.dailyPlan.catalog;assert.equal(manual.source,'user_input');assert.equal(manual.sourceType,'user_input');assert.equal(manual.verificationLevel,'unverified');assert.deepEqual(failure.source,failed);assert.equal(failure.verificationLevel,'unverified');assert.match(failure.verification,/查询失败/);assert.equal(unknown.source,'unverified_candidate');assert.equal(unknown.sourceType,'unverified_candidate');assert.equal(unknown.verificationLevel,'unverified');failed.ok=true;assert.equal(failure.source.ok,false);
 const circular={};circular.self=circular;d.mergeCatalog(s,[{name:'来源无法序列化',source:circular}]);assert.equal(s.dailyPlan.catalog.at(-1).source,'unverified_candidate');
});
test('作息先确认，可改默认和单日；不把建议冒充当地已核实事实，重叠须拒绝',()=>{
 const s=state();let p=d.gate(s,{candidates:catalog});assert.equal(s.awaiting.kind,'daily_routine');assert.match(p.reply,/不代表当地固定/);
 p=d.handle(s,'午餐11:30-12:30；第2天午休13:00-14:00');assert.equal(s.dailyPlan.routine.value.lunch,'11:30-12:30');assert.equal(d.routineFor(s,2).nap,'13:00-14:00');assert.equal(s.dailyPlan.routine.confirmed,false);
 p=d.handle(s,'晚餐12:00-13:00');assert.match(p.reply,/重叠/);assert.equal(s.dailyPlan.routine.value.dinner,'18:00-19:00');
 d.handle(s,'使用这份作息');assert.equal(s.dailyPlan.routine.confirmed,true);assert.equal(s.awaiting.kind,'daily_targets');assert.equal(d.activityWindows(s,2).PM.minutes,270);
});
test('默认数量、单日例外和0留白均保存；多选序号不能误当新数量',()=>{
 const s=ready();d.handle(s,'每天上午2，下午1，晚上0；第1天上午0');assert.deepEqual(d.targetsFor(s,1),{AM:0,PM:1,EVENING:0});assert.deepEqual(d.targetsFor(s,2),{AM:2,PM:1,EVENING:0});
 d.handle(s,'1');assert.equal(s.dailyPlan.days[1].PM.names[0],'合成场馆1');
 d.handle(s,'上午1、2');assert.equal(d.targetsFor(s,2).AM,2);assert.deepEqual(s.dailyPlan.days[2].AM.names,['合成场馆2','合成场馆3']);
});
test('手填、建议组合均待用户决定；不足不重复凑数，明确允许留白才确认',()=>{
 const s=ready(3);d.handle(s,'每天上午2，下午2，晚上0');let p=d.handle(s,'后面都帮我选');assert.match(p.reply,/候选不足/);assert.equal(s.dailyPlan.confirmed,false);
 p=d.handle(s,'确认每日景点');assert.match(p.reply,/允许留白/);assert.equal(s.dailyPlan.confirmed,false);
 p=d.handle(s,'允许留白，确认每日景点');assert.equal(p.resumeRole,'04');assert.equal(s.dailyPlan.confirmed,true);assert.equal(new Set(s.selectedSpots).size,6);
});
test('选多了先确认改目标，少于目标保留明确不足；手填城市外场馆也不伪造已核实',()=>{
 const s=ready(1);d.handle(s,'上午1，下午0，晚上0');let p=d.handle(s,'自填实践中心、另一合成基地');assert.equal(s.awaiting.kind,'daily_selection_adjust');assert.equal(s.dailyPlan.days[1],undefined);
 d.handle(s,'确认调整数量');assert.equal(d.targetsFor(s,1).AM,2);assert.deepEqual(s.dailyPlan.days[1].AM.names,['自填实践中心','另一合成基地']);assert.equal(s.awaiting.kind,'daily_review');
 p=d.handle(s,'确认每日景点');assert.equal(p.resumeRole,'04');
});
test('不因目标过密压缩吃饭睡眠；不默许重复场馆',()=>{
 const s=ready(2);d.handle(s,'每天上午1，下午1，晚上0');d.handle(s,'1');let p=d.handle(s,'合成场馆1');assert.match(p.reply,/已安排到其他时段/);assert.equal(s.dailyPlan.days[1].PM,undefined);
 s.dailyPlan.catalog[1].suggestedMinutes=500;p=d.handle(s,'合成场馆2');assert.match(p.reply,/不挤占/);assert.equal(s.dailyPlan.days[1].PM,undefined);
});
test('改某天数量保留其他天和时段，原来必选名单不能悄悄丢失',()=>{
 const s=ready(2);s.dailyPlan.requiredSpots=['必选合成馆'];d.handle(s,'每天上午1，下午0，晚上0');d.handle(s,'后面都帮我选');d.handle(s,'允许留白，确认每日景点');assert.equal(s.dailyPlan.confirmed,false);
 d.handle(s,'取消必选必选合成馆');d.handle(s,'确认每日景点');assert.equal(s.dailyPlan.confirmed,true);
 s.awaiting={kind:'daily_review'};const previous=[...s.dailyPlan.days[2].AM.names];d.handle(s,'第1天上午目标改为2个景点');assert.deepEqual(s.dailyPlan.days[2].AM.names,previous);assert.equal(d.targetsFor(s,2).AM,1);assert.equal(d.targetsFor(s,1).AM,2);
});
test('真实总控接线：确认期间不调模型，最终携带完整日选择恢复交通；跨城会清除旧列表',()=>{
 const store=new Store(':memory:','guided-core-test-key-000000000000000000000'),id={tenantId:'353067',actorId:'daily-test',conversationId:'synthetic-only'};let p=store.begin(id,'从呼和浩特出发，2026年11月20日，两天包含往返，目的地包头，注重实践。','a');const scope=store.scope(id);const finish=(role,data)=>{p=store.record(scope,p.taskId,{role,status:'draft',data});};
 finish('01',{});finish('02',{});assert.equal(p.done,true);assert.equal(store.snapshot(scope).state.awaiting.kind,'daily_routine');
 const oldCount=store.db.prepare('SELECT count(*) AS n FROM tasks').get().n;let n=0;
 const send=text=>p=store.begin(id,text,'guide-'+(++n),{entryMode:'continue',tripId:p.tripId});
 send('使用这份作息');assert.equal(store.db.prepare('SELECT count(*) AS n FROM tasks').get().n,oldCount);send('每天上午1，下午1，晚上0');assert.equal(p.roleId,'03');finish('03',{candidates:catalog});send('后面都帮我选');assert.equal(store.db.prepare('SELECT count(*) AS n FROM tasks').get().n,oldCount+1);send('确认每日景点');assert.equal(p.roleId,'04');
 const input=JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input);assert.equal(input.dailyPlan.confirmed,true);assert.equal(input.selectedSpots.length,4);
 send('目的地改成霍林郭勒');finish('01',{});finish('02',{});if(store.snapshot(scope).state.awaiting?.kind==='daily_routine')send('使用这份作息');if(store.snapshot(scope).state.awaiting?.kind==='daily_targets')send('每天上午1，下午0，晚上0');while(p.roleId==='03'&&!p.done)finish('03',{candidates:[{name:'另城合成实践馆'}]});const st=store.snapshot(scope).state;assert.equal(st.dailyPlan.city,'霍林郭勒');assert.deepEqual(st.dailyPlan.catalog,[]);assert.deepEqual(st.dailyPlan.days,{});assert.equal(p.roleId,'04');assert.equal(st.preScenicTransport,true);assert.equal(st.previousActivityBoundaries.city,'包头');store.db.close();
});
test('同一句混选候选序号、候选名称和手填名时，不丢手填项且保留未知核实状态',()=>{
 const s=ready(1);d.handle(s,'上午3，下午0，晚上0');d.handle(s,'1、合成场馆2、手工体验中心');
 assert.deepEqual(s.dailyPlan.days[1].AM.names,['合成场馆1','合成场馆2','手工体验中心']);assert.deepEqual(s.dailyPlan.days[1].AM.manualNames,['手工体验中心']);assert.match(s.dailyPlan.days[1].AM.verification,/待核实/);
});
test('候选名称用和连接仍是多选；未知场馆名称自身带与时不被随意拆开',()=>{
 const s=ready(1);d.handle(s,'上午3，下午0，晚上0');d.handle(s,'合成场馆1和自然与文化实践中心和合成场馆2');assert.deepEqual(s.dailyPlan.days[1].AM.names,['合成场馆1','自然与文化实践中心','合成场馆2']);
});
test('智能组合可以重做，不把旧提议当已使用导致空选；不使用重复场馆凑数',()=>{
 const s=ready(2);d.handle(s,'每天上午1，下午1，晚上0');d.handle(s,'后面都帮我选');const before=JSON.stringify(s.dailyPlan.days);d.handle(s,'后面都帮我选');assert.equal(JSON.stringify(s.dailyPlan.days),before);assert.equal(s.dailyPlan.confirmed,false);
 s.requirements.allowRepeatSites=true;s.dailyPlan.catalog=s.dailyPlan.catalog.slice(0,1);d.handle(s,'后面都帮我选');assert.deepEqual(s.dailyPlan.days[2].PM.names,[]);
});
test('已选改为0后不能靠整套确认保留旧活动，清空只影响指定时段',()=>{
 const s=ready(2);d.handle(s,'每天上午1，下午0，晚上0');d.handle(s,'后面都帮我选');d.handle(s,'确认每日景点');const day2=[...s.dailyPlan.days[2].AM.names];s.awaiting={kind:'daily_review'};
 d.handle(s,'第1天上午目标改为0');d.handle(s,'后面都帮我选');const p=d.handle(s,'确认每日景点');assert.equal(s.dailyPlan.confirmed,false);assert.match(p.reply,/超过|0目标/);assert.deepEqual(s.dailyPlan.days[2].AM.names,day2);
 d.handle(s,'第1天上午清空本时段');d.handle(s,'确认每日景点');assert.equal(s.dailyPlan.confirmed,true);assert.deepEqual(s.dailyPlan.days[1].AM.names,[]);assert.deepEqual(s.dailyPlan.days[2].AM.names,day2);
});
test('不要确认及不要修改不能批准方案或改变数量，分数范围和冲突数量不自动取值',()=>{
 const s=ready(1);for(const text of ['上午1或2，下午1，晚上0','上午1.5，下午1，晚上0','上午1，上午2，下午1，晚上0']){const p=d.handle(s,text);assert.equal(s.dailyPlan.targets.defaults.AM,null,text);assert.match(p.reply,/整数|不同数量|范围/);}
 d.handle(s,'上午1，下午0，晚上0');d.handle(s,'后面都帮我选');d.handle(s,'不要确认每日景点');assert.equal(s.dailyPlan.confirmed,false);d.handle(s,'不要修改上午目标改为2');assert.equal(s.dailyPlan.targets.defaults.AM,1);
});
test('手填开头含下午或纯数字的名称不误解析成时段和序号，可显式改选另一日',()=>{
 const s=ready(2);d.handle(s,'每天上午1，下午0，晚上0');d.handle(s,'自己填写');d.handle(s,'下午星光实践中心');assert.deepEqual(s.dailyPlan.days[1].AM.names,['下午星光实践中心']);d.handle(s,'自己填写');d.handle(s,'798');assert.deepEqual(s.dailyPlan.days[2].AM.names,['798']);
 d.handle(s,'第1天上午重新选');d.handle(s,'自己填写');d.handle(s,'第2天上午选择合成场馆3');assert.deepEqual(s.dailyPlan.days[2].AM.names,['合成场馆3']);assert.deepEqual(s.dailyPlan.days[1].AM.names,[]);
});
test('已确认行程延长后必须规划新天数，缩短清掉越界例外，不默默跳过新增日期',()=>{
 const s=ready(1);d.handle(s,'每天上午1，下午0，晚上0');d.handle(s,'后面都帮我选');d.handle(s,'确认每日景点');assert.equal(s.dailyPlan.confirmed,true);
 s.requirements.tripDays=2;const p=d.gate(s,{});assert.equal(s.dailyPlan.confirmed,false);assert.match(p.reply,/第2天上午/);s.dailyPlan.targets.overrides[2]={AM:2};s.requirements.tripDays=1;d.gate(s,{});assert.equal(s.dailyPlan.targets.overrides[2],undefined);
});
test('同句多个作息修改保持各自日期，午夜睡眠仍保留晚间活动窗口',()=>{
 const s=state(2);d.gate(s,{candidates:catalog});d.handle(s,'第1天午餐11:30-12:30，第2天晚餐17:30-18:30，午休13:00-14:00');assert.equal(d.routineFor(s,1).lunch,'11:30-12:30');assert.equal(d.routineFor(s,2).lunch,'12:00-13:00');assert.equal(d.routineFor(s,2).dinner,'17:30-18:30');assert.equal(d.routineFor(s,2).nap,'13:00-14:00');
 d.handle(s,'睡眠00:00-07:00');assert.equal(d.activityWindows(s,1).EVENING.minutes,300);
});
test('指定时段追加和移除不替换其他天，减选后的不足仍须明确留白',()=>{
 const s=ready(2);d.handle(s,'每天上午2，下午0，晚上0');d.handle(s,'后面都帮我选');const old=[...s.dailyPlan.days[2].AM.names];
 d.handle(s,'第1天上午移除合成场馆1');assert.deepEqual(s.dailyPlan.days[1].AM.names,['合成场馆2']);assert.deepEqual(s.dailyPlan.days[2].AM.names,old);
 d.handle(s,'第1天上午追加手工基地');assert.deepEqual(s.dailyPlan.days[1].AM.names,['合成场馆2','手工基地']);assert.deepEqual(s.dailyPlan.days[2].AM.names,old);
});
test('28天全部明确0时折叠连续相同日期，仅改变展示不删逐日状态或改变确认',()=>{
 const s=ready(28),p=d.handle(s,'每天上午0，下午0，晚上0');assert.match(p.reply,/共28天/);assert.match(p.reply,/第1—28天：上午留白（目标0个）/);assert.match(p.reply,/具体第几天/);assert.equal((p.reply.match(/：上午留白/g)||[]).length,1);assert.equal(s.awaiting.shortfallCount,0);
 const before=JSON.stringify(s.dailyPlan.days);d.handle(s,'后面都帮我选');assert.equal(JSON.stringify(s.dailyPlan.days),before);assert.equal(s.dailyPlan.confirmed,false);assert.equal(d.handle(s,'确认每日景点').resumeRole,'04');
});
test('折叠28天保留首日例外，名字不同和目标不同都不能并入相同日期段',()=>{
 const s=ready(28);d.handle(s,'每天上午0，下午0，晚上0；第1天上午1');d.handle(s,'1');const p=d.handle(s,'后面都帮我选');assert.match(p.reply,/第1天：上午合成场馆1（目标1个）/);assert.match(p.reply,/第2—28天：上午留白（目标0个）/);assert.doesNotMatch(p.reply,/第1—28天/);assert.equal(s.awaiting.shortfallCount,0);
});
test('相邻不同意向及不足三天的相同意向不跨例外合并',()=>{
 const s=ready(6);d.handle(s,'每天上午0，下午0，晚上0');
 for(let day=1;day<=6;day++){s.dailyPlan.targets.overrides[day]={AM:day===4?2:1};s.dailyPlan.days[day]={AM:{names:[day===1?'例外场馆':'相同场馆'],status:'confirmed'}};}
 const before=JSON.stringify(s.dailyPlan.days),p=d.handle(s,'后面都帮我选');assert.equal((p.reply.match(/第[1-6]天：/g)||[]).length,6);assert.doesNotMatch(p.reply,/第\d+—\d+天/);assert.match(p.reply,/第4天：上午相同场馆（目标2个）/);assert.equal(s.awaiting.shortfallCount,1);assert.equal(JSON.stringify(s.dailyPlan.days),before);
});
test('欠选折叠仍按实际日时段计数，不把待补充与明确0留白混成一组',()=>{
 const s=ready(28);s.dailyPlan.catalog=[];d.handle(s,'每天上午1，下午0，晚上0；第1天上午0');let p=d.handle(s,'后面都帮我选');assert.match(p.reply,/第1天：上午留白（目标0个）/);assert.match(p.reply,/第2—28天：上午待补充（目标1个）/);assert.equal(s.awaiting.shortfallCount,27);assert.match(p.reply,/共有27个时段/);
 const before=JSON.stringify(s.dailyPlan.days);p=d.handle(s,'确认每日景点');assert.equal(s.awaiting.shortfallCount,27);assert.equal(JSON.stringify(s.dailyPlan.days),before);assert.equal(s.dailyPlan.confirmed,false);assert.match(p.reply,/允许留白/);
});
test('景点换一批只请求真实03任务，保留已选日期、必选、作息和目标，旧展示进入排除',()=>{
 const s=ready(2);d.handle(s,'每天上午1，下午1，晚上0');d.handle(s,'1');s.dailyPlan.requiredSpots=['合成场馆1'];
 const before={days:JSON.stringify(s.dailyPlan.days),targets:JSON.stringify(s.dailyPlan.targets),routine:JSON.stringify(s.dailyPlan.routine),required:JSON.stringify(s.dailyPlan.requiredSpots),selected:JSON.stringify(s.selectedSpots)};
 let out=d.handle(s,'景点换一批');assert.equal(out.resumeRole,'03');assert.equal(out.handled,true);assert.equal(out.changed,undefined);assert.equal(s.candidateRefresh.kind,'spots');assert.deepEqual(s.candidateRefresh.excludeNames,catalog.map(x=>x.name));
 out=d.gate(s,{candidates:[catalog[0],{name:'新候选合成馆7',source:'unverified_candidate',verification:'待核实'},{name:'新候选合成馆8',source:'unverified_candidate',verification:'待核实'}],routine:{lunch:'03:00-04:00'}});assert.match(out.reply,/2处尚未展示/);assert.match(out.reply,/新候选合成馆7/);assert.doesNotMatch(out.reply,/1．合成场馆1/);assert.equal(s.candidateRefresh.status,'complete');assert.equal(s.dailyPlan.catalog.length,8);
 assert.equal(JSON.stringify(s.dailyPlan.days),before.days);assert.equal(JSON.stringify(s.dailyPlan.targets),before.targets);assert.equal(JSON.stringify(s.dailyPlan.routine),before.routine);assert.equal(JSON.stringify(s.dailyPlan.requiredSpots),before.required);assert.equal(JSON.stringify(s.selectedSpots),before.selected);
 d.handle(s,'保留原选择');assert.equal(JSON.stringify(s.dailyPlan.days),before.days);
});
test('刷新只有旧项、空批或用户手填时诚实表示没有新增，不自动循环查同一批',()=>{
 for(const rows of [catalog,[],[{name:'合成场馆1',source:'user_input',sourceType:'user_input'}]]){
   const s=ready(1);d.handle(s,'上午1，下午0，晚上0');d.handle(s,'换一批');let out=d.gate(s,{candidates:rows});assert.match(out.reply,/没有找到尚未展示的新候选/);assert.equal(s.candidateRefresh.status,'empty');assert.equal(s.candidateRefresh.resultCount,0);assert.deepEqual(s.dailyPlan.visibleCatalogIds,[]);assert.equal(out.resumeRole,undefined);
   const round=s.candidateRefresh.round;out=d.gate(s,{candidates:rows});assert.equal(out.resumeRole,undefined);assert.equal(s.candidateRefresh.round,round);assert.doesNotMatch(out.reply,/1．合成场馆1/);
 }
});
test('再推荐几处在作息阶段也不重置原作息，未展示的候选不会误列为已展示',()=>{
 const s=state(2);d.gate(s,{candidates:catalog});const before=JSON.stringify(s.dailyPlan.routine);const out=d.handle(s,'再推荐几处');assert.equal(out.resumeRole,'03');assert.deepEqual(s.candidateRefresh.excludeNames,[]);d.gate(s,{candidates:[{name:'新的实践馆'}]});assert.equal(JSON.stringify(s.dailyPlan.routine),before);assert.equal(s.awaiting.kind,'daily_routine');
});
test('已确认的每日选择刷新后不会被取消，明确保留原选择才继续交通',()=>{
 const s=ready(1);d.handle(s,'上午1，下午0，晚上0');d.handle(s,'1');d.handle(s,'确认每日景点');const before=JSON.stringify(s.dailyPlan.days);s.awaiting={kind:'daily_review'};d.handle(s,'换一批');d.gate(s,{candidates:[{name:'新的实践馆'}]});assert.equal(s.dailyPlan.confirmed,true);assert.equal(JSON.stringify(s.dailyPlan.days),before);const out=d.handle(s,'保留原选择');assert.equal(out.resumeRole,'04');assert.equal(JSON.stringify(s.dailyPlan.days),before);
});
test('刷新保留尚待确认的推荐数量；原操作指令不会被误存成手填场馆',()=>{
 const s=ready(1);d.handle(s,'推荐轻松节奏');assert.equal(s.awaiting.kind,'daily_targets_confirm');const proposal=JSON.stringify(s.dailyPlan.targetProposal);d.handle(s,'换一批');d.gate(s,{candidates:[{name:'新的实践馆'}]});assert.equal(s.awaiting.kind,'daily_targets_confirm');assert.equal(JSON.stringify(s.dailyPlan.targetProposal),proposal);assert.equal(s.dailyPlan.targets.defaults.AM,null);d.handle(s,'确认数量');assert.equal(s.dailyPlan.targets.defaults.AM,1);const before=JSON.stringify(s.dailyPlan.days);const out=d.handle(s,'确认每日景点');assert.match(out.reply,/没有记为场馆/);assert.equal(JSON.stringify(s.dailyPlan.days),before);
});
