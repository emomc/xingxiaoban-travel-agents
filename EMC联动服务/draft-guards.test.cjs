'use strict';
// Pure Store/controller tests. No model, provider or network is called here.
const {test}=require('node:test'),assert=require('node:assert/strict');const {Store}=require('./core.cjs');
function fixture(t,names=['合成实践馆']){
  const store=new Store(':memory:','draft-guards-synthetic-secret-0000000000000000'),id={tenantId:'353067',actorId:'draft-guards',conversationId:'synthetic-only'};
  let packet=store.begin(id,`20名师生2026年11月20日从呼和浩特出发去包头，研学28天包含往返，人均不超过5000元，2026年12月17日18点前返校，注重实践，已选择${names.join('、')}。请直接生成全部28天讨论草案；资料不足日期留白待安排，不要重复场馆，不要编班次和报价。`,'initial');
  const scope=store.scope(id);t.after(()=>store.db.close());
  const finish=(role,data={})=>{assert.equal(packet.roleId,role);packet=store.record(scope,packet.taskId,{role,status:'draft',reply:'仅合成协议测试',data});return packet;};
  const request=()=>JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(packet.taskId).input);
  finish('01',{selection:{spots:names}});finish('02');finish('03',{candidates:names.map(name=>({name}))});finish('04',{options:[]});assert.equal(packet.roleId,'05');
  const day=(index,events=[],note='资料不足，按用户要求留白待安排')=>{assert.deepEqual(request().routeRequest.expectedDays.map(x=>x.day),[index]);return finish('05',{days:[{day:index,events,note}]});};
  return {store,scope,finish,request,day,state:()=>store.snapshot(scope).state,get packet(){return packet;}};
}
test('28天草案默认餐休受保护但仍是建议，不能写成用户已确认；冲突时保留已选馆意向撤回时刻',t=>{
  const c=fixture(t),proposed=c.request().proposedRoutine;assert.equal(proposed.confirmed,false);assert.equal(proposed.value.lunch,'12:00-13:00');assert.equal(proposed.value.sleep,'22:00-07:00');assert.notEqual(c.state().dailyPlan?.routine?.confirmed,true);
  c.day(1,[{start:'11:30',end:'13:30',name:'合成实践馆',kind:'activity'}]);const day=c.state().routeProgress.days[0],event=day.events.find(x=>x.name==='合成实践馆');assert.ok(event);assert.equal(event.start,null);assert.equal(event.end,null);const lunch=day.events.find(x=>x.name==='午餐');assert.equal(lunch.start,'12:00');assert.equal(lunch.end,'13:00');assert.match(lunch.verification,/建议.*未.*确认/);assert.doesNotMatch(lunch.verification,/用户确认作息/);
});
test('含交通首末日没有证据时，所选场馆与泛化交通的具体时刻都必须撤回，而非编到达离开窗口',t=>{
  const c=fixture(t,['合成首日馆','合成末日馆']);c.day(1,[{start:'09:00',end:'11:00',name:'赴包头途中',kind:'transport'},{start:'14:00',end:'15:00',name:'合成首日馆',kind:'activity'}]);for(let i=2;i<28;i++)c.day(i);c.day(28,[{start:'14:00',end:'15:00',name:'合成末日馆',kind:'activity'},{start:'15:00',end:'17:00',name:'返校途中',kind:'transport'}]);
  const days=c.state().artifacts['05'].result.data.days;assert.equal(days.length,28);for(const day of [days[0],days[27]])for(const event of day.events.filter(x=>['合成首日馆','合成末日馆','赴包头途中','返校途中'].includes(x.name))){assert.equal(event.start,null,event.name);assert.equal(event.end,null,event.name);}assert.equal(c.state().recommendedTransport,null);
});
test('显式leave_blank不能用自主讨论和通用探究填满未知日程，日期仍全部保留',t=>{
  const c=fixture(t);assert.equal(c.state().planningPolicy.unallocated,'leave_blank');
  for(let i=1;i<=28;i++)c.day(i,[{start:'09:00',end:'11:00',name:'自主讨论与成果整理',kind:'activity'},{start:'14:00',end:'16:00',name:'自由探究活动',kind:'activity'}]);const state=c.state(),days=state.artifacts['05'].result.data.days;assert.equal(days.length,28);assert.deepEqual(days.map(x=>x.day),Array.from({length:28},(_,i)=>i+1));assert.ok(days.every(d=>!d.events.some(e=>/自主讨论|自由探究/.test(e.name))));assert.ok(days.every(d=>/留白.*待安排/.test(d.note)));
});
test('来源不足的开放、免费和团体已预约承诺，无论在日备注还是活动verification都应改成待核实',t=>{
  const c=fixture(t);c.day(1);c.day(2,[{start:'09:00',end:'10:00',name:'合成实践馆',kind:'activity',verification:'官方已确认每天开放、20人无需预约免费'}],'已确认本馆周一照常开放，已预约20人，全部免费');const day=c.state().routeProgress.days[1],event=day.events.find(e=>e.name==='合成实践馆');assert.ok(event);assert.match(day.note,/核实/);assert.doesNotMatch(day.note,/已预约20人|周一照常开放|全部免费/);assert.match(event.verification,/待核实|需核实|未核实/);assert.doesNotMatch(event.verification,/官方已确认|无需预约免费/);
});
test('部分事实写待核实不能替同句其他无来源开放承诺作担保',t=>{
  const c=fixture(t);c.day(1);c.day(2,[{start:'09:00',end:'10:00',name:'合成实践馆',kind:'activity',verification:'已确认每天开放，门票金额待核实'}],'已确认周一照常开放，团体讲解待核实');const day=c.state().routeProgress.days[1],event=day.events.find(e=>e.name==='合成实践馆');assert.ok(event);assert.doesNotMatch(day.note,/已确认周一照常开放/);assert.doesNotMatch(event.verification,/已确认每天开放/);assert.match(event.verification,/待核实|需核实|未核实/);
});
test('28天空白日的重复提醒不能挤掉交通、费用和团体关键待办，缺报价不按零补齐',t=>{
  const c=fixture(t);for(let i=1;i<=28;i++)c.day(i);c.finish('06',{items:[],missing:['住宿报价待核实','餐饮报价待核实','保险报价待核实']});
  c.finish('07',{pendingChecks:[...Array.from({length:28},(_,i)=>`第${i+1}天活动资料不足待安排`),'往返交通待核实','团体接待未确认','住宿餐饮报价待核实']});assert.equal(c.packet.roleId,'08');c.finish('08');const text=c.packet.replyText,todo=text.split('出发前需处理')[1]||'';assert.match(todo,/交通/);assert.match(todo,/报价/);assert.match(todo,/师生|团体|预约/);assert.ok((todo.match(/第\d+天活动资料不足待安排/g)||[]).length<=1);assert.match(text,/共28天|第1—28天|28天仍有活动或时段待安排/);assert.doesNotMatch(text,/全程总价[：:]?\s*0元|已经全部落实/);assert.equal(c.state().artifacts['06'].result.data.summary.complete,false);
});
