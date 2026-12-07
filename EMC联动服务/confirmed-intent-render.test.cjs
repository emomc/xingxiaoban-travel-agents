'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{Store}=require('./core.cjs');
// Minimal business projection of the real 2026-11-13 r27 terminal snapshot.
// No local audit path, service credential, identity or live provider is needed.
function actualState(){return {
 requirements:{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月21日',travelDateExact:'2026-11-21',tripDays:2,travelTimeIncluded:true,groupSize:20,studentStage:'高中',studyDirection:'研学方向是锻炼学生的动手能力；注重实践',budget:'把预算改为每个人不超过450元',budgetLimit:450,budgetBasis:'per_person',returnBy:'11月22日18点前必须返校'},
 selectedSpots:['北方兵器城','包头科学技术馆','包钢工业游'],
 dailyPlan:{confirmed:true,routine:{confirmed:true,source:'model_suggestion',isLocalFact:false,value:{breakfast:'07:00-08:00',lunch:'12:00-13:00',dinner:'18:00-19:00',sleep:'22:00-07:00'},dayOverrides:{}},targets:{defaults:{AM:1,PM:1,EVENING:0},overrides:{1:{AM:0,PM:2},2:{PM:0}}},days:{1:{PM:{names:['北方兵器城','包头科学技术馆'],status:'confirmed',source:'user_input'}},2:{AM:{names:['包钢工业游'],status:'confirmed',source:'user_confirmed_proposal'}}}},
 artifacts:{'05':{complete:true,stale:false,result:{data:{days:[{day:1,date:'2026-11-21',events:[{start:'07:00',end:'08:00',name:'早餐',kind:'meal'},{start:'12:00',end:'13:00',name:'午餐',kind:'meal'},{start:'18:00',end:'19:00',name:'晚餐',kind:'meal'},{start:'22:00',end:'07:00',name:'休息',kind:'rest'},{start:null,end:null,name:'北方兵器城、包头科学技术馆',kind:'activity'}]},{day:2,date:'2026-11-22',events:[{start:'07:00',end:'08:00',name:'早餐',kind:'meal'},{start:'12:00',end:'13:00',name:'午餐',kind:'meal'},{start:null,end:null,name:'包钢工业游',kind:'activity'}]}]}}},'07':{complete:true,stale:false,result:{data:{pendingChecks:['供应方实际去程到达、返程出发或返程到达日期仍有缺项，不能把查询日期或模型sourceDates当作实际日期。','返程参考到站不等于到校，车站至学校的接驳与缓冲仍待核实。']}}}},
 recommendedTransport:{ref:'real-provider-reference-projection',total:49,outbound:{train:'K655',from:'呼和浩特',to:'包头',depart:'09:30',arrive:'11:10',price:24.5,link:'http://dpurl.cn/original-out'},return:{train:'K1382',from:'包头',to:'呼和浩特',depart:'14:55',arrive:'16:54',price:24.5,link:'http://dpurl.cn/original-return'}},confirmedTransport:{ref:'real-provider-reference-projection'}
};}
// These format-only cases explicitly inspect a user-requested discussion
// draft. The historical snapshot lacks ticket evidence and must now be gated
// in the default guided flow (covered separately below).
function render(t,state){const store=new Store(':memory:','confirmed-intent-display-test-000000000000');t.after(()=>store.db.close());const view=structuredClone(state);view.requirements.planningMode='draft';return store.renderFinal(view);}

test('历史末端快照缺完整票务证据时，默认引导规划不能把已确认景点冒充完整出行方案',t=>{
 const store=new Store(':memory:','legacy-terminal-ticket-gate-test-000000000000');t.after(()=>store.db.close());const s=actualState(),before=JSON.stringify(s),reply=store.renderFinal(s);assert.match(reply,/往返交通还没有规划完整/);assert.doesNotMatch(reply,/逐日安排/);assert.equal(JSON.stringify(s),before);
});

test('真实末端场景：已确认意向与四个0留白不泛称活动待安排，钟点仍未知且不改业务状态',t=>{
 const state=actualState(),before=JSON.stringify(state),reply=render(t,state);assert.match(reply,/景点选择和0目标留白已确认，具体钟点、交通和预约仍待核实/);assert.doesNotMatch(reply,/2天仍有活动或时段待安排/);assert.match(reply,/明确留白：上午、晚间（0个景点）/);assert.match(reply,/明确留白：下午、晚间（0个景点）/);assert.match(reply,/下午意向｜具体钟点待核实 北方兵器城、包头科学技术馆/);assert.match(reply,/上午意向｜具体钟点待核实 包钢工业游/);assert.equal(JSON.stringify(state),before);assert.ok(state.artifacts['05'].result.data.days.every(d=>d.events.filter(e=>e.kind==='activity').every(e=>e.start===null&&e.end===null)));
});
test('用户可见出发事项转成人话，日期证据与到校接驳的不确定性仍保留',t=>{
 const reply=render(t,actualState());assert.match(reply,/往返交通的实际出发和到达日期尚未核实，首末日活动时刻仍需确认/);assert.doesNotMatch(reply,/sourceDates/);assert.match(reply,/车站至学校的接驳与缓冲仍待核实/);
});
test('仅按本日已确认名单找时段，不能照信模型period字段或借另一日名单标上午下午',t=>{
 const state=actualState();state.artifacts['05'].result.data.days[0].events.at(-1).period='AM';state.artifacts['05'].result.data.days[1].events.push({name:'北方兵器城',kind:'activity',start:null,end:null,period:'PM'});const reply=render(t,state),day2=reply.split('第2天（2026-11-22）')[1];assert.match(reply,/下午意向｜具体钟点待核实 北方兵器城、包头科学技术馆/);assert.match(day2,/时段待核实 北方兵器城/);assert.doesNotMatch(day2,/下午意向[^\n]*北方兵器城/);
});
test('没有确认或存在未知/未完成目标时，仍提示待安排，不把模型建议升级成已确认',t=>{
 for(const change of [s=>{s.dailyPlan.confirmed=false;},s=>{s.dailyPlan.targets.overrides[2].AM=null;},s=>{s.dailyPlan.days[2].AM.status='proposed';},s=>{s.dailyPlan.targets.overrides[2].AM=2;}]){const state=actualState();change(state);const reply=render(t,state);assert.match(reply,/仍有活动或时段待安排/);assert.doesNotMatch(reply,/景点选择和0目标留白已确认/);}
});
test('所有目标0显示明确留白且保留餐休，不能把留白重新安排成活动',t=>{
 const state=actualState();state.dailyPlan.targets={defaults:{AM:0,PM:0,EVENING:0},overrides:{}};state.dailyPlan.days={};state.selectedSpots=[];for(const day of state.artifacts['05'].result.data.days)day.events=day.events.filter(e=>e.kind!=='activity');const reply=render(t,state);assert.equal((reply.match(/按用户确认的0景点目标留白/g)||[]).length,2);assert.match(reply,/早餐/);assert.doesNotMatch(reply,/仍有活动或时段待安排/);assert.doesNotMatch(reply,/意向｜/);
});
test('dpurl原链接保持原文并提示App核对，不把跳转页面宣称直接购票或预订成功',t=>{
 const state=actualState(),reply=render(t,state);assert.ok(reply.includes('http://dpurl.cn/original-out'));assert.ok(reply.includes('http://dpurl.cn/original-return'));assert.equal((reply.match(/部分供应方链接需在美团App内打开，请核对具体资源与出行日期。/g)||[]).length,1);assert.doesNotMatch(reply,/已经预订|已购票|已出票|网页直接购票/);
 const other=actualState();other.recommendedTransport.outbound.link='https://example.invalid/?next=http://dpurl.cn/elsewhere';other.recommendedTransport.return.link='https://example.invalid/back';assert.doesNotMatch(render(t,other),/需在美团App内打开/);
});
