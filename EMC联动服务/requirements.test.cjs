'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
const {dateEvidence,analyzeTurn,guardedPatch,requirementQuestions}=require('./requirements.cjs');
const identity={tenantId:'353067',actorId:'clarification-test',conversationId:'unit-test-only'};
function chat(){
  const store=new Store(':memory:','test-only-clarification-key-0000000000000000');let packet=null,n=0;
  return {store,state:()=>store.snapshot(store.scope(identity)).state,
    send(message,patch={},extra={}){
      let p=store.begin(identity,message,'message-'+(++n),packet?{entryMode:'continue',tripId:packet.tripId}:{entryMode:'start'});
      if(!p.done&&p.roleId==='01')p=store.record(store.scope(identity),p.taskId,JSON.stringify({role:'01',status:'draft',reply:'仅测试真实状态接口，不模拟外部模型验收',questions:[],data:{requirementsPatch:patch,...extra}}));
      packet=p;return p;
    },close:()=>store.db.close()};
}

test('正式口语金额在预算前仍保留每天200，不吞出发日研学天数和返程',()=>{
 const c=chat();c.send('我们像去研学 一共15人 每日每天200预算 20号出发 研学3天24号返回');const s=c.state();
 assert.equal(s.requirements.groupSize,15);assert.equal(s.requirements.budget,'每日每天200预算');assert.equal(s.requirements.budgetLimit,undefined);assert.equal(s.requirements.budgetBasis,undefined);assert.equal(s.pendingClarifications.budgetBasis.raw,'每日每天200预算');assert.ok(!s.pendingClarifications.budgetBasis.raw.includes('20号'));assert.equal(s.requirements.tripDays,3);assert.equal(s.requirements.travelDateExact,undefined);assert.equal(s.requirements.returnDateExact,undefined);assert.match(s.requirements.travelDate||s.pendingClarifications.travelDate?.raw||'',/20/);assert.match(s.requirements.returnDate||s.pendingClarifications.returnDate?.raw||'',/24/);c.close();
});

test('预算边界不取日期人数单位，逆序预算和明确天口径均不升级全程上限',()=>{
 for(const raw of ['每天200元预算 20号出发','每日200预算，20号出发','人均每天不超过200元预算 20号出发']){const t=analyzeTurn({requirements:{}},raw);assert.match(t.facts.budget,/200/);assert.ok(!t.facts.budget.includes('20号'));assert.equal(t.facts.budgetLimit,undefined);}
 for(const raw of ['预算 20号出发','预算 2026年11月20日出发','预算 15人'])assert.equal(analyzeTurn({requirements:{}},raw).facts.budget,undefined,raw);
 const t=analyzeTurn({requirements:{}},'预算不超过200元 20号出发 研学3天24号返回');assert.equal(t.facts.budget,'预算不超过200元');assert.equal(t.facts.budgetLimit,200);assert.ok(!t.pending.budgetBasis.raw.includes('20号'));
});

test('正式口语每个人预算500与每位预算均明确人均，不重复追问预算口径',()=>{
 for(const phrase of ['每个人预算500','每位预算500','每位师生预算500']){
  const c=chat(),p=c.send('我们想组织研学 呼和浩特出发 12月1日出发 研学3天 15人 '+phrase);const s=c.state();assert.equal(s.requirements.budgetBasis,'per_person',phrase);assert.equal(s.requirements.budget,phrase);assert.equal(s.requirements.budgetLimit,undefined);assert.equal(s.requirements.groupSize,15);assert.equal(s.requirements.tripDays,3);assert.equal(s.requirements.travelDateExact,undefined);assert.equal(s.pendingClarifications.budgetBasis,undefined);assert.doesNotMatch(p.replyText,/每人预算.*全团总预算/,phrase);c.close();
 }
});

test('无金额预算口径短答与是否含交通并列可同时采纳，预算金额及日期继续保留',()=>{
 for(const reply of ['每人预算 包含往返交通时间','每个人预算 包含往返交通','每位预算，包含往返交通时间','包含往返交通时间 每人预算','每人预算包含往返交通时间','全团总额 包含往返交通时间']){
  const c=chat();c.send('从呼和浩特出发，周末研学3天，15名师生，预算500');assert.ok(c.state().pendingClarifications.budgetBasis);const p=c.send(reply),s=c.state();assert.equal(s.requirements.budgetBasis,reply.startsWith('全团')?'group_total':'per_person',reply);assert.equal(s.requirements.budget,'预算500',reply);assert.equal(s.requirements.travelTimeIncluded,true,reply);assert.equal(s.requirements.groupSize,15);assert.equal(s.requirements.tripDays,3);assert.equal(s.requirements.travelDate,'周末');assert.equal(s.pendingClarifications.budgetBasis,undefined,reply);assert.doesNotMatch(p.replyText,/每人预算.*全团总预算/,reply);c.close();
 }
});

test('否定或互斥口径和局部用餐每人说法不自动确认整体预算口径',()=>{
 for(const reply of ['不是每人预算','人均，全团总额','每个人想吃50元午餐']){const c=chat();c.send('从北京出发，周末研学3天，预算500');c.send(reply);assert.equal(c.state().requirements.budgetBasis,undefined,reply);assert.ok(c.state().pendingClarifications.budgetBasis,reply);c.close();}
});

test('需求方向自己填写后的自由短答只补方向，已确认起点日期人数预算和往返保持',()=>{
 for(const direction of ['动手实践','锻炼学生动手能力']){
  const c=chat();c.send('从呼和浩特出发，2026年11月21日研学2天包含往返，20名师生，人均不超过500元，目的地还没定');const old=JSON.parse(JSON.stringify(c.state().requirements));assert.ok(c.state().awaiting.questionSpecs.some(q=>q.field==='studyDirection'));
  c.send('自己填写');assert.deepEqual(c.state().requirements,old);
  c.send(direction,{departCity:'北京',groupSize:99,budgetLimit:999,studyDirection:'模型自填其他方向'});const s=c.state();assert.equal(s.requirements.studyDirection,direction);for(const [key,value]of Object.entries(old))assert.deepEqual(s.requirements[key],value,key);assert.ok(!c.state().awaiting?.questionSpecs?.some(q=>['departCity','travelDate','tripDays','travelTimeIncluded','groupSize','budgetBasis'].includes(q.field)));c.close();
 }
});

test('正式同会话原话保留高中学段与完整动手目标，后续改人数不抹去方向任一分句',()=>{
 const c=chat();c.send('我们想组织一次师生研学');c.send('呼和浩特出发，2026年11月21日出发，研学2天，20名高中师生，每个人预算500元，11月22日18点前必须返校，目的地还没定。');assert.equal(c.state().requirements.studentStage,'高中');assert.equal(c.state().requirements.groupSize,20);
 c.send('每人预算 包含往返交通时间');c.send('自己填写');const before=JSON.parse(JSON.stringify(c.state().requirements));c.send('锻炼学生的动手能力，注重实践。');const r=c.state().requirements;assert.equal(r.studyDirection,'锻炼学生的动手能力；注重实践');for(const[k,v]of Object.entries(before))assert.deepEqual(r[k],v,k);c.send('人数改21',{studyDirection:'模型泛化实践'});assert.equal(c.state().requirements.studyDirection,'锻炼学生的动手能力；注重实践');assert.equal(c.state().requirements.studentStage,'高中');assert.equal(c.state().requirements.groupSize,21);c.close();
});

