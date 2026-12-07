'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {legTarget,normalizeLegCandidates,handleLegChoice,legChoicePrompt,reviewLegConnections}=require('./journey-transport.cjs');
const {serviceDateEvidence}=require('./transport-date-evidence.cjs');
// Synthetic provider excerpts only: not actual service times/prices/inventory.
const jt=(extra={})=>{const leg={id:'leg-a',signature:'signature-a',source:'user_constraint',from:'呼和浩特',to:'包头',dateExact:'2026-11-20',mode:'铁路或航空或包车',hardConditions:{},ready:true,problems:[],...extra};return {kind:'transport_leg',legId:leg.id,signature:leg.signature,tripId:'synthetic-trip',conditionRevision:7,leg,target:{fromCity:leg.from,toCity:leg.to,departureDateExact:leg.dateExact,transportMode:leg.mode}};};
const option=(extra={})=>({name:'合成铁路方案',train:'K1',from:'呼和浩特',to:'包头',depart:'09:00',arrive:'11:00',price:49,link:'https://example.invalid/leg-a',...extra});
function receipt(task=jt(),extra={}){return {receiptId:'synthetic-receipt-a',payload:{ok:true,resourceTarget:legTarget(task),links:['https://example.invalid/leg-a'],markdown:'[呼和浩特→包头 K1 2026-11-20 09:00出发 2026-11-20 11:00到达 单人49元](https://example.invalid/leg-a)',...extra}};}
const normalize=(task=jt(),options=[option()],receipts=[receipt(task)])=>normalizeLegCandidates({journeyTask:task,modelOptions:options,receipts});
test('单腿所有事实同条有据，保留用户日期/明确到达日/真实receipt引用，永不当出票或团体余量',()=>{
 const task=jt(),r=receipt(task),raw=option(),before=JSON.stringify({task,r,raw}),out=normalize(task,[raw],[r]);assert.equal(out.options.length,1);const o=out.options[0];assert.equal(o.departureDateExact,'2026-11-20');assert.equal(o.providerDepartureDateExact,'2026-11-20');assert.equal(o.arrivalDateExact,'2026-11-20');assert.equal(o.unit,'per_person_trip');assert.equal(o.source.receiptId,'synthetic-receipt-a');assert.equal(o.source.resourceTarget.legId,task.legId);assert.equal(o.groupInventoryConfirmed,false);assert.equal(o.status,'recommendation_only');assert.equal(JSON.stringify({task,r,raw}),before);
});
test('不同leg/signature/trip/revision来源、失败回执及仅汇总links均不能证明候选',()=>{
 const task=jt();for(const edit of [p=>p.resourceTarget.legId='other',p=>p.resourceTarget.signature='old',p=>p.resourceTarget.tripId='other-trip',p=>p.resourceTarget.conditionRevision=6,p=>p.ok=false,p=>p.markdown='仅检索入口 https://example.invalid/leg-a']){const r=receipt(task);edit(r.payload);assert.equal(normalize(task,[option()],[r]).options.length,0);}
});
test('原文方向相反、明确日期不符或仅出现一次的相同起抵时刻不能拼成本腿',()=>{
 const task=jt();for(const quote of ['包头→呼和浩特 K1 2026-11-20 09:00出发 2026-11-20 11:00到达 单人49元','呼和浩特→包头 K1 2026-11-21 09:00—11:00 单人49元'])assert.equal(normalize(task,[option()],[receipt(task,{markdown:`[${quote}](https://example.invalid/leg-a)`})]).options.length,0);
 assert.equal(normalize(task,[option({arrive:'09:00'})],[receipt(task,{markdown:'[呼和浩特→包头 K1 09:00 单人49元](https://example.invalid/leg-a)'})]).options.length,0);
 const same=normalize(task,[option({arrive:'09:00'})],[receipt(task,{markdown:'[呼和浩特→包头 K1 2026-11-20 09:00出发 2026-11-21 09:00到达 单人49元](https://example.invalid/leg-a)'})]);assert.equal(same.options.length,1);assert.equal(same.options[0].arrivalDateExact,'2026-11-21');
});
test('任务内无关城市到/破折号条目或完全无城市不能套用请求起终城',()=>{
 const task=jt();for(const quote of ['北京到上海 K1 09:00—11:00 单人49元','北京—上海 K1 09:00—11:00 单人49元','K1 09:00—11:00 单人49元','呼和浩特经停北京，上海至包头 K1 09:00—11:00 单人49元'])assert.equal(normalize(task,[option()],[receipt(task,{markdown:`[${quote}](https://example.invalid/leg-a)`})]).options.length,0);
 for(const route of ['呼和浩特东站至包头东站','呼和浩特—包头','呼和浩特到包头','呼和浩特-包头'])assert.equal(normalize(task,[option()],[receipt(task,{markdown:`[${route} K1 09:00—11:00 单人49元](https://example.invalid/leg-a)`})]).options.length,1);
});
test('原文两端日期明确时实际抵达不能早于本腿出发，不用裸钟点推跨日',()=>{
 const task=jt();for(const [date,arrive]of [['2026-11-19','11:00'],['2026-11-20','08:00']])assert.equal(normalize(task,[option({arrive})],[receipt(task,{markdown:`[呼和浩特→包头 K1 2026-11-20 09:00出发 ${date} ${arrive}到达 单人49元](https://example.invalid/leg-a)`})]).options.length,0);
});
test('模型name不能把真实火车伪装包车来绕过方式选择，混杂计价单位不强定人均',()=>{
 const task=jt({mode:'包车'});assert.equal(normalize(task,[option({name:'包车推荐'})],[receipt(task)]).options.length,0);
 const both=receipt(jt(),{markdown:'[呼和浩特→包头 K1 09:00—11:00 单人49元 整车报价另询](https://example.invalid/leg-a)'});assert.equal(normalize(jt(),[option()],[both]).options[0].unit,null);
});
test('单条前置和后置服务日期必须核对，不把明确异日降为query_date_only',()=>{
 const task=jt();for(const quote of ['2026-11-21 K1 呼和浩特→包头 09:30—11:10 单人49元','K1 呼和浩特→包头 09:30—11:10 单人49元 日期：2026-11-21','K1 呼和浩特→包头 09:30—11:10 单人49元 2026-11-21'])assert.equal(normalize(task,[option({depart:'09:30',arrive:'11:10'})],[receipt(task,{markdown:`[${quote}](https://example.invalid/leg-a)`})]).options.length,0);
 for(const quote of ['2026-11-20 K1 呼和浩特→包头 09:30—11:10 单人49元','K1 呼和浩特→包头 09:30—11:10 单人49元 日期：2026-11-20']){const o=normalize(task,[option({depart:'09:30',arrive:'11:10'})],[receipt(task,{markdown:`[${quote}](https://example.invalid/leg-a)`})]).options[0];assert.equal(o.providerDepartureDateExact,'2026-11-20');assert.equal(o.arrivalDateExact,null);}
});
test('明确跨日范围保留两个原文明日期，多互斥或无唯一标签双日期拒绝',()=>{
 const query={depart:'22:00',arrive:'03:00',departureDateExact:'2026-11-20'};
 const overnight=serviceDateEvidence('2026-11-20 K1 呼和浩特→包头 22:00出发 2026-11-21 03:00到达 单人49元',query);assert.equal(overnight.valid,true);assert.equal(overnight.providerDepartureDateExact,'2026-11-20');assert.equal(overnight.arrivalDateExact,'2026-11-21');
 const range=serviceDateEvidence('K1 2026-11-20 22:00—2026-11-21 03:00',query);assert.equal(range.valid,true);assert.equal(range.arrivalDateExact,'2026-11-21');
 for(const text of ['2026-11-20或2026-11-21 K1 22:00—03:00','K1 2026-11-20/2026-11-21 22:00—03:00','出发2026-11-20 22:00 或出发2026-11-21 22:00']){const r=serviceDateEvidence(text,query);assert.equal(r.valid,false);assert.equal(r.ambiguous,true);}
});
test('仅到达日不回填出发日；查询更新时间不当服务日期，裸clock不推同日或跨日',()=>{
 const query={depart:'22:00',arrive:'03:00',departureDateExact:'2026-11-20'};
 const arrival=serviceDateEvidence('K1 呼和浩特→包头 22:00—2026-11-21 03:00到达',query);assert.equal(arrival.valid,true);assert.equal(arrival.providerDepartureDateExact,null);assert.equal(arrival.arrivalDateExact,'2026-11-21');
 for(const text of ['K1 22:00—03:00','查询日期：2026-11-19；K1 22:00—03:00','更新时间：2026-11-19 K1 22:00—03:00']){const r=serviceDateEvidence(text,query);assert.equal(r.valid,true);assert.equal(r.providerDepartureDateExact,null);assert.equal(r.arrivalDateExact,null);}
});
test('不能交换同receipt内的两个链接、跨条拼班次价格或把不同候选拼往返',()=>{
 const task=jt(),r=receipt(task,{links:['https://example.invalid/leg-a','https://example.invalid/other'],markdown:'[呼和浩特→包头 K1 09:00—11:00 单人49元](https://example.invalid/leg-a)\n[呼和浩特→包头 K2 10:00—12:00 单人59元](https://example.invalid/other)'});
 for(const raw of [option({link:'https://example.invalid/other'}),option({price:59}),option({depart:'10:00',arrive:'12:00'}),{...option(),outbound:option(),return:option()}])assert.equal(normalize(task,[raw],[r]).options.length,0);
});
test('原文没有到达日即使钟点更晚/更早也不推同日或次日，报价单位未知保持null',()=>{
 for(const arrive of ['11:00','03:00']){const raw=option({depart:'22:00',arrive}),r=receipt(jt(),{markdown:`[呼和浩特→包头 K1 22:00—${arrive} ¥49](https://example.invalid/leg-a)`}),out=normalize(jt(),[raw],[r]);assert.equal(out.options.length,1);assert.equal(out.options[0].arrivalDateExact,null);assert.equal(out.options[0].providerDepartureDateExact,null);assert.equal(out.options[0].unit,null);assert.ok(out.pendingChecks.some(x=>/到达日期未明确/.test(x)));}
});
test('明确跨夜到达日期保留，明确错误出发日拒绝，不默认把所有日期当本段日期',()=>{
 const raw=option({depart:'22:00',arrive:'03:00'}),r=receipt(jt(),{markdown:'[呼和浩特→包头 K1 2026-11-20 22:00出发 2026-11-21 03:00到达 单人49元](https://example.invalid/leg-a)'});assert.equal(normalize(jt(),[raw],[r]).options[0].arrivalDateExact,'2026-11-21');r.payload.markdown=r.payload.markdown.replace('2026-11-20','2026-11-19');assert.equal(normalize(jt(),[raw],[r]).options.length,0);
});
test('多方式声明分别保留、排除项遵守，整车包车价不伪成人均',()=>{
 const task=jt(),raws=[option(),option({name:'航空',train:'CA1234',price:500,link:'https://example.invalid/air'}),option({name:'包车',train:'包车甲',price:1600,link:'https://example.invalid/road'})],r=receipt(task,{links:raws.map(x=>x.link),markdown:'[呼和浩特→包头 K1 09:00—11:00 单人49元](https://example.invalid/leg-a)\n[呼和浩特→包头 CA1234 09:00—11:00 单人500元](https://example.invalid/air)\n[呼和浩特→包头 包车甲 09:00—11:00 整车/趟1600元](https://example.invalid/road)'});
 const out=normalize(task,raws,[r]);assert.deepEqual(out.options.map(x=>x.mode),['rail','air','road']);assert.equal(out.options[2].unit,'vehicle_trip');const excluded=jt({hardConditions:{leg_excludedModes:['飞机']}});r.payload.resourceTarget=legTarget(excluded);assert.ok(normalize(excluded,raws,[r]).options.every(o=>o.mode!=='air'));
});
test('预算/假设不当票价、恶意URL拒绝、模型确认文案不升级来源，最多三候选',()=>{
 const task=jt();for(const label of ['预算49元','假设49元','估算49元'])assert.equal(normalize(task,[option()],[receipt(task,{markdown:`[呼和浩特→包头 K1 09:00—11:00 ${label}](https://example.invalid/leg-a)`})]).options.length,0);
 assert.equal(normalize(task,[option({link:'https://example.invalid/?scopeToken=private'})]).options.length,0);assert.doesNotMatch(normalize(task,[option({name:'已确认余票保证出票'})]).options[0].name,/已确认|保证/);
 const out=normalize(task,Array(20).fill(option()));assert.equal(out.options.length,1);
});
test('单腿选择序号/名称/唯一确认可用，多项模糊确认/否定/外来车次/越界序号不批准',()=>{
 const a=normalize().options[0],b={...a,ref:'different',name:'另一候选'},entry={legId:a.legId,signature:a.signature,options:[a,b]},before=JSON.stringify(entry);
 assert.equal(handleLegChoice(entry,'2').selected.ref,'different');assert.equal(handleLegChoice(entry,'采用另一候选').selected.ref,'different');
 for(const message of ['确认','不要选1','不确认1','4','K999'])assert.equal(handleLegChoice(entry,message).selected,undefined,message);
 assert.equal(handleLegChoice({...entry,options:[a]},'确认').selected.ref,a.ref);assert.equal(handleLegChoice({...entry,stale:true},'1').selected,undefined);assert.equal(JSON.stringify(entry),before);
});
test('无候选可明确保留待核实，日期或预算修改交主控而非当交通选择',()=>{
 assert.equal(handleLegChoice({options:[]},'本段交通待核实先出草案').deferred,true);assert.match(legChoicePrompt({options:[]}),/尚无/);assert.equal(handleLegChoice({options:normalize().options},'预算改为400元').handled,false);
});
test('跨腿明确到达晚于下段出发冲突；日期或转场未知不当全程通过',()=>{
 const a=normalize().options[0],b={...a,fromCity:'包头',toCity:'大同',departureDateExact:'2026-11-20',depart:'10:00'};assert.ok(reviewLegConnections([{selected:a},{selected:b}]).conflicts.length);
 const unknown={...a,arrivalDateExact:null};const out=reviewLegConnections([{selected:unknown},{selected:{...b,depart:'14:00'}}]);assert.equal(out.verification,'pending');assert.ok(out.pendingChecks.some(x=>/到达日期未知|日期先后/.test(x)));assert.ok(reviewLegConnections([]).pendingChecks.length);
 const enough=reviewLegConnections([{selected:a},{selected:{...b,departureDateExact:'2026-11-21'}}]);assert.equal(enough.verification,'pending');assert.ok(enough.pendingChecks.some(x=>/转场及手续耗时未核实/.test(x)));
});
