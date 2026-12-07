'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {overlaySessions}=require('./session-plan.cjs');

// Synthetic read-only regression. No models, suppliers or bookings are used.
function state(){return {
  requirements:{travelDateExact:'2026-11-20',tripDays:3,travelTimeIncluded:true,planningMode:'interactive'},
  fixedSessions:[{id:'user-afternoon-course',source:'user_constraint',venue:'合成馆',day:2,start:'14:00',end:'15:30',description:'讲座',required:true}],
  selectedSpots:['合成馆'],artifacts:{}
};}
for(const event of [
  {name:'合成馆团体午餐',venue:'合成馆',start:'12:00',end:'13:00',kind:'meal'},
  {name:'乘车到合成馆接驳',venue:'合成馆',start:'10:00',end:'10:20',kind:'transport'}
])test('叠加下午固定课程不能静默删除无时间冲突的同馆'+event.kind,()=>{
  const current=state(),days=[{day:2,date:'2026-11-21',events:[event]}],before=JSON.stringify({current,days});
  const out=overlaySessions(current,days),events=out.days[0].events;
  assert.ok(events.some(e=>e.sessionId==='user-afternoon-course'&&e.start==='14:00'),'用户讲座应按原时间叠加');
  assert.deepEqual(events.find(e=>e.name===event.name),event,'同馆不是同一活动；无冲突的餐饮或交通不能被同馆替换规则删除');
  assert.equal(JSON.stringify({current,days}),before);
});
test('同馆上午常设展是不同的明确活动，叠加下午讲座后仍保留原名原时刻',()=>{
  const current=state(),event={name:'合成馆常设展观察',venue:'合成馆',start:'09:00',end:'10:00',kind:'activity'};
  current.dailyPlan={confirmed:true,days:{2:{AM:{names:['合成馆'],target:1},PM:{names:[],target:0},EVENING:{names:[],target:0}}}};
  const out=overlaySessions(current,[{day:2,date:'2026-11-21',events:[event]}]);
  assert.deepEqual(out.days[0].events.find(e=>e.name===event.name),event);
  assert.equal(out.days[0].events.filter(e=>e.sessionId==='user-afternoon-course').length,1);
});
test('同馆另一项实践撞讲座只撤时刻保意向，不将模型来源或预约标志升级为确认',()=>{
  const current=state(),event={name:'合成馆陶艺实践',venue:'合成馆',start:'14:30',end:'15:00',kind:'activity',source:'user_constraint',isBooked:true,providerConfirmation:'confirmed'};
  const out=overlaySessions(current,[{day:2,date:'2026-11-21',events:[event]}]),kept=out.days[0].events.find(e=>e.name===event.name);
  assert.ok(kept);assert.equal(kept.start,null);assert.equal(kept.end,null);assert.match(kept.verification,/待重排/);
  assert.equal(kept.source,undefined);assert.equal(kept.isBooked,undefined);assert.equal(kept.providerConfirmation,undefined);
  assert.ok(out.issues.some(x=>/陶艺实践.*冲突/.test(x)));
});
test('泛化参观和同讲座重复项仍由原固定场次替换，不重复叠加',()=>{
  const current=state(),events=[
    {name:'合成馆参观',venue:'合成馆',start:'09:00',end:'10:00',kind:'activity'},
    {name:'合成馆补参观',start:'16:00',end:'17:00',kind:'activity'},
    {name:'合成馆讲座',venue:'合成馆',start:'16:00',end:'17:00',kind:'activity'}
  ];
  const out=overlaySessions(current,[{day:2,date:'2026-11-21',events}]);
  assert.equal(out.days[0].events.length,1);assert.equal(out.days[0].events[0].sessionId,'user-afternoon-course');
  assert.equal(out.days[0].events[0].start,'14:00');assert.equal(out.days[0].events[0].providerConfirmation,'unknown');
});
test('明确绑定本session的错误模型场馆或时刻由原约束替换，不能保留错误绑定当第二个场次',()=>{
  const current=state(),out=overlaySessions(current,[{day:2,date:'2026-11-21',events:[{name:'模型换馆讲座',venue:'模型换馆',sessionId:'user-afternoon-course',start:'16:00',end:'17:00',kind:'activity',providerConfirmation:'confirmed'}]}]);
  assert.equal(out.days[0].events.length,1);assert.equal(out.days[0].events[0].venue,'合成馆');assert.equal(out.days[0].events[0].start,'14:00');assert.equal(out.days[0].events[0].providerConfirmation,'unknown');
});