test('同轮方向目标并列保留，明确更正只采用更正之后的新方向，不混入旧目标',()=>{
 let turn=analyzeTurn({requirements:{studyDirection:'工业文明'}},'锻炼学生的动手能力，注重实践，培养合作能力。');assert.equal(turn.facts.studyDirection,'锻炼学生的动手能力；注重实践；培养合作能力');
 turn=analyzeTurn({requirements:{studyDirection:'旧的工业方向'}},'注重历史，方向改为动手实践，锻炼协作能力。');assert.equal(turn.facts.studyDirection,'方向改为动手实践；锻炼协作能力');
 const c=chat();c.send('从北京出发，周末研学2天含往返，注重工业，20名师生');c.send('研学方向改为历史与民族文化，注重观察');assert.equal(c.state().requirements.studyDirection,'研学方向改为历史与民族文化；注重观察');assert.ok(!c.state().requirements.studyDirection.includes('工业'));c.close();
});
test('人数标签支持省略人字的明确更正，同轮旧总数与预约人数不能压过后续更正',()=>{
 for(const text of ['人数改21','人数改为21','人数改成21','人数更正为21','人数调整为21']){
  const turn=analyzeTurn({requirements:{groupSize:20}},text);assert.equal(turn.facts.groupSize,21,text);assert.equal(turn.pending.groupSize,undefined,text);
 }
 for(const text of ['20名师生，包含往返，已预约17人，人数改21。','20名师生，人数改为21，其中18名学生和3名老师。','已预约人数17，人数改成21']){
  const turn=analyzeTurn({requirements:{groupSize:20}},text);assert.equal(turn.facts.groupSize,21,text);assert.equal(turn.pending.groupSize,undefined,text);
 }
 const c=chat();c.send('从呼和浩特出发，周末研学2天，20名师生，包括往返，注重实践');c.send('人数改21',{groupSize:17});assert.equal(c.state().requirements.groupSize,21);c.close();
});
test('人数标签的范围负数小数保持待确认，日期和预约人数不改已确认总数',()=>{
 for(const text of ['人数改20到30','人数改为-2','人数改负二','人数改成21.5','人数21到25','人数为零']){
  const turn=analyzeTurn({requirements:{groupSize:20}},text);assert.equal(turn.facts.groupSize,undefined,text);assert.ok(turn.pending.groupSize,text);
 }
 for(const text of ['20号出发','已预约17人','预约人数17','17人已预约','合成馆接待17人','不要改人数21']){
  const turn=analyzeTurn({requirements:{groupSize:20}},text);assert.equal(turn.facts.groupSize,undefined,text);assert.equal(turn.pending.groupSize,undefined,text);assert.ok(!turn.clearFields.includes('groupSize'),text);
 }
});
test('从城市去或到另一城市提取明确起点，陌生地区不受名单限制且场馆不是城市',()=>{
 for(const text of ['2026年11月20日从呼和浩特去包头','从呼和浩特到包头','从霍林郭勒前往阿拉善左旗']){
  const turn=analyzeTurn({requirements:{}},text);assert.equal(turn.facts.departCity,text.includes('霍林郭勒')?'霍林郭勒':'呼和浩特',text);assert.equal(turn.facts.destination,text.includes('阿拉善左旗')?'阿拉善左旗':'包头',text);
 }
 for(const text of ['从合成馆去学校','从酒店到合成馆','从包头去呼和浩特返校','不要从呼和浩特去包头','从北京到包头怎么走？']){
  const turn=analyzeTurn({requirements:{}},text);assert.equal(turn.facts.departCity,undefined,text);
 }
});
test('简短方向标签以字段边界截断，不能将后续人数预算等条件吞为研学方向',()=>{
 for(const [text,value]of [['方向实践','方向实践'],['方向：实践','方向：实践'],['研学方向注重实践','研学方向注重实践'],['方向实践 人数改21 预算人均500元','方向实践']]){
  const turn=analyzeTurn({requirements:{}},text);assert.equal(turn.facts.studyDirection,value,text);
 }
 for(const text of ['方向还没定','方向不确定','方向人数20','朝这个方向走'])assert.equal(analyzeTurn({requirements:{}},text).facts.studyDirection,undefined,text);
});
test('开展明确天数文化研学是总时长，日序每天与住宿课程天数不是',()=>{
 const positive=analyzeTurn({requirements:{}},'在呼和浩特开展1天文化研学，20名师生，包含往返交通，人均不超过500元');assert.equal(positive.facts.tripDays,1);
 for(const text of ['第1天去博物馆','活动第1天参观','每1天安排讲座','住宿1天','上课1天','研学2天，其中课程1天','研学3天，车程1天']){const out=analyzeTurn({requirements:{}},text);assert.equal(out.facts.tripDays,/研学2天/.test(text)?2:/研学3天/.test(text)?3:undefined,text);}
});

test('原始多轮复现：20号先问月份，复合回答同时保留包括与注重实践，28天不缩短',()=>{
  const c=chat();c.send('我们想组织一次师生研学');let p=c.send('呼和浩特  20号出发 研学28天',{travelDate:'20号'});
  assert.equal(c.state().requirements.departCity,'呼和浩特');assert.equal(c.state().requirements.tripDays,28);assert.equal(c.state().requirements.travelDate,undefined);assert.match(p.replyText,/20号.*几月20号/);
  p=c.send('包括     注重实践');assert.equal(c.state().requirements.travelTimeIncluded,true);assert.equal(c.state().requirements.studyDirection,'注重实践');assert.doesNotMatch(p.replyText,/包含往返|侧重什么/);assert.match(p.replyText,/几月20号/);
  p=c.send('2026年11月20号');assert.equal(c.state().requirements.travelDateExact,'2026-11-20');assert.equal(p.roleId,'02');
  p=c.store.record(c.store.scope(identity),p.taskId,{role:'02',status:'draft',data:{candidates:[{city:'北京',studyAngle:'待选择'}]}});
  p=c.send('要不去霍林郭勒吧',{}, {selection:{destination:'霍林郭勒吧'}});assert.equal(c.state().requirements.destination,'霍林郭勒');assert.equal(c.state().confirmedDestination,true);assert.equal(c.state().requirements.tripDays,28);
  p=c.store.record(c.store.scope(identity),p.taskId,{role:'02',status:'draft',data:{}});assert.equal(p.roleId,'04');assert.equal(c.state().preScenicTransport,true);c.close();
});

test('复合短答按问题分解，含空格、逗号及相邻明确方向，不重复问交通口径',()=>{
  for(const answer of ['包括     注重实践','包括，注重实践','包括注重实践','不包括；侧重动手能力','不含 偏重科技实践']){
    const c=chat();c.send('从呼和浩特出发，周末研学28天');const p=c.send(answer);
    assert.equal(c.state().requirements.travelTimeIncluded,!/^(?:不)/.test(answer),answer);assert.match(c.state().requirements.studyDirection,/实践|动手能力/);assert.equal(p.roleId,'02');assert.equal(c.state().requirements.tripDays,28);c.close();
  }
});

