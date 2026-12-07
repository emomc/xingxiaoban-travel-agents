'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {parseDuration}=require('./duration-spec.cjs');

test('全程是明确总时长，单站与全程车程住宿仍不冒充整体研学量',()=>{
 assert.equal(parseDuration('全程4天包含所有往返交通').durationSpec.value,4);
 assert.equal(parseDuration('全程半天，安排在下午').durationSpec.value,0.5);
 assert.equal(parseDuration('第一站2天，全程4天').durationSpec.value,4);
 for(const message of ['第一站全程2天','第二站研学2天','全程车程2天','全程住宿2天'])assert.equal(parseDuration(message).durationSpec,null,message);
});
test('范围、负数不取尾数；局部车程范围与日期范围不变成总时长',()=>{
 const old=parseDuration('研学2天').durationSpec;
 for(const message of ['研学1到2天','研学1.5-2天','研学-1天']){const out=parseDuration(message,old);assert.equal(out.status,'needs_clarification',message);assert.equal(out.changed,false,message);assert.deepEqual(out.durationSpec,old,message);}
 for(const message of ['车程1到2天','2026-11-20日出发','20到22日出发']){const out=parseDuration(message,old);assert.equal(out.changed,false,message);assert.equal(out.status,'unchanged',message);}
});
test('明确半天改下午保留原值，已知半日在第2天时只改时段不重问日期',()=>{
 const old=parseDuration('研学一天半，第2天上午安排半天').durationSpec,out=parseDuration('这半天改到下午',old);
 assert.equal(out.durationSpec.value,1.5);assert.equal(out.durationSpec.partialDayIndex,2);assert.equal(out.durationSpec.partialPortion,'PM');assert.deepEqual(out.durationSpec.days.map(x=>x.portion),['FULL','PM']);assert.equal(out.questions.length,0);
 const bare=parseDuration('上午',out.durationSpec);assert.equal(bare.durationSpec.partialDayIndex,2);assert.equal(bare.durationSpec.partialPortion,'AM');assert.equal(bare.questions.length,0);
 assert.equal(parseDuration('下午半天').durationSpec.value,0.5);
});
test('半天保留0.5和原话，不改称全天，未说明上午下午只问时段',()=>{
 const out=parseDuration('我们想研学半天');assert.equal(out.durationSpec.raw,'半天');assert.equal(out.durationSpec.value,0.5);assert.equal(out.durationSpec.calendarDayCount,1);assert.equal(out.durationSpec.partialPortion,'unknown');assert.equal(out.durationSpec.days[0].dayFraction,0.5);assert.equal(out.durationSpec.days[0].portion,'unknown');assert.equal(out.questions[0].field,'partialPortion');assert.equal(out.durationSpec.days[0].start,null);assert.equal(out.durationSpec.days[0].end,null);
});
test('明确上午下午是半日意向，不补08:00或13:00钟点',()=>{
 for(const [message,p]of [['只玩上午','AM'],['研学下午半天','PM'],['一上午','AM'],['下午','PM']]){const out=parseDuration(message);assert.equal(out.durationSpec.value,0.5,message);assert.equal(out.durationSpec.partialPortion,p,message);assert.equal(out.status,'ready',message);assert.ok(!JSON.stringify(out).includes('13:00'));assert.ok(!JSON.stringify(out).includes('08:00'));}
});
test('一日一天仍是原数值1，只表达白天意向而非预约或全天可用保证',()=>{
 for(const message of ['想安排一日游','研学一天','1天']){const out=parseDuration(message);assert.equal(out.durationSpec.value,1);assert.equal(out.durationSpec.calendarDayCount,1);assert.equal(out.durationSpec.days[0].portion,'FULL');assert.equal(out.durationSpec.days[0].intentOnly,true);assert.equal(out.questions.length,0);}
});
test('一天半保留1.5，但未说明半天在哪一日时不默认第一天全天第二天上午',()=>{
 const out=parseDuration('计划研学一天半');assert.equal(out.durationSpec.raw,'一天半');assert.equal(out.durationSpec.originalValue,'一天半');assert.equal(out.durationSpec.value,1.5);assert.equal(out.durationSpec.calendarDayCount,2);assert.equal(out.durationSpec.partialPortion,'unknown');assert.equal(out.durationSpec.partialDayIndex,null);assert.ok(out.durationSpec.days.every(x=>x.portion==='unknown'&&x.dayFraction===null));assert.equal(out.questions[0].field,'durationDays');
});
test('明确0.5和1.5天不丢数值或原表达，不由交通是否计入另改游玩量',()=>{
 for(const [message,value,raw]of [['出游0.5天包含往返交通',0.5,'0.5天'],['净研学1.5天不含往返',1.5,'1.5天'],['研学0.50天',0.5,'0.50天']]){const out=parseDuration(message);assert.equal(out.durationSpec.value,value);assert.equal(out.durationSpec.raw,raw);assert.equal(out.durationSpec.travelTimeIncluded,undefined);}
});
test('第2天下午、返校钟点、车程课程或住宿时长不误当总游玩天数',()=>{
 for(const message of ['第2天下午去博物馆','第二天下午','周日18点前返校','往返车程半天','车程半天才能到','上午9点出发','课程半天','培训半天','住宿一晚','住半天','2026年11月20日出发','20日出发','11或12日出发']){const out=parseDuration(message);assert.equal(out.durationSpec,null,message);assert.equal(out.changed,false,message);}
});
test('整体研学与局部车程/课程同句时只用明确的整体时长',()=>{
 let out=parseDuration('研学一天半，包括半天往返车程');assert.equal(out.durationSpec.value,1.5);out=parseDuration('研学2天，每天课程半天');assert.equal(out.durationSpec.value,2);out=parseDuration('上课半天，出游一日');assert.equal(out.durationSpec.value,1);
});
test('半天的后续上午短答只完善时段，不改已知原时长',()=>{
 const old=parseDuration('研学半天').durationSpec,snapshot=JSON.stringify(old),out=parseDuration('上午',old);assert.equal(out.durationSpec.raw,'半天');assert.equal(out.durationSpec.value,0.5);assert.equal(out.durationSpec.partialPortion,'AM');assert.equal(out.questions.length,0);assert.equal(JSON.stringify(old),snapshot);const changed=parseDuration('不是上午，而是下午',out.durationSpec);assert.equal(changed.durationSpec.value,0.5);assert.equal(changed.durationSpec.partialPortion,'PM');assert.equal(changed.questions.length,0);
});
test('一天半明确半日在第几天后才分配剩余全天，不借第2天下午景点编辑改总时长',()=>{
 const old=parseDuration('研学一天半').durationSpec;let out=parseDuration('第2天下午',old);assert.equal(out.durationSpec.value,1.5);assert.equal(out.durationSpec.partialDayIndex,2);assert.deepEqual(out.durationSpec.days.map(x=>x.portion),['FULL','PM']);assert.equal(out.questions.length,0);
 out=parseDuration('第2天下午去博物馆',old);assert.equal(out.changed,false);assert.equal(out.durationSpec.partialDayIndex,null);out=parseDuration('研学一天半，第一天半天在下午');assert.equal(out.durationSpec.value,1.5);assert.deepEqual(out.durationSpec.days.map(x=>x.portion),['PM','FULL']);
});
test('多互斥时长含共享单位先问，不取最后一个候选；上午下午互斥保留0.5待确认时段',()=>{
 for(const message of ['半天或一天','0.5或1.5天','研学一天半还是两天']){const out=parseDuration(message);assert.equal(out.durationSpec,null,message);assert.equal(out.status,'needs_clarification');assert.ok(out.proposal.candidates.length>=2,message);}
 const out=parseDuration('研学半天，上午或下午');assert.equal(out.durationSpec.value,0.5);assert.equal(out.durationSpec.partialPortion,'unknown');assert.equal(out.questions[0].field,'partialPortion');
});
test('否定无新时长先问，明确合法更正直接更新，不再额外确认数值',()=>{
 const old=parseDuration('研学一天').durationSpec;let out=parseDuration('不是一天',old);assert.equal(out.durationSpec,null);assert.equal(out.status,'needs_clarification');out=parseDuration('改成半天',old);assert.equal(out.durationSpec.value,0.5);assert.equal(out.questions[0].field,'partialPortion');assert.ok(!out.questions[0].question.includes('改成半天吗'));
 out=parseDuration('不是半天，改为一天半',parseDuration('半天').durationSpec);assert.equal(out.durationSpec.value,1.5);assert.ok(out.questions.every(q=>q.field!=='durationSpec'));out=parseDuration('更正为1.5天');assert.equal(out.durationSpec.value,1.5);out=parseDuration('不是半天是一天半');assert.equal(out.durationSpec.value,1.5);out=parseDuration('半天不行',old);assert.equal(out.status,'needs_clarification');
});
test('非法数值不被取整或用默认数替换；小于半日粒度的值仍保留原数值待问具体时段',()=>{
 for(const message of ['研学0天','出游10001天','研学0.5天半']){const out=parseDuration(message);assert.equal(out.durationSpec,null,message);assert.equal(out.status,'needs_clarification');assert.ok(out.proposal);}
 const out=parseDuration('研学0.25天');assert.equal(out.durationSpec.value,0.25);assert.equal(out.durationSpec.calendarDayCount,1);assert.ok(out.durationSpec.days.every(x=>x.portion==='unknown'));assert.equal(out.status,'needs_clarification');
});
test('无本轮明确变化时只保留上轮spec，不把无关描述或上次出游覆盖本次',()=>{
 const old=parseDuration('研学一天半').durationSpec,snapshot=JSON.stringify(old);for(const message of ['预算改成500元','第2天下午只安排一个景点','去年旅行半天','老师18点前返校']){const out=parseDuration(message,old);assert.equal(out.changed,false,message);assert.deepEqual(out.durationSpec,old,message);assert.equal(out.questions.length,0,message);}assert.equal(JSON.stringify(old),snapshot);
});
