'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const daily=require('./daily-planning.cjs');
const {parseDuration}=require('./duration-spec.cjs');
const catalog=Array.from({length:8},(_,i)=>({name:`半日合成场馆${i+1}`,suggestedMinutes:60,verification:'合成测试，无真实场馆资料'}));
const state=(tripDays,message)=>({requirements:{destination:'合成城市',tripDays},durationSpec:message?parseDuration(message).durationSpec:null,selectedSpots:[],artifacts:{},awaiting:null});
function ready(tripDays,message){const s=state(tripDays,message);daily.gate(s,{candidates:catalog});daily.handle(s,'使用这份作息');return s;}
test('unknown half-day pauses on period before routine or targets, and cannot confirm an all-zero day',()=>{
  const s=state(0.5,'研学半天'),out=daily.gate(s,{candidates:catalog});
  assert.equal(s.dailyPlan.tripDays,0.5);assert.equal(s.dailyPlan.calendarDayCount,1);assert.equal(s.awaiting.kind,'daily_duration');assert.equal(s.awaiting.questionSpecs[0].field,'partialPortion');assert.match(out.reply,/上午还是下午/);assert.equal(s.dailyPlan.routine,null);
  daily.handle(s,'确认每日景点');assert.equal(s.dailyPlan.confirmed,false);assert.equal(s.awaiting.kind,'daily_duration');assert.deepEqual(s.dailyPlan.days,{});
  s.durationSpec=parseDuration('下午',s.durationSpec).durationSpec;
  const resumed=daily.gate(s,{});assert.equal(s.awaiting.kind,'daily_routine');assert.match(resumed.reply,/确认吃饭和休息/);
});
test('one-and-half-day unresolved allocation asks which day and period without filling either calendar date',()=>{
  const s=state(1.5,'研学一天半'),out=daily.gate(s,{candidates:catalog});
  assert.equal(s.dailyPlan.calendarDayCount,2);assert.equal(s.awaiting.kind,'daily_duration');assert.equal(s.awaiting.questionSpecs[0].field,'durationDays');assert.match(out.reply,/第几天、上午还是下午/);assert.deepEqual(daily.targetsFor(s,1),{AM:0,PM:0,EVENING:0});assert.deepEqual(daily.targetsFor(s,2),{AM:0,PM:0,EVENING:0});
  assert.equal(daily.handle(s,'后面都帮我选').resumeRole,undefined);assert.equal(s.dailyPlan.confirmed,false);
});
test('explicit afternoon half-day asks only PM quantity and filters routine windows without inventing a half-day clock',()=>{
  const s=ready(0.5,'研学半天，安排在下午');
  assert.equal(s.awaiting.kind,'daily_targets');const prompt=daily.handle(s,'不知道几个');assert.match(prompt.reply,/半天（下午）/);assert.match(prompt.reply,/下午想去几个/);assert.doesNotMatch(prompt.reply,/上午|晚间|全天|共1天/);
  assert.deepEqual(Object.keys(daily.activityWindows(s,1)),['PM']);assert.deepEqual(daily.activityWindows(s,1).PM,{start:780,end:1080,minutes:300});
  daily.handle(s,'下午1');assert.deepEqual(daily.targetsFor(s,1),{AM:0,PM:1,EVENING:0});assert.equal(s.dailyPlan.current.period,'PM');assert.equal(daily.nextSlot(s).day,1);
  const review=daily.handle(s,'1');assert.match(review.reply,/共半天（下午）/);assert.doesNotMatch(review.reply,/上午留白|晚间留白|共1天/);
  const result=daily.handle(s,'确认每日景点');assert.equal(result.resumeRole,'04');assert.equal(s.dailyPlan.confirmed,true);assert.deepEqual(s.selectedSpots,['半日合成场馆1']);assert.equal(s.dailyPlan.tripDays,0.5);
});
test('recommended half-day targets show only allowed period and do not silently allocate morning or evening',()=>{
  const s=ready(0.5,'研学一个上午'),out=daily.handle(s,'推荐轻松节奏');
  assert.match(out.reply,/第1天上午1个/);assert.doesNotMatch(out.reply,/下午|晚间|每天上午/);assert.deepEqual(s.dailyPlan.targetProposal,{AM:1,PM:0,EVENING:0});
  daily.handle(s,'确认数量');daily.handle(s,'后面都帮我选');assert.equal(s.dailyPlan.days[1].PM,undefined);assert.equal(s.dailyPlan.days[1].EVENING,undefined);assert.deepEqual(s.dailyPlan.days[1].AM.names,['半日合成场馆1']);
});
test('positive quantity in excluded period is an explicit duration conflict, not a duration update or partial apply',()=>{
  const s=ready(0.5,'研学半天，安排在下午'),before=JSON.stringify(s.dailyPlan.targets);
  const out=daily.handle(s,'上午1，下午2');assert.match(out.reply,/不包含第1天上午/);assert.equal(JSON.stringify(s.dailyPlan.targets),before);assert.equal(s.requirements.tripDays,0.5);assert.deepEqual(s.dailyPlan.days,{});
  daily.handle(s,'下午1');const bad=daily.handle(s,'第1天晚上目标改为1');assert.match(bad.reply,/不包含第1天晚间/);assert.equal(daily.targetsFor(s,1).EVENING,0);assert.equal(s.dailyPlan.targets.defaults.PM,1);
  s.requirements.tripDays=1;s.durationSpec=parseDuration('改成一天',s.durationSpec).durationSpec;
  daily.gate(s,{});const okay=daily.handle(s,'上午1，下午1，晚上1');assert.equal(okay.changed,true);assert.deepEqual(daily.targetsFor(s,1),{AM:1,PM:1,EVENING:1});
});
test('one-and-half-day loops include day two, permit its allowed PM edits and reject day three',()=>{
  const s=ready(1.5,'研学一天半，第2天下午安排半天');
  const result=daily.handle(s,'第1天上午1，下午0，晚上0；第2天下午1');assert.equal(result.changed,true);assert.deepEqual(daily.targetsFor(s,2),{AM:0,PM:1,EVENING:0});
  daily.handle(s,'1');assert.equal(s.dailyPlan.current.day,2);assert.equal(s.dailyPlan.current.period,'PM');
  daily.handle(s,'1');assert.deepEqual(s.dailyPlan.days[2].PM.names,['半日合成场馆2']);assert.match(daily.handle(s,'确认每日景点').reply,/每日景点意向已确认/);
  s.awaiting={kind:'daily_review'};let out=daily.handle(s,'第2天午餐11:30-12:30');assert.equal(out.changed,true);assert.equal(daily.routineFor(s,2).lunch,'11:30-12:30');
  out=daily.handle(s,'第3天午餐11:30-12:30');assert.match(out.reply,/超出/);assert.equal(s.dailyPlan.routine.dayOverrides[3],undefined);
});
test('calendar shrink retains second row for 1.5 days and removes only genuinely out-of-range rows and overrides',()=>{
  const s=ready(2);daily.handle(s,'每天上午0，下午1，晚上0');daily.handle(s,'后面都帮我选');daily.handle(s,'确认每日景点');
  s.dailyPlan.targets.overrides[2]={PM:2};s.dailyPlan.routine.dayOverrides[2]={lunch:'11:30-12:30'};const day2=JSON.stringify(s.dailyPlan.days[2]);
  s.requirements.tripDays=1.5;s.durationSpec=parseDuration('研学一天半，第2天下午安排半天').durationSpec;daily.ensure(s);
  assert.equal(s.dailyPlan.calendarDayCount,2);assert.equal(JSON.stringify(s.dailyPlan.days[2]),day2);assert.equal(s.dailyPlan.targets.overrides[2].PM,2);assert.equal(s.dailyPlan.routine.dayOverrides[2].lunch,'11:30-12:30');
  s.requirements.tripDays=0.5;s.durationSpec=parseDuration('研学半天，安排在下午').durationSpec;daily.ensure(s);
  assert.equal(s.dailyPlan.days[2],undefined);assert.equal(s.dailyPlan.targets.overrides[2],undefined);assert.equal(s.dailyPlan.routine.dayOverrides[2],undefined);assert.equal(s.dailyPlan.tripDays,0.5);
});
test('duration change retains excluded selected names but marks unconfirmed and requires explicit adjustment or clearing',()=>{
  const s=ready(1);daily.handle(s,'上午1，下午1，晚上0');daily.handle(s,'1');daily.handle(s,'2');daily.handle(s,'确认每日景点');assert.equal(s.dailyPlan.confirmed,true);
  const originalAM=[...s.dailyPlan.days[1].AM.names],originalPM=[...s.dailyPlan.days[1].PM.names],selected=[...s.selectedSpots];
  s.requirements.tripDays=0.5;s.durationSpec=parseDuration('改成半天，安排在下午').durationSpec;
  let out=daily.gate(s,{});assert.equal(s.dailyPlan.confirmed,false);assert.equal(s.dailyPlan.days[1].AM.status,'duration_conflict');assert.deepEqual(s.dailyPlan.days[1].AM.names,originalAM);assert.deepEqual(s.dailyPlan.days[1].PM.names,originalPM);assert.deepEqual(s.selectedSpots,selected);assert.deepEqual(daily.selectedNames(s),originalPM);assert.match(out.reply,/原选.*超出当前时长，未确认/);
  out=daily.handle(s,'确认每日景点');assert.equal(out.resumeRole,undefined);assert.equal(s.dailyPlan.confirmed,false);assert.match(out.reply,/需调整或撤销/);
  daily.handle(s,'第1天上午清空本时段');assert.deepEqual(s.dailyPlan.days[1].AM.names,[]);assert.deepEqual(s.dailyPlan.days[1].PM.names,originalPM);assert.equal(daily.handle(s,'确认每日景点').resumeRole,'04');assert.deepEqual(s.selectedSpots,originalPM);
});
test('same half-day switches from AM to PM without numeric change, retains names and cannot confirm pending count from excluded slot',()=>{
  const s=ready(0.5,'研学半天，上午');daily.handle(s,'上午1');daily.handle(s,'半日合成场馆1、半日合成场馆2');assert.ok(s.dailyPlan.pendingSelection);
  s.durationSpec=parseDuration('下午',s.durationSpec).durationSpec;const out=daily.handle(s,'确认调整数量');
  assert.equal(out.resumeRole,undefined);assert.equal(s.dailyPlan.days[1]?.AM,undefined);assert.equal(s.dailyPlan.targets.overrides[1]?.AM,undefined);assert.match(out.reply,/超出当前时长/);
});
test('restored duration does not erase names or old target intentions; excluded selections need confirmation again',()=>{
  const s=ready(1);daily.handle(s,'上午1，下午0，晚上0');daily.handle(s,'1');daily.handle(s,'确认每日景点');
  s.requirements.tripDays=0.5;s.durationSpec=parseDuration('研学半天，下午').durationSpec;daily.ensure(s);assert.equal(s.dailyPlan.targets.defaults.AM,1);assert.equal(daily.targetsFor(s,1).AM,0);assert.equal(s.dailyPlan.days[1].AM.status,'duration_conflict');
  s.requirements.tripDays=1;s.durationSpec=parseDuration('改成一天',s.durationSpec).durationSpec;daily.gate(s,{});
  assert.equal(daily.targetsFor(s,1).AM,1);assert.equal(s.dailyPlan.days[1].AM.status,'needs_choice');assert.deepEqual(s.dailyPlan.days[1].AM.names,['半日合成场馆1']);assert.equal(s.dailyPlan.confirmed,false);
});
test('excluded-slot partial removal keeps the other original names and cannot create a replacement allocation',()=>{
  const s=ready(1);daily.handle(s,'上午2，下午0，晚上0');daily.handle(s,'1、2');daily.handle(s,'确认每日景点');
  s.requirements.tripDays=0.5;s.durationSpec=parseDuration('研学半天，下午').durationSpec;daily.gate(s,{});
  const out=daily.handle(s,'第1天上午移除半日合成场馆1');assert.equal(out.changed,true);assert.deepEqual(s.dailyPlan.days[1].AM.names,['半日合成场馆2']);assert.equal(s.dailyPlan.days[1].AM.status,'duration_conflict');assert.match(out.reply,/原选半日合成场馆2/);assert.equal(s.dailyPlan.confirmed,false);
});
test('unknown or mismatched duration never preserves a prior empty-plan confirmation',()=>{
  const s=ready(1);daily.handle(s,'上午0，下午0，晚上0');daily.handle(s,'确认每日景点');assert.equal(s.dailyPlan.confirmed,true);
  s.durationSpec={value:0.5,days:[{day:1,portion:'FULL'}]};const out=daily.gate(s,{});assert.equal(s.awaiting.kind,'daily_duration');assert.equal(s.awaiting.questionSpecs[0].field,'durationSpec');assert.equal(s.dailyPlan.confirmed,false);assert.match(out.reply,/1天与时段记录未能对应/);assert.doesNotMatch(out.reply,/这个半天/);
});