test('复合条件的独立分句保留方向和手填目的地，不要求先走到选城问题',()=>{
  const c=chat();const p=c.send('呼和浩特出发，20号出发，研学28天包含往返，注重实践，目的地选霍林郭勒。');
  const r=c.state().requirements;assert.equal(r.tripDays,28);assert.equal(r.travelTimeIncluded,true);assert.equal(r.studyDirection,'注重实践');assert.equal(r.destination,'霍林郭勒');assert.equal(c.state().confirmedDestination,true);assert.equal(c.state().awaiting.questionSpecs.length,1);assert.match(p.replyText,/几月20号/);assert.doesNotMatch(p.replyText,/侧重什么|包含往返/);c.close();
});

test('修改第几天或要求从某天续办不改变总天数，显式总时长修改才更新',()=>{
  const c=chat();c.send('从呼和浩特出发，周末研学28天包含往返，注重实践');
  c.send('第4天只安排一个动手项目');assert.equal(c.state().requirements.tripDays,28);
  c.send('继续规划，从第4天续办');assert.equal(c.state().requirements.tripDays,28);
  c.send('研学改为7天，第2天下午休息');assert.equal(c.state().requirements.tripDays,7);c.close();
});

test('包括的宾语是餐费或老师时，不能确认交通时间',()=>{
  for(const answer of ['包括餐费，注重实践','包括 老师','不包括住宿费用','包括预算500元']){
    const c=chat();c.send('从北京出发，周末研学28天');c.send(answer);assert.equal(c.state().requirements.travelTimeIncluded,undefined,answer);c.close();
  }
});

test('只给日号不擅自补年月；可用月份短答补全，不把28日游当出发日期',()=>{
  for(const month of ['11月','这个月','2026年11月']){
    const c=chat();c.send('从呼和浩特出发，20号出发，研学28天包含往返，注重实践');let p=c.send(month);
    const r=c.state().requirements;assert.match(r.travelDate,/20/);assert.equal(c.state().pendingClarifications.travelDate,undefined);assert.equal(r.travelDateExact,month==='2026年11月'?'2026-11-20':undefined);assert.equal(p.roleId,'02');c.close();
  }
  assert.equal(dateEvidence('研学28日游').length,0);
});

test('只给日号的返校要求不当出发日期，日期非法仍先确认',()=>{
  assert.equal(dateEvidence('20号18点前返校').length,0);
  const c=chat();const p=c.send('从北京出发，35号出发，研学28天');assert.equal(c.state().requirements.travelDate,undefined);assert.match(p.replyText,/35号.*不是有效日期/);c.close();
});

test('旧版保存的20号在后续选城时补问月份，但不丢手填城市',()=>{
  const c=chat();let p=c.send('从呼和浩特出发，周末研学28天包含往返，注重实践'),scope=c.store.scope(identity);
  p=c.store.record(scope,p.taskId,{role:'02',status:'draft',data:{candidates:[{city:'北京'}]}});c.store.patch(scope,{travelDate:'20号'},c.store.snapshot(scope).revision);
  p=c.send('要不去霍林郭勒吧');assert.equal(c.state().requirements.destination,'霍林郭勒');assert.equal(c.state().requirements.travelDate,undefined);assert.match(p.replyText,/几月20号/);assert.equal(c.state().requirements.tripDays,28);c.close();
});

test('手填县级城市及口语选择不受候选名单限制，否定及换一批不是城市',()=>{
  for(const [answer,city] of [['要不去霍林郭勒吧','霍林郭勒'],['那就阿尔山吧','阿尔山'],['根河','根河'],['去额尔古纳可以吗','额尔古纳'],['1','北京'],['不去北京',null],['不是北京',null],['北京或西安',null],['换一批',null],['帮我推荐',null]]){
    const c=chat();let p=c.send('从呼和浩特出发，周末研学28天包含往返，注重实践'),scope=c.store.scope(identity);
    const first=c.store.record(scope,p.taskId,{role:'02',status:'draft',data:{candidates:[{city:'北京'}]}});c.store.record(scope,first.taskId,{role:'02',status:'draft',data:{candidates:[]}});p=c.send(answer);
    assert.equal(c.state().requirements.destination,city||undefined,answer);assert.equal(c.state().confirmedDestination,Boolean(city),answer);c.close();
  }
});

test('需求模型连续格式失败时只用已验证输入恢复，标明来源且重发幂等',()=>{
  const c=chat();let p=c.send('从呼和浩特出发，2026年11月20日研学28天包含往返，注重实践'),scope=c.store.scope(identity);
  c.store.record(scope,p.taskId,{role:'02',status:'draft',data:{candidates:[{city:'北京'}]}});
  p=c.store.begin(identity,'要不去霍林郭勒吧','city-failed',{entryMode:'continue',tripId:p.tripId});const taskId=p.taskId;
  for(let i=1;i<=3;i++){
    assert.throws(()=>c.store.record(scope,taskId,'{"role":"01"'),e=>e.code==='MODEL_JSON_INVALID');
    p=c.store.retryTask(scope,taskId,'模型没有返回合法JSON。');
  }
  assert.equal(p.roleId,'02');const s=c.state();assert.equal(s.requirements.destination,'霍林郭勒');assert.equal(s.artifacts['01'].executionSource,'validated_input_rules');assert.equal(s.artifacts['01'].result.data.recovery.kind,'validated_input_rules');assert.equal(s.requirements.budget,undefined);
  const repeated=c.store.retryTask(scope,taskId,'重复回传');assert.equal(repeated.taskId,p.taskId);assert.equal(c.store.db.prepare('SELECT count(*) AS n FROM task_diagnostics WHERE task_id=?').get(taskId).n,3);
  p=c.store.record(scope,p.taskId,{role:'02',status:'draft',data:{}});assert.equal(p.roleId,'04');assert.equal(c.state().preScenicTransport,true);c.close();
});

test('需求模型格式失败且条件不足时只追问，不生成城市或价格',()=>{
  const c=chat();let p=c.store.begin(identity,'呼和浩特出发 后台出发 研学28天','partial-failed',{entryMode:'start'}),scope=c.store.scope(identity),id=p.taskId;
  for(let i=0;i<3;i++)p=c.store.retryTask(scope,id,'模型没有返回合法JSON。');
  assert.equal(p.done,true);assert.equal(p.status,'needs_input');assert.match(p.replyText,/后台出发.*后天出发/);assert.equal(c.state().requirements.tripDays,28);assert.equal(c.state().requirements.destination,undefined);assert.equal(c.state().requirements.travelDate,undefined);c.close();
});

