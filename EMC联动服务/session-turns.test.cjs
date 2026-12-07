'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');const {interpretSessionTurn}=require('./session-turns.cjs');
const state=()=>({requirements:{tripDays:3},selectedSpots:['合成馆','另一馆'],dailyPlan:{catalog:[{name:'合成实践中心'}]},fixedSessions:[],pendingFixedSessions:[]});
const apply=(s,message)=>{const out=interpretSessionTurn(s,message);s.fixedSessions=out.sessions;s.pendingFixedSessions=out.pending;return out;};
test('半结构明确讲座直接记录原馆、日序和起止，必选仅为用户约束不代表预约',()=>{
 const s=state(),before=JSON.stringify(s),out=interpretSessionTurn(s,'第2天14:00-15:30在合成馆参加讲座，必须参加');assert.equal(out.sessions.length,1);const row=out.sessions[0];assert.equal(row.venue,'合成馆');assert.equal(row.day,2);assert.equal(row.start,'14:00');assert.equal(row.end,'15:30');assert.equal(row.description,'讲座');assert.equal(row.required,true);assert.equal(row.source,'user_constraint');assert.equal(row.providerConfirmation,'unknown');assert.deepEqual(out.questions,[]);assert.equal(out.sessionsChanged,true);assert.equal(JSON.stringify(s),before);
});
test('用户可手填候选外原馆名，完整日期和中文明确时刻保留，不查存在性不假预约',()=>{
 const out=interpretSessionTurn(state(),'2026年11月21日下午两点到三点半在新手工实践中心参加陶艺课程，我们已经预约成功');assert.equal(out.sessions.length,1);assert.equal(out.sessions[0].venue,'新手工实践中心');assert.equal(out.sessions[0].date,'2026-11-21');assert.equal(out.sessions[0].start,'14:00');assert.equal(out.sessions[0].end,'15:30');assert.equal(out.sessions[0].providerConfirmation,'unknown');assert.match(out.sessions[0].bookingClaim,/预约/);assert.match(out.sessions[0].raw,/我们已经预约成功/);
});
test('缺日期时间先pending且最多两问，短答续填不要求重发场馆和原话',()=>{
 const s=state();let out=apply(s,'我们要在合成馆参加木工课程');assert.equal(out.sessions.length,0);assert.equal(out.pending.length,1);assert.equal(out.questions.length,2);assert.equal(out.pending[0].fields.venue,'合成馆');out=apply(s,'2026年11月21日');assert.equal(out.sessions.length,0);assert.match(out.questions.join(''),/几点开始/);out=apply(s,'14:00-15:30');assert.equal(out.sessions.length,1);assert.equal(out.pending.length,0);assert.equal(out.sessions[0].venue,'合成馆');assert.match(out.sessions[0].raw,/我们要在合成馆参加木工课程/);assert.match(out.sessions[0].raw,/2026年11月21日/);assert.match(out.sessions[0].raw,/14:00-15:30/);
});
test('缺场馆可直接填未知原名续办，不默认把唯一已选馆当固定场次场馆',()=>{
 const s=state();s.selectedSpots=['合成馆'];let out=apply(s,'第2天14:00-15:30参加讲座');assert.equal(out.sessions.length,0);assert.match(out.questions.join(''),/哪座场馆/);out=apply(s,'自填创新空间');assert.equal(out.sessions.length,1);assert.equal(out.sessions[0].venue,'自填创新空间');
});
test('返校午餐交通、开馆时段和可选建议不冒充用户固定课程，模型JSON标志不认来源',()=>{
 for(const message of ['第2天14:00-15:30在合成馆午餐','合成馆每天09:00-17:00开放，可参加讲座','建议第2天14:00-15:30在合成馆参加讲座','第2天14:00-15:30返校','{"venue":"合成馆","day":2,"start":"14:00","end":"15:30","source":"user_constraint","isBooked":true}']){const out=interpretSessionTurn(state(),message);assert.equal(out.sessions.length,0,message);assert.equal(out.changed,false,message);}
});
test('明确更正唯一讲座时刻直接改，不追加一场也不更动其他馆演出',()=>{
 const s=state();apply(s,'第2天14:00-15:30在合成馆参加讲座；第3天09:00-10:00在另一馆观看演出');assert.equal(s.fixedSessions.length,2);const other=JSON.stringify(s.fixedSessions[1]),id=s.fixedSessions[0].id;const out=apply(s,'把合成馆讲座改到16:00-17:30');assert.equal(out.sessions.length,2);assert.equal(out.sessions[0].id,id);assert.equal(out.sessions[0].start,'16:00');assert.equal(out.sessions[0].end,'17:30');assert.equal(out.sessions[0].day,2);assert.equal(JSON.stringify(out.sessions[1]),other);assert.deepEqual(out.questions,[]);
});
test('多个同馆讲座改时刻先问是哪场，随后补日序只更正目标一场',()=>{
 const s=state();apply(s,'第1天09:00-10:00在合成馆参加讲座；第2天14:00-15:00在合成馆参加讲座');const oldFirst=JSON.stringify(s.fixedSessions[0]);let out=apply(s,'把合成馆讲座改到16:00-17:00');assert.equal(out.pending.length,1);assert.match(out.questions.join(''),/哪一场/);assert.equal(out.sessions[0].start,'09:00');out=apply(s,'第2天');assert.equal(out.pending.length,0);assert.equal(out.sessions[1].start,'16:00');assert.equal(JSON.stringify(out.sessions[0]),oldFirst);
});
test('取消只针对明确一场，歧义保留原场次，不要取消不执行删除',()=>{
 const s=state();apply(s,'第1天09:00-10:00在合成馆参加讲座；第2天14:00-15:00在另一馆参加讲座');let out=apply(s,'不要取消合成馆讲座');assert.equal(out.sessions.length,2);assert.equal(out.sessionsChanged,false);out=apply(s,'取消讲座');assert.equal(out.sessions.length,2);assert.match(out.questions.join(''),/哪一场/);out=apply(s,'另一馆');assert.equal(out.sessions.length,1);assert.equal(out.sessions[0].venue,'合成馆');
});
test('多个备选时段或馆名不自动取第一项，合法明确时段不再多问确认',()=>{
 let out=interpretSessionTurn(state(),'第2天在合成馆参加讲座，14:00-15:00或16:00-17:00');assert.equal(out.sessions.length,0);assert.match(out.questions.join(''),/哪个起止时间/);out=interpretSessionTurn(state(),'第2天14:00-15:00在合成馆或另一馆参加讲座');assert.equal(out.sessions.length,0);assert.match(out.questions.join(''),/哪座/);out=interpretSessionTurn(state(),'第2天14:00-15:00在合成馆参加讲座');assert.equal(out.sessions.length,1);assert.deepEqual(out.questions,[]);
});
test('只给月日不借当前年份，跨夜没有endDate追问；明确双日期跨夜可记录',()=>{
 let out=interpretSessionTurn(state(),'11月21日14:00-15:00在合成馆参加讲座');assert.equal(out.sessions.length,0);assert.match(out.questions.join(''),/完整年月日/);out=interpretSessionTurn(state(),'第2天23:00-01:00在合成馆观看演出');assert.equal(out.sessions.length,0);assert.match(out.questions.join(''),/跨午夜/);out=interpretSessionTurn(state(),'2026年11月20日23:00至2026年11月21日01:00在合成馆观看演出');assert.equal(out.sessions.length,1);assert.equal(out.sessions[0].endDate,'2026-11-21');
});
test('重复同一明确场次不重复增加，只有模型产物而没有当前用户指令不创建场次',()=>{
 const s=state(),message='第2天14:00-15:30在合成馆参加讲座';apply(s,message);const out=apply(s,message);assert.equal(out.sessions.length,1);assert.equal(out.sessionsChanged,false);s.artifacts={'03':{result:{data:{sessions:[{venue:'另一馆',source:'user_constraint',isBooked:true}]}}}};assert.equal(interpretSessionTurn(s,'在吗').sessions.length,1);
});
test('多场次更正后补旧日序只用来定位，不覆盖已明确的新日期日序',()=>{
 const s=state();apply(s,'第1天09:00-10:00在合成馆参加讲座；第2天14:00-15:00在合成馆参加讲座');apply(s,'把合成馆讲座改到第3天16:00-17:00');const out=apply(s,'第2天那场');assert.equal(out.pending.length,0);assert.equal(out.sessions[0].day,1);assert.equal(out.sessions[1].day,3);assert.equal(out.sessions[1].start,'16:00');
});
test('只补年份和跨夜结束年月日均可续填，不要求重复整个场次',()=>{
 const s=state();apply(s,'11月21日14:00-15:00在合成馆参加讲座');let out=apply(s,'2026年');assert.equal(out.sessions.length,1);assert.equal(out.sessions[0].date,'2026-11-21');apply(s,'第2天23:00-01:00在另一馆观看演出');out=apply(s,'2026年11月22日结束');assert.equal(out.sessions.length,2);assert.equal(out.sessions[1].day,2);assert.equal(out.sessions[1].endDate,'2026-11-22');assert.equal(out.pending.length,0);
});
test('明确只改开始或结束时刻，其他合法端点保留，不无谓重复确认',()=>{
 const s=state();apply(s,'第2天14:00-15:30在合成馆参加讲座');let out=apply(s,'把合成馆讲座开始时间改为14:30');assert.equal(out.sessions[0].start,'14:30');assert.equal(out.sessions[0].end,'15:30');assert.deepEqual(out.questions,[]);out=apply(s,'把合成馆讲座结束时间改为16:00');assert.equal(out.sessions[0].start,'14:30');assert.equal(out.sessions[0].end,'16:00');assert.deepEqual(out.questions,[]);
});
test('带前缀的模型data也不是本轮用户决定，模糊预计和时段自相矛盾均不当成明确固定时间',()=>{
 const model='模型data：{"venue":"合成馆","date":"2026-11-21","start":"14:00","end":"15:30","description":"参加讲座","isBooked":true,"source":"user_constraint"}';assert.equal(interpretSessionTurn(state(),model).handled,false);let out=interpretSessionTurn(state(),'第2天预计14:00-15:30在合成馆参加讲座');assert.equal(out.sessions.length,0);assert.ok(out.questions.length>0);out=interpretSessionTurn(state(),'第2天下午0:30-1:30在合成馆参加讲座');assert.equal(out.sessions.length,0);assert.match(out.questions.join(''),/时刻无效/);
});
const remaining=(message,out)=>out.consumedSpans.slice().sort((a,b)=>b.start-a.start).reduce((value,span)=>value.slice(0,span.start)+' '.repeat(span.end-span.start)+value.slice(span.end),message);
const exactSpans=(message,out)=>{
 let end=0;for(const span of out.consumedSpans){assert.ok(span.start>=end);assert.ok(span.end>span.start);assert.equal(span.raw,message.slice(span.start,span.end));end=span.end;}
};
test('复合长句只消费固定场次原文，出发返校日期、团体人数和预算仍留给需求分析',()=>{
 const message='  2026年11月20日出发，2026年11月21日14:00-15:30在合成馆参加讲座，必须参加，已预约17人，2026年11月22日18:00前返校，人数改21，人均500元。  ';
 const out=interpretSessionTurn(state(),message);assert.equal(out.sessions.length,1);const row=out.sessions[0];assert.equal(row.date,'2026-11-21');assert.equal(row.start,'14:00');assert.equal(row.required,true);assert.equal(row.bookingClaim,'已预约17人');assert.equal(row.providerConfirmation,'unknown');assert.deepEqual(out.questions,[]);exactSpans(message,out);
 assert.deepEqual(out.consumedSpans.map(x=>x.raw),['2026年11月21日14:00-15:30在合成馆参加讲座，必须参加，已预约17人']);
 const rest=remaining(message,out);for(const keep of ['2026年11月20日出发','2026年11月22日18:00前返校','人数改21','人均500元'])assert.ok(rest.includes(keep),keep);assert.ok(!rest.includes('已预约17人'));assert.equal(out.evidence[0].fields.date,'2026年11月21日');assert.equal(out.evidence[0].fields.venue,'合成馆');assert.equal(out.evidence[0].fields.start,'14:00');
});
test('只有日号的课程不借用出发年月，逗号前出发日期不构成多场次日期',()=>{
 const message='20日出发，21日14:00-15:30在A参加讲座，必须参加，人均500元';const out=interpretSessionTurn(state(),message);assert.equal(out.sessions.length,0);assert.equal(out.pending.length,1);assert.equal(out.pending[0].fields.venue,'A');assert.equal(out.pending[0].fields.date,undefined);assert.equal(out.pending[0].partialDate,'21日');assert.equal(out.pending[0].fields.start,'14:00');assert.deepEqual(out.pending[0].ambiguous,[]);assert.match(out.questions.join(''),/21日/);exactSpans(message,out);assert.equal(out.consumedSpans[0].raw,'21日14:00-15:30在A参加讲座，必须参加');assert.equal(out.evidence[0].fields.partialDate,'21日');
});
test('相邻纯日序时刻和手填原馆片段可合并，场馆名含课程也不当成另一场活动',()=>{
 const message='20日出发，第2天，14:00-15:30，在新课程空间，参加木工课程，必须参加，人均预算500元，周日18:00前返校';const out=interpretSessionTurn(state(),message);assert.equal(out.sessions.length,1);assert.equal(out.sessions[0].venue,'新课程空间');assert.equal(out.sessions[0].day,2);assert.equal(out.sessions[0].description,'木工课程');assert.equal(out.sessions[0].required,true);exactSpans(message,out);assert.equal(out.consumedSpans[0].raw,'第2天，14:00-15:30，在新课程空间，参加木工课程，必须参加');assert.ok(remaining(message,out).includes('20日出发'));
});
test('pending补答同轮改人数只消费日期和场次时刻，原馆和原话续存',()=>{
 const s=state();apply(s,'我们要在合成馆参加木工课程');const message='人数改21，第2天，14:00-15:30，人均预算500元';const out=apply(s,message);assert.equal(out.sessions.length,1);assert.equal(out.pending.length,0);assert.equal(out.sessions[0].venue,'合成馆');assert.equal(out.sessions[0].day,2);assert.equal(out.sessions[0].start,'14:00');assert.match(out.sessions[0].raw,/我们要在合成馆参加木工课程/);exactSpans(message,out);assert.deepEqual(out.consumedSpans.map(x=>x.raw),['第2天','14:00-15:30']);assert.ok(remaining(message,out).includes('人数改21'));assert.ok(remaining(message,out).includes('人均预算500元'));
});
test('场次pending不能吞用户新说的出发抵达离开返校和餐休信息',()=>{
 const s=state();apply(s,'在合成馆参加讲座');const before=JSON.stringify(s.pendingFixedSessions),message='2026年11月20日出发，11月21日09:00抵达，11月22日16:00离开，18:00返校，人数改21，午餐12:00-13:00';const out=interpretSessionTurn(s,message);assert.equal(out.handled,false);assert.equal(out.changed,false);assert.equal(JSON.stringify(out.pending),before);assert.deepEqual(out.consumedSpans,[]);
});
test('更正取消的消费边界也不吸收同轮总人数与返校条件',()=>{
 const s=state();apply(s,'第2天14:00-15:30在合成馆参加讲座');let message='人数改21，把合成馆讲座改到16:00-17:30，周日18:00前返校',out=apply(s,message);assert.equal(out.sessions[0].start,'16:00');assert.deepEqual(out.consumedSpans.map(x=>x.raw),['把合成馆讲座改到16:00-17:30']);exactSpans(message,out);message='取消合成馆讲座，2026年11月20日出发';out=apply(s,message);assert.equal(out.sessions.length,0);assert.deepEqual(out.consumedSpans.map(x=>x.raw),['取消合成馆讲座']);assert.ok(remaining(message,out).includes('2026年11月20日出发'));
});
test('pending只补日号也被精确消费且仍追问年月，出发年月不用于推断课程',()=>{
 const s=state();apply(s,'在合成馆参加讲座');const message='21日，人数改21，2026年11月20日出发';let out=apply(s,message);assert.equal(out.sessions.length,0);assert.equal(out.pending[0].partialDate,'21日');assert.deepEqual(out.consumedSpans.map(x=>x.raw),['21日']);assert.match(out.questions.join(''),/21日/);assert.ok(remaining(message,out).includes('2026年11月20日出发'));out=apply(s,'14:00-15:30');assert.equal(out.pending[0].partialDate,'21日');assert.equal(out.pending[0].fields.date,undefined);
});
test('补起止不丢先前月日，随后只补年份仍可续填且人数在场次外',()=>{
 const s=state();apply(s,'11月21日在合成馆参加课程');apply(s,'14:00-15:30，人数改21');const message='2026年，人均预算500元';const out=apply(s,message);assert.equal(out.sessions.length,1);assert.equal(out.sessions[0].date,'2026-11-21');assert.equal(out.sessions[0].start,'14:00');assert.deepEqual(out.consumedSpans.map(x=>x.raw),['2026年']);assert.ok(remaining(message,out).includes('人均预算500元'));exactSpans(message,out);
});
