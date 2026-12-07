'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const daily=require('./daily-planning.cjs');
const {workflowInteractionOptions,workflowInteractionMode}=require('./workflow-interaction.cjs');
const {spotKey}=require('./spot-identity.cjs');
function state(){
 const s={requirements:{destination:'测试市',tripDays:2},selectedSpots:[],artifacts:{},awaiting:null};
 daily.gate(s,{candidates:Array.from({length:16},(_,i)=>({name:'合成景点'+(i+1),suggestedMinutes:45}))});
 daily.handle(s,'使用这份作息');daily.handle(s,'每天上午2，下午2，晚上0');return s;
}
const packet=s=>({done:true,status:'needs_input',tripStateJson:JSON.stringify(s)});
test('景点多选投影12处可选项并保留操作，其他步骤仍单选，手填时自由问答',()=>{
 const s=state();let p=packet(s);assert.equal(workflowInteractionMode(p),'multiple');
 const opts=workflowInteractionOptions(p).map(x=>x.text);assert.equal(opts.filter(x=>x.startsWith('合成景点')).length,12);assert.ok(opts.includes('自己填写')&&opts.includes('景点换一批'));
 daily.handle(s,'自己填写');p=packet(s);assert.deepEqual(workflowInteractionOptions(p),[]);assert.equal(workflowInteractionMode(p),'');
});
test('多选后下一时段排除已选，手填旧项也不能重复，序号跟当前显示列表对应',()=>{
 const s=state();daily.handle(s,'1、2');assert.deepEqual(s.dailyPlan.days[1].AM.names,['合成景点1','合成景点2']);
 const opts=workflowInteractionOptions(packet(s)).map(x=>x.text);assert.ok(!opts.includes('合成景点1')&&!opts.includes('合成景点2'));assert.ok(opts.includes('合成景点13'));
 let out=daily.handle(s,'合成景点1');assert.match(out.reply,/已安排到其他时段/);assert.equal(s.dailyPlan.days[1].PM,undefined);
 daily.handle(s,'1、2');assert.deepEqual(s.dailyPlan.days[1].PM.names,['合成景点3','合成景点4']);
});
test('格式及城市前缀变体不能通过手填绕过去重，新分馆名称不随意合并',()=>{
 assert.equal(spotKey('西安市 科技·馆','西安'),spotKey('科技馆','西安'));
 assert.notEqual(spotKey('科技馆新馆','西安'),spotKey('科技馆老馆','西安'));
 const s=state();s.dailyPlan.days={1:{AM:{names:['测试市 合成景点1'],status:'confirmed'}}};
 daily.gate(s);assert.ok(!workflowInteractionOptions(packet(s)).some(x=>x.text==='合成景点1'));
 assert.match(daily.handle(s,'合成景点1').reply,/已安排到其他时段/);
});
test('操作混选保留原状态并重新给出勾选列表，选多先确认数量',()=>{
 const s=state(),before=JSON.stringify(s.dailyPlan.days);assert.match(daily.handle(s,'__EMC_MULTI_CONFLICT__').reply,/操作请单独/);assert.equal(JSON.stringify(s.dailyPlan.days),before);
 daily.handle(s,'1、2、3');assert.equal(s.awaiting.kind,'daily_selection_adjust');assert.equal(workflowInteractionMode(packet(s)),'single');assert.equal(s.dailyPlan.days[1],undefined);
});
test('请求补充景点不变成手填名称，旧版误记有保留记录并重开原时段',()=>{
 const s=state();const out=daily.handle(s,'地点你全帮我补加多点景点');assert.equal(out.resumeRole,'03');assert.deepEqual(s.dailyPlan.days,{});
 s.dailyPlan.days={1:{AM:{names:['地点你全帮我补加多点景点'],manualNames:['地点你全帮我补加多点景点'],status:'confirmed'}}};
 daily.ensure(s);assert.deepEqual(s.dailyPlan.days[1].AM.names,[]);assert.equal(s.dailyPlan.days[1].AM.status,'needs_choice');assert.equal(s.dailyPlan.rejectedControlSelections.length,1);
});
test('手填格式变体仍沿用同一场馆的停留时长，不能绕过时段容量检查',()=>{
 const s=state();s.dailyPlan.catalog[0].suggestedMinutes=500;
 assert.match(daily.handle(s,'测试市 合成景点1').reply,/超过本时段/);assert.equal(s.dailyPlan.days[1],undefined);
});
test('自动帮选和自填入口置顶，说明明确要求提交，不再诱导把普通文字当作多选答案',()=>{
 const s=state(),options=workflowInteractionOptions(packet(s));assert.deepEqual(options.slice(0,2),[{text:'后面都帮我选'},{text:'自己填写'}]);
 const out=daily.handle(s,'第1天上午重新选择');assert.match(out.reply,/勾选列表顶部/);assert.match(out.reply,/先勾选“自己填写”并提交/);assert.doesNotMatch(out.reply,/也可多选序号或手填名称/);
});