test('用户原例：保留呼和浩特和5天，只确认后台是否后天及是否含往返',()=>{
  const c=chat(),p=c.send('呼和浩特出发 后台出发 研学5天',{travelDate:'后天',travelDateExact:'2026-11-14',tripDays:2,groupSize:17,budget:'人均450元',budgetLimit:450,travelTimeIncluded:true,studyDirection:'研学'});
  const s=c.state();assert.equal(s.requirements.departCity,'呼和浩特');assert.equal(s.requirements.tripDays,5);
  for(const field of ['travelDate','travelDateExact','groupSize','budget','budgetLimit','travelTimeIncluded','studyDirection'])assert.equal(s.requirements[field],undefined,field);
  assert.match(p.replyText,/已记录：呼和浩特出发，研学5天/);assert.match(p.replyText,/后台出发.*后天出发/);assert.match(p.replyText,/这5天包含往返/);
  assert.equal(p.done,true);assert.equal(s.run.cursor,1);assert.equal(s.awaiting.questionSpecs.length,2);c.close();
});

test('明说后天、五天、包含来回不重复询问；相对日期不推算成年月日',()=>{
  const c=chat(),p=c.send('从呼和浩特出发，后天上午十点出发，研学五天，五天包括来回交通。');
  const r=c.state().requirements;assert.equal(r.tripDays,5);assert.equal(r.travelDate,'后天上午十点');assert.equal(r.travelTimeIncluded,true);assert.equal(r.travelDateExact,undefined);
  assert.doesNotMatch(p.replyText,/什么时候|几天|包含往返/);c.close();
});

test('两个确认问题收到一个是，不能同时确认日期和往返口径',()=>{
  const c=chat();c.send('呼和浩特出发 后台出发 研学5天');const p=c.send('是');const s=c.state();
  assert.equal(s.requirements.travelDate,undefined);assert.equal(s.requirements.travelTimeIncluded,undefined);assert.ok(s.pendingClarifications.travelDate);assert.match(p.replyText,/不能对应到具体条件/);
  c.send('是后天出发，这5天不含往返交通');assert.equal(c.state().requirements.travelDate,'后天');assert.equal(c.state().requirements.travelTimeIncluded,false);assert.equal(c.state().pendingClarifications.travelDate,undefined);c.close();
});

test('单独回答包含只确认往返，不顺便批准疑似错字；随后是只确认日期',()=>{
  const c=chat();c.send('呼和浩特出发 后台出发 研学5天');let p=c.send('包含');
  assert.equal(c.state().requirements.travelTimeIncluded,true);assert.equal(c.state().requirements.travelDate,undefined);assert.match(p.replyText,/后台出发.*后天出发/);
  p=c.send('是');assert.equal(c.state().requirements.travelDate,'后天');assert.equal(c.state().pendingClarifications.travelDate,undefined);assert.doesNotMatch(p.replyText,/什么时候|后台|后天出发.*吗/);c.close();
});

test('否认提议后询问真实日期，不循环重复猜后天',()=>{
  const c=chat();c.send('呼和浩特出发 后台出发 研学5天含往返',{studyDirection:'文化研学'});const p=c.send('不是');
  assert.equal(c.state().requirements.travelDate,undefined);assert.equal(c.state().pendingClarifications.travelDate,undefined);assert.match(p.replyText,/什么时候出发/);assert.doesNotMatch(p.replyText,/后台|后天/);
  c.send('明天出发');assert.equal(c.state().requirements.travelDate,'明天');c.close();
});

test('已识别日期天数时缺项只问剩余字段，单个布尔问题支持对',()=>{
  const c=chat();let p=c.send('从呼和浩特出发，周末研学五天，文化方向',{studyDirection:'文化'});assert.equal(c.state().awaiting.questionSpecs.length,1);assert.match(p.replyText,/这5天包含往返/);
  p=c.send('对');assert.equal(c.state().requirements.travelTimeIncluded,true);assert.equal(c.state().requirements.travelDate,'周末');assert.equal(p.roleId,'02');c.close();
});

test('呼市规范化；城市疑似错字先确认，明确回答后才保存',()=>{
  const a=chat();a.send('从呼市出发，明天研学五天');assert.equal(a.state().requirements.departCity,'呼和浩特');a.close();
  const b=chat();let p=b.send('从呼和好特出发，明天研学五天',{departCity:'呼和浩特'});assert.equal(b.state().requirements.departCity,undefined);assert.match(p.replyText,/呼和好特.*呼和浩特/);
  b.send('是呼和浩特');assert.equal(b.state().requirements.departCity,'呼和浩特');assert.equal(b.state().pendingClarifications.departCity,undefined);b.close();
});

test('明确纠正日期和人数时使用纠正值，不采纳被否认的值',()=>{
  const c=chat();c.send('从北京出发，不是后天，是明天；人数不是二十人，是十八人；研学三天不含往返');
  const r=c.state().requirements;assert.equal(r.travelDate,'明天');assert.equal(r.groupSize,18);assert.equal(r.tripDays,3);assert.equal(r.travelTimeIncluded,false);c.close();
});

test('非法日期不自动顺延，后续更正后才产生精确日期',()=>{
  const c=chat();let p=c.send('从北京出发，2026年2月30日出发，研学5天',{travelDate:'2026-03-02',travelDateExact:'2026-03-02'});
  assert.equal(c.state().requirements.travelDate,undefined);assert.equal(c.state().requirements.travelDateExact,undefined);assert.match(p.replyText,/2月30日.*不是有效日期/);
  c.send('改为2026年3月1日出发');assert.equal(c.state().requirements.travelDateExact,'2026-03-01');assert.equal(c.state().requirements.tripDays,5);c.close();
});

test('两个备选日期不能取第一个，明确选定后才写入',()=>{
  const c=chat();let p=c.send('从北京出发，明天或后天出发，研学5天',{travelDate:'明天'});assert.equal(c.state().requirements.travelDate,undefined);assert.match(p.replyText,/明天.*后天.*哪一天/);
  c.send('后天');assert.equal(c.state().requirements.travelDate,'后天');c.close();
});

test('返校日期不能被当成出发日期；日期范围保留首日',()=>{
  assert.deepEqual(dateEvidence('2026年11月15日18点前必须返校'),[]);
  const c=chat();let p=c.send('从北京出发，2026年11月15日18点前必须返校，研学两天',{travelDate:'2026年11月15日'});assert.equal(c.state().requirements.travelDate,undefined);assert.match(p.replyText,/什么时候出发/);c.close();
  const d=chat();d.send('从北京出发，2026年11月14日至15日研学两天');assert.equal(d.state().requirements.travelDateExact,'2026-11-14');d.close();
});

test('未说明人均或总额时确认预算口径；全团总额短答可以补全',()=>{
  const c=chat();let p=c.send('从北京出发，周末研学5天，预算500元',{budgetBasis:'per_person',budgetLimit:500});
  assert.equal(c.state().requirements.budget,'预算500元');assert.equal(c.state().requirements.budgetBasis,undefined);assert.equal(c.state().requirements.budgetLimit,undefined);assert.match(p.replyText,/每人预算.*全团总预算/);
  c.send('全团总额');assert.equal(c.state().requirements.budgetBasis,'group_total');assert.equal(c.state().requirements.budget,'预算500元');c.close();
});

