'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {Store}=require('./core.cjs');
const id={tenantId:'353067',actorId:'audience-integration-only',conversationId:'synthetic-no-network'};
const output=(role,data={})=>({role,status:'draft',reply:'仅合成状态协议回包，不是实际模型或出行验收',questions:[],data});
const basics='2026年11月20日从呼和浩特出发去包头，研学2天包含往返，注重实践，已选择合成实践馆。请直接生成讨论草案。';
function chat(){
 const store=new Store(':memory:','audience-integration-secret-0000000000000000'),scope=store.scope(id);let packet=null,n=0;
 return {store,scope,get packet(){return packet;},state:()=>store.snapshot(scope).state,
  send(message){packet=store.begin(id,message,'audience-message-'+(++n),packet?{entryMode:'continue',tripId:packet.tripId}:{entryMode:'start'});return packet;},
  complete(data={}){assert.equal(packet.done,false,'预期是待执行角色任务');packet=store.record(scope,packet.taskId,output(packet.roleId,data));return packet;},
  request(){return JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(packet.taskId).input);},
  close(){store.db.close();}
 };
}
function finish01(c,extra={}){assert.equal(c.packet.roleId,'01');return c.complete({selection:{spots:['合成实践馆']},...extra});}

test('明确高中、轮椅、清真、过敏和步行上限写入唯一需求单并传给03/04/06/07',()=>{
 const c=chat();c.send(basics+'学生是高中生，共20名师生，其中18名学生和2名老师。需要轮椅通道，必须无台阶，需要清真餐，对花生过敏，节奏适中，每天步行不超过3公里。');finish01(c);c.complete();
 const roles=[];
 for(const expected of ['03','04','05','06','07']){
  assert.equal(c.packet.roleId,expected);const req=c.request().requirements;
  assert.equal(req.studentStage,'高中生');assert.equal(req.groupSize,20);assert.equal(req.studentCount,18);assert.equal(req.teacherCount,2);assert.deepEqual(req.accessibilityNeeds,['轮椅通道','无台阶']);assert.deepEqual(req.dietaryNeeds,['清真餐','过敏食材：花生']);assert.equal(req.pacePreference,'适中；每天步行不超过3公里');roles.push(expected);
  if(expected==='07')break;
  c.complete(expected==='05'?{days:[{day:1,events:[],note:'合成协议测试，资料待安排'},{day:2,events:[],note:'合成协议测试，资料待安排'}]}:{});
 }
 assert.deepEqual(roles,['03','04','05','06','07']);assert.equal(c.state().requirements.studentStage,'高中生');c.close();
});

test('跨轮取消行动或餐食单项保留其余条件，模型不能反向补回已撤回项',()=>{
 const c=chat();c.send(basics+'学生是高中生，20名师生，需要轮椅通道，必须无台阶，需要无障碍卫生间，需要清真餐，对花生、牛奶过敏。');finish01(c);
 c.send('不需要轮椅，取消花生过敏要求。');finish01(c,{requirementsPatch:{accessibilityNeeds:['轮椅通道'],dietaryNeeds:['清真餐','过敏食材：花生','过敏食材：牛奶']}});
 const req=c.state().requirements;assert.deepEqual(req.accessibilityNeeds,['无台阶','无障碍卫生间']);assert.deepEqual(req.dietaryNeeds,['清真餐','过敏食材：牛奶']);assert.equal(req.studentStage,'高中生');assert.equal(req.groupSize,20);assert.equal(req.tripDays,2);c.close();
});

test('用户未提及学段、过敏、行动限制和节奏时模型不能新增；后续普通改人数也不覆盖真实需求',()=>{
 const c=chat();c.send(basics+'20名师生。');finish01(c,{requirementsPatch:{studentStage:'小学',dietaryNeeds:['过敏食材：花生'],accessibilityNeeds:['轮椅'],pacePreference:'紧凑',studentCount:18,teacherCount:2}});
 for(const field of ['studentStage','dietaryNeeds','accessibilityNeeds','pacePreference','studentCount','teacherCount'])assert.equal(c.state().requirements[field],undefined,field);
 c.send('学生是高中生，需要清真餐，必须无台阶。');finish01(c);
 c.send('总人数改为18人。');finish01(c,{requirementsPatch:{studentStage:'小学',dietaryNeeds:['过敏食材：牛奶'],accessibilityNeeds:[],pacePreference:'紧凑'}});
 assert.equal(c.state().requirements.groupSize,18);assert.equal(c.state().requirements.studentStage,'高中生');assert.deepEqual(c.state().requirements.dietaryNeeds,['清真餐']);assert.deepEqual(c.state().requirements.accessibilityNeeds,['无台阶']);assert.equal(c.state().requirements.pacePreference,undefined);c.close();
});

