'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {prompt,handle}=require('./transport-selection.cjs');
const leg=(train,price,from,to,depart,arrive)=>({train,price,from,to,depart,arrive,link:'https://example.invalid/synthetic-only'});
const fast={name:'合成高铁方案',ref:'synthetic-fast',status:'recommendation_only',outbound:leg('G1',50,'合成甲站','合成乙站','08:00','09:00'),return:leg('G2',55,'合成乙站','合成甲站','15:00','16:00'),total:105};
const cheap={name:'合成普速方案',ref:'synthetic-cheap',status:'recommendation_only',outbound:leg('K1',20,'合成甲站','合成乙站','07:00','09:00'),return:leg('K2',25,'合成乙站','合成甲站','14:00','16:00'),total:45};
const state=(items=[fast,cheap])=>({awaiting:{kind:'transport'},transportOptions:structuredClone(items),recommendedTransport:structuredClone(cheap)});
test('展示完整去返程、参考口径和待核实事项，不因最低价替用户选择',()=>{
 const s=state(),before=JSON.stringify(s),text=prompt(s);assert.match(text,/G1.*合成甲站.*合成乙站/);assert.match(text,/G2/);assert.match(text,/105元/);assert.match(text,/45元/);assert.match(text,/尚未替你选定/);assert.match(text,/确认方案不会购票/);assert.equal(JSON.stringify(s),before);
 assert.equal(prompt(state([])),'');assert.equal(prompt({}), '');
});
test('选序号、中文序号或完整方案名时返回完整原方案，保留对应来源链接',()=>{
 for(const input of ['1','第1套','选方案1','确认第一套方案','选择合成高铁方案','合成高铁方案','选“合成高铁方案”']){
   const s=state(),result=handle(s,input);assert.equal(result.selected,s.transportOptions[0],input);assert.equal(result.selected.outbound.link,fast.outbound.link);assert.match(result.reply,/尚未购票/);
 }
 const s=state();assert.equal(handle(s,'方案2').selected,s.transportOptions[1]);
});
test('多个方案的模糊确认不批准默认推荐或最低价；唯一方案可确认',()=>{
 for(const answer of ['确认','好的','就这个','按推荐方案']){const out=handle(state(),answer);assert.equal(out.selected,undefined);assert.match(out.reply,/明确确认哪一套/);}
 const s=state([fast]);for(const answer of ['确认','好','采用推荐方案'])assert.equal(handle(s,answer).selected,s.transportOptions[0]);
});
test('否定、取消和不要选1均不批准序号，条件混杂时要求重新明确',()=>{
 for(const answer of ['不要选1','不选1','我不想选1','取消选择1','别选方案2','不是合成高铁方案','不要选1，选2']){const out=handle(state(),answer);assert.equal(out.selected,undefined,answer);assert.equal(out.skipWithPending,undefined);}
});
test('无效序号、多选、未知手填班次和与当前列表不符的方案不获确认',()=>{
 for(const answer of ['0','3','9999999999999999999999','1、2','K655去程，K1382返程','自定义班次G123','合成航空方案',''])assert.equal(handle(state(),answer).selected,undefined,answer);
 assert.match(handle(state(),'0').reply,/序号无效/);
});
test('重名方案不默选第一套；重复输入不修改状态也不生成新组合',()=>{
 const duplicate={...cheap,name:fast.name},s=state([fast,duplicate]),before=JSON.stringify(s);assert.equal(handle(s,fast.name).selected,undefined);assert.match(handle(s,fast.name).reply,/名称相同/);
 const first=handle(s,'2'),second=handle(s,'2');assert.equal(first.selected,second.selected);assert.equal(JSON.stringify(s),before);
});
test('只有明确同意交通待核实才可先出草案；暂不选不会结束流程',()=>{
 for(const answer of ['交通待核实先出草案','交通待核实，先出草案','先出草案，交通待核实']){const out=handle(state(),answer);assert.equal(out.skipWithPending,true);assert.equal(out.selected,undefined);assert.match(out.reply,/不带入任何未确认班次/);}
 for(const answer of ['先出草案','暂不选','暂不选交通待核实先出草案'])assert.equal(handle(state(),answer).skipWithPending,undefined);
});
test('非交通确认阶段不处理；列表没有完整带原链接的方案时不捏造可选组合',()=>{
 const s=state();s.awaiting={kind:'daily_choices'};assert.deepEqual(handle(s,'1'),{handled:false,reply:''});
 const broken=state([{name:'缺回程',ref:'broken',outbound:fast.outbound},{...fast,outbound:{...fast.outbound,link:'javascript:invalid'}}]);assert.equal(prompt(broken),'');assert.equal(handle(broken,'确认').selected,undefined);
});