test('人均不超过五百元与约五百元区分：不把约数当硬上限',()=>{
  const a=chat();a.send('从北京出发，明天研学五天，人均不超过五百元');assert.equal(a.state().requirements.budgetLimit,500);assert.equal(a.state().requirements.budgetBasis,'per_person');a.close();
  const b=chat();b.send('从北京出发，明天研学五天，人均五百元左右',{budgetLimit:500});assert.equal(b.state().requirements.budgetBasis,'per_person');assert.equal(b.state().requirements.budgetLimit,undefined);b.close();
});

test('人数和天数区间保持待确认，不自动取范围上限',()=>{
  const c=chat();let p=c.send('从北京出发，明天，20到30人，研学2到3天',{groupSize:30,tripDays:3});const s=c.state();
  assert.equal(s.requirements.groupSize,undefined);assert.equal(s.requirements.tripDays,undefined);assert.ok(s.pendingClarifications.groupSize);assert.ok(s.pendingClarifications.tripDays);assert.match(p.replyText,/范围/);c.close();
});

test('明确说未定会撤回旧人数和预算，其他已知条件继续保留',()=>{
  const c=chat();c.send('从北京出发，明天研学5天，二十名师生，人均不超过500元');c.send('人数没定，预算未定',{groupSize:20,budget:'人均500元',budgetBasis:'per_person',budgetLimit:500});
  const r=c.state().requirements;assert.equal(r.groupSize,undefined);assert.equal(r.budget,undefined);assert.equal(r.budgetBasis,undefined);assert.equal(r.budgetLimit,undefined);assert.equal(r.departCity,'北京');assert.equal(r.tripDays,5);c.close();
});

test('一个明确的天数问题支持无单位数字，选项编号不能混当人数或天数',()=>{
  const c=chat();c.send('从北京出发，明天，文化方向',{studyDirection:'文化'});assert.equal(c.state().awaiting.questionSpecs.length,1);c.send('5');assert.equal(c.state().requirements.tripDays,5);c.close();
  const d=chat();d.send('从北京出发，明天研学2天含往返，文化方向',{studyDirection:'文化'});const s=d.state();s.awaiting={kind:'destination',options:[{city:'包头'}]};const scope=d.store.scope(identity),row=d.store.load(scope);d.store.save(scope,s,row.revision);
  d.send('1');assert.equal(d.state().requirements.destination,'包头');assert.equal(d.state().requirements.tripDays,2);assert.equal(d.state().requirements.groupSize,undefined);d.close();
});

test('是否包含是提问或未决定，不是用户确认包含；后台设置不是日期错字',()=>{
  const c=chat();c.send('从北京出发，明天研学5天，是否包含往返还没定',{travelTimeIncluded:true});assert.equal(c.state().requirements.travelTimeIncluded,undefined);assert.ok(c.state().pendingClarifications.travelTimeIncluded);c.close();
  const d=chat();d.send('查看后台出发地设置');assert.equal(d.state().pendingClarifications.travelDate,undefined);d.close();
});

test('模型澄清必须引用当前原话，不能给明确周末制造新的歧义',()=>{
  const c=chat();c.send('从北京出发，周末研学5天',{}, {clarifications:[{field:'travelDate',kind:'typo',raw:'周末',suggestion:'本周六',question:'你是本周六出发吗？'},{field:'groupSize',kind:'conflict',raw:'20人',question:'到底多少人？'}]});
  assert.equal(c.state().requirements.travelDate,'周末');assert.equal(c.state().pendingClarifications.travelDate,undefined);assert.equal(c.state().pendingClarifications.groupSize,undefined);c.close();
});

test('师生分项可以合计，其中关系不重复加人数',()=>{
  const a=chat();a.send('从北京出发，明天研学5天，二十名学生和两位老师');assert.equal(a.state().requirements.groupSize,22);a.close();
  const b=chat();b.send('从北京出发，明天研学5天，二十名师生，其中两位老师');assert.equal(b.state().requirements.groupSize,20);b.close();
});

test('两个出发地待确认，不自动取最后一座城市',()=>{
  const c=chat();const p=c.send('呼和浩特出发，北京出发，明天研学5天',{departCity:'北京'});assert.equal(c.state().requirements.departCity,undefined);assert.match(p.replyText,/呼和浩特.*北京.*哪座城市/);c.close();
});

test('只纠正人数不能同时替用户选择两个备选日期',()=>{
  const c=chat();c.send('从北京出发，明天或后天出发，研学5天，人数不是20人，是18人');assert.equal(c.state().requirements.groupSize,18);assert.equal(c.state().requirements.travelDate,undefined);assert.ok(c.state().pendingClarifications.travelDate);c.close();
});

test('明确把5天改成7天、20人改18人，直接更新而不制造冲突',()=>{
  const c=chat();c.send('从北京出发，明天研学5天，20人');c.send('把5天改成7天，20人改18人');assert.equal(c.state().requirements.tripDays,7);assert.equal(c.state().requirements.groupSize,18);assert.equal(c.state().pendingClarifications.tripDays,undefined);assert.equal(c.state().pendingClarifications.groupSize,undefined);c.close();
});

test('当前行程仅修改预算金额时，保留已确认人均口径',()=>{
  const c=chat();c.send('从北京出发，明天研学5天，人均不超过500元');c.send('预算改为450元');assert.equal(c.state().requirements.budgetBasis,'per_person');assert.equal(c.state().pendingClarifications.budgetBasis,undefined);assert.equal(c.state().requirements.budget,'预算改为450元');c.close();
});

test('预算是否含交通费，不等于天数是否含交通时间',()=>{
  const c=chat();const p=c.send('从北京出发，明天研学5天，人均预算500元包含交通费',{travelTimeIncluded:true});assert.equal(c.state().requirements.travelTimeIncluded,undefined);assert.match(p.replyText,/这5天包含往返交通时间/);c.close();
});

test('时间口径短答都算、另算正确绑定，不改日期',()=>{
  const c=chat();c.send('从北京出发，明天研学5天');c.send('都算');assert.equal(c.state().requirements.travelTimeIncluded,true);assert.equal(c.state().requirements.travelDate,'明天');c.close();
  const d=chat();d.send('从北京出发，明天研学5天');d.send('另算');assert.equal(d.state().requirements.travelTimeIncluded,false);d.close();
});

test('否定重复和生成方式不能被肯定子串吞掉；按最后明确更正保留模式',()=>{
  const c=chat();c.send('从北京出发，周末研学5天包含往返，注重实践，允许重复场馆，请直接生成讨论草案');
  c.send('不允许重复场馆，不要直接生成草案，先让我逐日确认',{allowRepeatSites:true,planningMode:'draft'});
  assert.equal(c.state().requirements.allowRepeatSites,false);assert.equal(c.state().requirements.planningMode,'guided');
  c.send('不要逐日确认，直接生成草案');assert.equal(c.state().requirements.planningMode,'draft');c.close();
});

