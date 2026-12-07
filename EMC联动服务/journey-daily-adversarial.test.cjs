'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs');
const clone=x=>JSON.parse(JSON.stringify(x));
function fixture(t,{half=false,total=4}={}){
 const store=new Store(':memory:','journey-daily-adversarial-synthetic-0000000000'),identity={tenantId:'353067',actorId:'daily-adversarial',conversationId:'store-no-network'},scope=store.scope(identity);t.after(()=>store.db.close());let n=0,p;
 const date=offset=>new Date(Date.UTC(2026,10,20+offset)).toISOString().slice(0,10),first=half?0.5:total/2,secondDate=half?date(0):date(first),lastDate=half?date(0):date(total-1),message=`2026年11月20日从呼和浩特出发，全程${half?1:total}天包含往返交通，20名师生，人均不超过500元，研学方向注重实践，逐站引导选择。第一站包头${half?'半天上午':first+'天'}含交通，2026年11月20日；第二站乌海${half?'半天下午':first+'天'}含交通，${secondDate}。最后回北京。第2段${secondDate}出发，第3段${lastDate}出发。`;
 const f={store,identity,scope,get p(){return p;},state:()=>store.snapshot(scope).state,send(raw){p=store.begin(identity,raw,'adversarial-'+(++n),p?{entryMode:'continue',tripId:p.tripId}:{});return p;},record(data={}){p=store.record(scope,p.taskId,{role:p.roleId,status:'draft',data});return p;},drive(){for(let i=0;i<100&&!p.done;i++){const input=JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input);let data={};if(p.roleId==='03')data={candidates:[{name:input.journeyTask.target.city+'合成实践馆'}]};if(p.roleId==='04')data={options:[],missing:['合成无供应方交通资料']};if(p.roleId==='05')data={days:input.routeRequest.expectedDays.map(d=>({day:d.day,date:d.date,events:[],note:'按用户确认的零目标留白'}))};if(p.roleId==='06')data={items:[],missing:['缺少来源报价']};f.record(data);}return p;},seed(change){const row=store.load(scope);change(row.state);store.save(scope,row.state,row.revision);}};
 f.send(message);f.drive();return f;
}
function confirmBothBlank(f){for(let i=0;i<2;i++){assert.equal(f.state().awaiting?.kind,'journey_daily',f.p.replyText);f.send('使用这份作息');f.send('每天上午0、下午0、晚上0');f.send('确认每日景点');f.drive();}return f.state().journeyStops.map(s=>s.id);}
test('Store同一消息跨两站的日目标不得全部误写到第一站',t=>{
 const f=fixture(t),[a,b]=confirmBothBlank(f),before=f.state();f.send('第一站全程第2天下午目标0；第二站本站第1天下午目标1');const s=f.state(),aPlan=s.journeyExecution.stops[a].dailyPlan,bPlan=s.journeyExecution.stops[b].dailyPlan;
 assert.notEqual(aPlan.targets.overrides?.[1]?.PM,1,'第二站本站第1天下午目标被错写成第一站第1天下午');if(bPlan.targets.overrides?.[3]?.PM!==1)assert.deepEqual(aPlan.targets,before.journeyExecution.stops[a].dailyPlan.targets,'若不支持一轮跨两站，应保留原数据并追问，而非只接受半句后错绑');
});
test('Store明确全程日序与本站日序映射一致，不改变总天数或另一站',t=>{
 const f=fixture(t),[a,b]=confirmBothBlank(f),other=clone(f.state().journeyExecution.stops[a]);f.send('第二站本站第2天下午目标1');let s=f.state();assert.equal(s.journeyExecution.stops[b].dailyPlan.targets.overrides[4].PM,1);assert.deepEqual(s.journeyExecution.stops[a],other);f.send('全程第4天下午目标2');s=f.state();assert.equal(s.journeyExecution.stops[b].dailyPlan.targets.overrides[4].PM,2);assert.equal(s.requirements.tripDays,4);assert.equal(s.requirements.groupSize,20);assert.deepEqual(s.journeyExecution.stops[a],other);
});
test('Store同日两城半天根据明确AM或PM选择站点，旧数字不变主人数',t=>{
 const f=fixture(t,{half:true}),[a,b]=confirmBothBlank(f),original=clone(f.state().journeyExecution.stops[a]);f.send('全程第1天下午目标1');assert.equal(f.state().journeyExecution.stops[b].dailyPlan.targets.overrides[1].PM,1);assert.deepEqual(f.state().journeyExecution.stops[a],original);f.send('2');assert.equal(f.state().requirements.groupSize,20);assert.equal(f.state().requirements.tripDays,1);f.send('全程第1天上午目标1');assert.equal(f.state().journeyExecution.stops[a].dailyPlan.targets.overrides[1].AM,1);assert.equal(f.state().journeyExecution.stops[b].dailyPlan.targets.overrides[1].PM,1);
});
test('Store取消必选场馆不等于取消名称包含课程的已保存固定课',t=>{
 const f=fixture(t),[a]=confirmBothBlank(f),venue='草原手工课程体验馆';f.seed(s=>{s.fixedSessions=[{id:'existing-fixed',source:'user_constraint',providerConfirmation:'unknown',stopId:a,venue,description:'手工课',required:true,day:2,date:'2026-11-21',start:'14:00',end:'15:00',raw:'此前用户明确的必选固定课程'}];s.selectedSpots=[...s.selectedSpots,venue];s.journeyExecution.stops[a].dailyPlan.requiredSpots=[venue];});const old=clone(f.state().fixedSessions);f.send('第一站全程第2天下午取消必选草原手工课程体验馆');assert.deepEqual(f.state().fixedSessions,old,'取消场馆必选不能被早期session解析抢成删除固定课程');
});

test('Store二十八日跨月多城保留所有日序，零目标不凭空安排活动',t=>{
 const f=fixture(t,{total:28}),[a,b]=confirmBothBlank(f);
 for(let n=0;n<8;n++){
  f.drive();
  if(f.state().awaiting?.kind==='journey_transport')f.send('本段交通待核实先出草案');
  else break;
 }
 f.drive();const s=f.state(),days=s.artifacts['05']?.result?.data?.days;
 assert.equal(f.p.status,'draft',f.p.replyText);
 assert.equal(s.requirements.tripDays,28);
 assert.equal(s.requirements.travelDateExact,'2026-11-20');
 assert.ok(Array.isArray(days),'真实 Store 链路必须已聚合 05，不仅校验 helper');
 assert.deepEqual(days.map(d=>d.day),Array.from({length:28},(_,i)=>i+1));
 assert.equal(days[0].date,'2026-11-20');
 assert.equal(days.at(-1).date,'2026-12-17');
 for(const id of [a,b])assert.deepEqual(s.journeyExecution.stops[id].dailyPlan.targets.defaults,{AM:0,PM:0,EVENING:0});
 assert.ok(days.every(d=>d.events.every(e=>e.kind!=='activity')),'已确认零活动目标的日期必须保留留白');
 assert.ok(s.journeyExecution.stops[a].dailyPlan.confirmed);
 assert.ok(s.journeyExecution.stops[b].dailyPlan.confirmed);
});