test('旧学生20总20时老师2不当总2；单独回答22后才恢复候选teacherCount2',()=>{
 const c=chat();c.send(basics+'20名学生，总共20名师生。');finish01(c);assert.equal(c.state().requirements.studentCount,20);assert.equal(c.state().requirements.groupSize,20);
 c.send('老师改成2名。');const pendingTask=c.packet.taskId;finish01(c,{requirementsPatch:{groupSize:2,teacherCount:2}});
 let state=c.state();assert.notEqual(state.requirements.groupSize,2);assert.equal(state.requirements.studentCount,20);assert.equal(state.requirements.teacherCount,undefined);assert.equal(c.packet.done,true);assert.equal(c.packet.awaitingUser,true);assert.match(c.packet.replyText,/合计22人.*总人数20人/);assert.deepEqual(state.pendingClarifications.groupSize.proposedAudienceFacts,{teacherCount:2});assert.equal(state.pendingClarifications.groupSize.previous.groupSize,20);
 c.send('22');finish01(c,{requirementsPatch:{teacherCount:1,groupSize:2}});state=c.state();assert.equal(state.requirements.groupSize,22);assert.equal(state.requirements.studentCount,20);assert.equal(state.requirements.teacherCount,2);assert.equal(state.pendingClarifications.groupSize,undefined);assert.notEqual(c.packet.taskId,pendingTask);c.close();
});

test('单项教师更正和其中关系不重复加总，候选不靠总数减出未明确学生数',()=>{
 const c=chat();c.send(basics+'20名师生，其中18名学生和2名老师。');finish01(c);let req=c.state().requirements;assert.equal(req.groupSize,20);assert.equal(req.studentCount,18);assert.equal(req.teacherCount,2);
 c.send('老师人数改成2名。');finish01(c,{requirementsPatch:{groupSize:2}});req=c.state().requirements;assert.equal(req.groupSize,20);assert.equal(req.studentCount,18);assert.equal(req.teacherCount,2);c.close();
 const d=chat();d.send(basics+'20名师生，其中2名老师。');finish01(d);req=d.state().requirements;assert.equal(req.groupSize,20);assert.equal(req.teacherCount,2);assert.equal(req.studentCount,undefined);d.close();
});

test('新行程不把旧学段、过敏、轮椅和节奏带入新角色；旧回包也不能回写',()=>{
 const c=chat();c.send(basics+'20名师生，学生是高中生，需要轮椅通道，需要清真餐，对花生过敏，节奏轻松。');finish01(c);const oldTrip=c.packet.tripId,oldTask=c.packet.taskId;
 c.send('重新开始一次师生研学。');assert.notEqual(c.packet.tripId,oldTrip);for(const field of ['studentStage','accessibilityNeeds','dietaryNeeds','pacePreference','studentCount','teacherCount'])assert.equal(c.state().requirements[field],undefined,field);
 assert.throws(()=>c.store.record(c.scope,oldTask,output('02')),e=>e.code==='STALE_TASK');
 c.send('2026年12月1日从上海出发去杭州，研学2天包含往返，注重历史，10名师生，已选择合成实践馆。请直接生成讨论草案。');finish01(c);c.complete();assert.equal(c.packet.roleId,'03');const input=c.request();
 for(const field of ['studentStage','accessibilityNeeds','dietaryNeeds','pacePreference','studentCount','teacherCount'])assert.equal(input.requirements[field],undefined,field);
 assert.equal(input.requirements.groupSize,10);assert.ok(!JSON.stringify(input.recentHistory).includes('对花生过敏'));assert.ok(!JSON.stringify(input.recentHistory).includes('轮椅通道'));c.close();
});

test('人数合计不是金钱：只说总共20名师生不能生成团体预算或预算口径',()=>{
 const c=chat();c.send(basics+'20名学生，总共20名师生。');finish01(c);const req=c.state().requirements;
 assert.equal(req.groupSize,20);assert.equal(req.studentCount,20);assert.equal(req.budget,undefined);assert.equal(req.budgetLimit,undefined);assert.equal(req.budgetBasis,undefined);c.close();
});

test('确认总数仍与候选分项不符时继续澄清，不丢掉老师2也不减算老师1',()=>{
 const c=chat();c.send(basics+'20名学生，总共20名师生。');finish01(c);c.send('老师改成2名。');finish01(c);
 c.send('21');finish01(c);const state=c.state();assert.equal(state.requirements.teacherCount,undefined);assert.equal(state.requirements.studentCount,20);assert.equal(c.packet.awaitingUser,true);assert.equal(c.packet.done,true);assert.deepEqual(state.pendingClarifications.groupSize.proposedAudienceFacts,{teacherCount:2});c.close();
});