test('返校截止与出发日期严格分离，否定、取消和改期不会保留相反旧要求',()=>{
  const c=chat();c.send('从北京出发，2026年11月20日研学5天包含往返，注重实践，返校截止为2026年11月24日18:00');
  assert.equal(c.state().requirements.travelDateExact,'2026-11-20');assert.equal(c.state().requirements.returnBy,'2026年11月24日18:00');
  c.send('不是2026年11月24日18点前返校，改为2026年11月25日17点前返校');assert.equal(c.state().requirements.returnBy,'2026年11月25日17点前返校');assert.equal(c.state().requirements.travelDateExact,'2026-11-20');
  c.send('取消返校截止',{returnBy:'2026年11月25日17点前返校'});assert.equal(c.state().requirements.returnBy,undefined);c.close();
});

test('返校日号保留并追问月份，非法返校日期和时刻不当有效截止',()=>{
  const c=chat();let p=c.send('从北京出发，2026年11月20日研学5天包含往返，注重实践，25号18点前返校');assert.equal(c.state().requirements.returnBy,undefined);assert.match(p.replyText,/返校.*25号.*几月25号/);
  p=c.send('2026年11月');assert.equal(c.state().requirements.returnBy,'2026年11月25号18点前返校');assert.equal(c.state().requirements.travelDateExact,'2026-11-20');c.close();
  for(const value of ['2026年2月30日18点前返校','2026年11月25日18:70前返校','2026年11月25日25点前返校']){
    const a=chat();p=a.send('从北京出发，明天研学5天包含往返，注重实践，'+value,{returnBy:value});assert.equal(a.state().requirements.returnBy,undefined,value);assert.ok(a.state().pendingClarifications.returnBy);assert.match(p.replyText,/返校日期或时刻/);a.close();
  }
});

test('明确否定旧人数、日期和预算后追问新值，不把否定对象保存为事实',()=>{
  const c=chat();c.send('从北京出发，周末研学5天包含往返，20人，人均不超过500元，注重实践');
  c.send('人数不是20人，不要周末，预算不是500元',{groupSize:20,travelDate:'周末',budget:'预算不是500元',budgetLimit:500});
  const r=c.state().requirements;assert.equal(r.groupSize,undefined);assert.equal(r.travelDate,undefined);assert.equal(r.budget,undefined);assert.equal(r.budgetLimit,undefined);assert.equal(r.tripDays,5);
  c.send('改为2026年11月20日出发，人数18人，人均不超过450元');assert.equal(c.state().requirements.groupSize,18);assert.equal(c.state().requirements.travelDateExact,'2026-11-20');assert.equal(c.state().requirements.budgetLimit,450);c.close();
});

test('是否含往返的明确更正取纠正值，相反未定表述仍追问；方向是也能复合短答',()=>{
  const c=chat();c.send('从北京出发，明天研学5天');c.send('包括，方向是动手实践');assert.equal(c.state().requirements.travelTimeIncluded,true);assert.match(c.state().requirements.studyDirection,/动手实践/);
  c.send('原来包括往返，改为不包括往返');assert.equal(c.state().requirements.travelTimeIncluded,false);c.send('不包括往返改为包含往返');assert.equal(c.state().requirements.travelTimeIncluded,true);c.close();
  const a=chat();a.send('从北京出发，明天研学5天，包含往返，但又不包括往返');assert.equal(a.state().requirements.travelTimeIncluded,undefined);assert.ok(a.state().pendingClarifications.travelTimeIncluded);a.close();
});

test('未提及的交通方式、学段、地址、方向和偏好不能由模型编造或偷偷覆盖',()=>{
  const c=chat();c.send('从北京出发，明天研学5天包含往返，注重实践，20人',{transportMode:'飞机',studentStage:'小学',schoolNameOrAddress:'虚构学校',preference:['不要购物']});
  let r=c.state().requirements;assert.equal(r.transportMode,undefined);assert.equal(r.studentStage,undefined);assert.equal(r.schoolNameOrAddress,undefined);assert.equal(r.preference,undefined);
  c.send('我们想坐高铁或者飞机都可以，学生是高中生，从北京大学校门集合，偏好不要购物',{studentStage:'高中',schoolNameOrAddress:'北京大学校门',preference:['不要购物']});
  r=c.state().requirements;assert.equal(r.transportMode,'我们想坐高铁或者飞机都可以');assert.equal(r.studentStage,'高中生');assert.equal(r.schoolNameOrAddress,'北京大学校门');assert.deepEqual(r.preference,['不要购物']);
  c.send('人数改成18人',{transportMode:'大巴',studentStage:'小学',schoolNameOrAddress:'虚构学校',studyDirection:'历史',preference:[]});r=c.state().requirements;assert.equal(r.transportMode,'我们想坐高铁或者飞机都可以');assert.equal(r.studentStage,'高中生');assert.equal(r.schoolNameOrAddress,'北京大学校门');assert.equal(r.studyDirection,'注重实践');assert.deepEqual(r.preference,['不要购物']);c.close();
});

test('不坐飞机不能写成飞机偏好；肯定备选与交通费用口径保持分离',()=>{
  const c=chat();c.send('从北京出发，明天研学5天包含往返，注重实践，想坐飞机');assert.equal(c.state().requirements.transportMode,'想坐飞机');
  c.send('不要坐飞机，坐高铁或者包车',{transportMode:'飞机'});assert.equal(c.state().requirements.transportMode,'坐高铁或者包车');assert.ok(c.state().requirements.preference.includes('不要坐飞机'));c.close();
  const a=chat();a.send('从北京出发，明天研学5天包含往返，注重实践，人均500元含飞机票钱',{transportMode:'飞机'});assert.equal(a.state().requirements.transportMode,undefined);a.close();
  const b=chat();b.send('从北京出发，明天研学5天包含往返，注重实践，别推荐航空博物馆',{transportMode:'航空'});assert.equal(b.state().requirements.transportMode,undefined);b.close();
});

test('R10：独立日期不会一起变成出发备选，模型也不能把返程短答覆盖去程',()=>{
 const state={requirements:{departCity:'呼和浩特',destination:'包头',tripDays:3,travelTimeIncluded:false},pendingClarifications:{},unknownFields:{}};
 const message='2026年11月20日出发，2026年11月21日9点到达包头，2026年11月22日开始研学，2026年11月25日15点离开包头返程，2026年11月26日18点前返校';
 const parsed=analyzeTurn(state,message);assert.equal(parsed.facts.travelDate,'2026年11月20日');assert.equal(parsed.facts.activityStartDateExact,'2026-11-22');assert.equal(parsed.facts.returnDateExact,'2026-11-25');assert.equal(parsed.pending.travelDate,undefined);assert.equal(parsed.facts.returnBy,'2026年11月26日18点前返校');assert.deepEqual(dateEvidence(message,{state}).map(x=>x.exact),['2026-11-20']);
 const replyState={...state,awaiting:{questionSpecs:[{field:'returnDate',kind:'open'}]}};const turn=analyzeTurn(replyState,'2026年11月25日');const safe=guardedPatch({...replyState,turnInterpretation:turn,pendingClarifications:turn.pending},{travelDate:'2026年11月25日',returnDateExact:'2026-11-25'},'2026年11月25日');
 assert.equal(safe.travelDate,undefined);assert.equal(safe.returnDateExact,'2026-11-25');
});
test('R10：未定原话不填exact，补足明确年份后只更新被问的日期',()=>{
 const state={requirements:{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',tripDays:3,travelTimeIncluded:false},pendingClarifications:{},unknownFields:{}};
 const first=analyzeTurn(state,'11月25日返程');assert.equal(first.facts.returnDate,'11月25日');assert.equal(first.facts.returnDateExact,undefined);assert.equal(first.pending.returnDate.kind,'date_missing_year');
 const next=analyzeTurn({...state,pendingClarifications:first.pending,awaiting:{questionSpecs:[{field:'returnDate',kind:'open'}]}},'2026年');assert.equal(next.facts.returnDateExact,'2026-11-25');assert.equal(next.facts.travelDate,undefined);assert.equal(next.pending.returnDate,undefined);
 const unknown=analyzeTurn({...state,pendingClarifications:first.pending},'返程日期还没定');assert.ok(unknown.clearFields.includes('returnDateExact'));assert.equal(unknown.pending.returnDate,undefined);assert.equal(unknown.unknown.returnDate,true);
});
test('R10：交通及路线阶段分别补问实际返程和第一研学日，不在所有初始需求硬问',()=>{
 const state={requirements:{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',tripDays:1,travelTimeIncluded:false,studyDirection:'实践'},pendingClarifications:{},unknownFields:{}};
 assert.equal(requirementQuestions(state).specs.length,0);
 const transport=requirementQuestions(state,{stage:'transport'});assert.equal(transport.specs[0].field,'returnDate');assert.match(transport.reply,/实际从目的地出发返程/);assert.doesNotMatch(transport.reply,/第一研学日/);
 const route=requirementQuestions(state,{stage:'route'});assert.equal(route.specs[0].field,'activityStartDate');assert.match(route.reply,/不一定是去程出发日/);
});
test('R10：模型不能把去程同一原文另当研学开始、返程或抵达时刻',()=>{
 const state={requirements:{departCity:'呼和浩特'},pendingClarifications:{},unknownFields:{}};const message='2026年11月20日出发';const turn=analyzeTurn(state,message);
 const safe=guardedPatch({...state,turnInterpretation:turn},{returnDate:'2026年11月20日',returnDateExact:'2026-11-20',activityStartDate:'2026年11月20日',activityStartDateExact:'2026-11-20',arrivalAt:message,departureAt:message},message);
 for(const field of ['returnDate','returnDateExact','activityStartDate','activityStartDateExact','arrivalAt','departureAt'])assert.equal(safe[field],undefined,field);
});
test('预算按财务语义分句：人数总共不充当预算或团体口径',()=>{
 const a=chat();a.send('从北京出发，周末研学2天包含往返，注重实践，总共20名师生。',{budget:'总共20名师生',budgetBasis:'group_total',budgetLimit:20});let r=a.state().requirements;assert.equal(r.groupSize,20);assert.equal(r.budget,undefined);assert.equal(r.budgetBasis,undefined);assert.equal(r.budgetLimit,undefined);a.close();
 const b=chat();const p=b.send('从北京出发，周末研学2天包含往返，注重实践，总共20名师生，人均不超过500元。');r=b.state().requirements;assert.equal(r.groupSize,20);assert.equal(r.budget,'人均不超过500元');assert.equal(r.budgetBasis,'per_person');assert.equal(r.budgetLimit,500);assert.equal(b.state().pendingClarifications.budgetBasis,undefined);assert.doesNotMatch(p.replyText,/团体金额|每人预算.*全团/);b.close();
});
test('人数和预算在同一句也只从预算标签后的金额取值，省略元仍有效',()=>{
 const a=chat();a.send('从北京出发，周末研学2天包含往返，注重实践，20人预算总额5000');const r=a.state().requirements;assert.equal(r.groupSize,20);assert.equal(r.budget,'预算总额5000');assert.equal(r.budgetBasis,'group_total');assert.equal(r.budgetLimit,undefined);a.close();
 const b=chat();b.send('从北京出发，周末研学2天包含往返，注重实践，预算不超过500');assert.equal(b.state().requirements.budget,'预算不超过500');assert.equal(b.state().requirements.budgetLimit,500);assert.equal(b.state().requirements.budgetBasis,undefined);assert.ok(b.state().pendingClarifications.budgetBasis);b.close();
 const c=chat();c.send('从北京出发，周末研学2天包含往返，注重实践，人均预算不超过500');assert.equal(c.state().requirements.budgetBasis,'per_person');assert.equal(c.state().requirements.budgetLimit,500);c.send('把预算改成人均450');assert.equal(c.state().requirements.budgetBasis,'per_person');assert.equal(c.state().requirements.budget,'把预算改成人均450');assert.equal(c.state().requirements.budgetLimit,undefined);c.close();
});
test('局部门票餐费有价格或预算字样也不变成全程预算，不追问整体口径',()=>{
 for(const phrase of ['门票20元','餐费每人50元','每人门票20元','门票预算不超过20元','住宿预算每人100元']){
  const c=chat();const p=c.send('从北京出发，周末研学2天包含往返，注重实践，'+phrase,{budget:phrase,budgetBasis:'per_person',budgetLimit:20});const r=c.state().requirements;assert.equal(r.budget,undefined,phrase);assert.equal(r.budgetBasis,undefined,phrase);assert.equal(r.budgetLimit,undefined,phrase);assert.equal(c.state().pendingClarifications.budgetBasis,undefined,phrase);assert.doesNotMatch(p.replyText,/每人预算.*全团总预算/,phrase);c.close();
 }
});
test('局部费用未知或报价更新不清空已确认全程预算，只有明确总预算更新才改',()=>{
 const c=chat();c.send('从北京出发，周末研学2天包含往返，注重实践，人均预算不超过500元');c.send('门票20元，餐费50元，住宿费用还没定，餐饮预算未定。',{budget:'门票20元',budgetBasis:'group_total',budgetLimit:20});let r=c.state().requirements;assert.equal(r.budget,'人均预算不超过500元');assert.equal(r.budgetLimit,500);assert.equal(r.budgetBasis,'per_person');c.send('预算改为450元');r=c.state().requirements;assert.equal(r.budget,'预算改为450元');assert.equal(r.budgetBasis,'per_person');assert.equal(r.budgetLimit,undefined);c.close();
});
test('预算口径短答只认口径回答，不把总共人数当作团体确认',()=>{
 const c=chat();c.send('从北京出发，周末研学2天包含往返，注重实践，预算500');assert.ok(c.state().pendingClarifications.budgetBasis);c.send('总共20名师生',{budgetBasis:'group_total'});assert.equal(c.state().requirements.budgetBasis,undefined);assert.ok(c.state().pendingClarifications.budgetBasis);c.send('全团总额');assert.equal(c.state().requirements.budgetBasis,'group_total');assert.equal(c.state().requirements.budget,'预算500');c.close();
});

test('返程日期未知只撤回返程字段，先按天数出草案延期缺失日期但不清已知去程',()=>{
 const state={requirements:{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',tripDays:3,travelTimeIncluded:false,studyDirection:'实践'},pendingClarifications:{},unknownFields:{},awaiting:{kind:'date_window',role:'04',questionSpecs:[{field:'returnDate',kind:'open',question:'实际返程是哪天？'}]}};
 const turn=analyzeTurn(state,'返程日期暂时不确定，先按天数出草案');assert.equal(turn.facts.planningMode,'draft');assert.equal(turn.unknown.returnDate,true);assert.equal(turn.unknown.travelDate,undefined);assert.ok(turn.clearFields.includes('returnDateExact'));assert.ok(!turn.clearFields.includes('travelDateExact'));assert.equal(turn.deferredFields.returnDate,true);assert.equal(turn.deferredFields.activityStartDate,true);
 const after={...state,requirements:{...state.requirements,...turn.facts},unknownFields:turn.unknown,pendingClarifications:turn.pending,deferredFields:turn.deferredFields};assert.equal(requirementQuestions(after,{stage:'transport'}).specs.length,0);assert.equal(requirementQuestions(after,{stage:'route'}).specs.length,0);assert.equal(after.requirements.returnDateExact,undefined);assert.equal(after.requirements.activityStartDateExact,undefined);
});

test('两个日期问题回复都还没定可共同延期，月份追问不重复，也不猜实际返程',()=>{
 const state={requirements:{departCity:'呼和浩特',destination:'包头',travelDate:'11月20日',tripDays:3,travelTimeIncluded:false,studyDirection:'实践'},pendingClarifications:{travelDate:{field:'travelDate',raw:'11月20日',kind:'date_missing_year',question:'是哪一年？'}},unknownFields:{},awaiting:{kind:'date_window',role:'04',questionSpecs:[{field:'travelDate',kind:'open'},{field:'returnDate',kind:'open'}]}};
 const turn=analyzeTurn(state,'都还没定，先按天数出草案');assert.equal(turn.unknown.travelDate,true);assert.equal(turn.unknown.returnDate,true);assert.equal(turn.pending.travelDate,undefined);assert.equal(turn.deferredFields.travelDate,true);assert.equal(turn.deferredFields.returnDate,true);assert.equal(turn.facts.returnDate,undefined);assert.equal(turn.facts.returnDateExact,undefined);
 const r={...state.requirements,...turn.facts};for(const field of turn.clearFields)delete r[field];const after={...state,requirements:r,pendingClarifications:turn.pending,unknownFields:turn.unknown,deferredFields:turn.deferredFields};assert.equal(requirementQuestions(after,{stage:'transport'}).specs.length,0);assert.equal(require('./travel-dates.cjs').transportWindow(r),null);
});

test('先草案不能隐去非法日期或已知日期矛盾；明确撤回为未知后才可延期',()=>{
 const invalid={requirements:{departCity:'呼和浩特',tripDays:3,travelTimeIncluded:false,studyDirection:'实践',planningMode:'draft'},pendingClarifications:{travelDate:{field:'travelDate',raw:'2026年2月30日',kind:'date_invalid',question:'日期无效，请确认。'}},unknownFields:{},deferredFields:{travelDate:true},awaiting:{kind:'date_window',role:'04',questionSpecs:[{field:'travelDate',kind:'open'}]}};
 let turn=analyzeTurn(invalid,'先按天数出草案');assert.equal(turn.deferredFields.travelDate,undefined);let after={...invalid,requirements:{...invalid.requirements,...turn.facts},pendingClarifications:turn.pending,unknownFields:turn.unknown,deferredFields:turn.deferredFields};assert.ok(requirementQuestions(after,{stage:'transport'}).specs.some(q=>q.field==='travelDate'));
 turn=analyzeTurn(invalid,'日期暂时不确定，先按天数出草案');assert.equal(turn.pending.travelDate,undefined);assert.equal(turn.unknown.travelDate,true);assert.equal(turn.deferredFields.travelDate,true);
 const wrong={requirements:{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',returnDate:'2026年11月19日',returnDateExact:'2026-11-19',tripDays:3,travelTimeIncluded:false,studyDirection:'实践',planningMode:'draft'},pendingClarifications:{},unknownFields:{},deferredFields:{returnDate:true,activityStartDate:true}};
 for(const stage of ['transport','route']){const collected=requirementQuestions(wrong,{stage});assert.ok(collected.specs.some(q=>q.field==='returnDate'&&/早于/.test(q.question)),stage);}
});

test('延期后给完整日期恢复各字段验证，净研学天数仍不替用户生成返程日期',()=>{
 const state={requirements:{departCity:'呼和浩特',destination:'包头',tripDays:3,travelTimeIncluded:false,studyDirection:'实践',planningMode:'draft'},pendingClarifications:{},unknownFields:{travelDate:true,returnDate:true,activityStartDate:true},deferredFields:{travelDate:true,returnDate:true,activityStartDate:true}};
 const turn=analyzeTurn(state,'2026年11月20日出发，2026年11月21日开始研学，2026年11月25日返程');for(const field of ['travelDate','returnDate','activityStartDate']){assert.equal(turn.deferredFields[field],undefined,field);assert.equal(turn.unknown[field],undefined,field);}
 const r={...state.requirements,...turn.facts};r.travelDateExact='2026-11-20';assert.equal(r.returnDateExact,'2026-11-25');assert.equal(r.activityStartDateExact,'2026-11-21');assert.equal(require('./travel-dates.cjs').validateTravelWindow(r).ok,true);
 const next=analyzeTurn({...state,requirements:r,deferredFields:turn.deferredFields,unknownFields:turn.unknown},'2026年11月19日返程');const after={...state,requirements:{...r,...next.facts},deferredFields:next.deferredFields,unknownFields:next.unknown,pendingClarifications:next.pending};assert.ok(requirementQuestions(after,{stage:'transport'}).specs.some(q=>q.field==='returnDate'&&/早于/.test(q.question)));
 const onlyFrom=analyzeTurn(state,'2026年11月20日出发');assert.equal(onlyFrom.facts.returnDateExact,undefined);assert.equal(require('./travel-dates.cjs').transportWindow({...state.requirements,...onlyFrom.facts,travelDateExact:'2026-11-20'}),null);
});

test('别的字段未定不误撤回正在询问的日期，模型不能重造已延期未知日期的澄清',()=>{
 const state={requirements:{departCity:'呼和浩特',travelDate:'周末',tripDays:3,travelTimeIncluded:false,studyDirection:'实践',planningMode:'draft'},pendingClarifications:{},unknownFields:{},awaiting:{questionSpecs:[{field:'travelDate',kind:'open'}]}};
 let turn=analyzeTurn(state,'预算未定');assert.equal(turn.unknown.travelDate,undefined);assert.ok(!turn.clearFields.includes('travelDate'));
 const c=chat();c.send('从呼和浩特出发，研学3天不含往返，注重实践，日期暂时不确定，先按天数出草案。',{}, {clarifications:[{field:'travelDate',raw:'日期暂时不确定',kind:'alternatives',question:'你准备哪一天出发？'}]});assert.equal(c.state().pendingClarifications.travelDate,undefined);assert.equal(c.state().unknownFields.travelDate,true);assert.doesNotMatch(c.state().lastReply,/哪一天出发|什么时候出发/);c.close();
});
