'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const c=require('./candidate-selection.cjs');
const state=()=>({requirements:{departCity:'呼和浩特',tripDays:2,travelTimeIncluded:true,studyDirection:'实践'},selectedSpots:['已选合成馆'],confirmedDestination:false,dailyPlan:{days:{1:{AM:{names:['已选合成馆'],status:'confirmed'}}}}});
test('双视角真实任务分别收集，不预先确认城市；最多3主候选，重复城市保留双方来源',()=>{
 const s=state(),before=JSON.stringify(s.requirements);assert.equal(c.nextView(s),'study_value');
 c.collectBatch(s,'study_value',[{city:'包头市',studyAngle:'观察工业与地域文化',reason:'主题贴合'},{city:'大同',studyAngle:'历史文化探究'},{city:'第三个应截断'}],{taskId:'synthetic-task-a'});assert.equal(c.nextView(s),'organization_ease');assert.equal(c.mergeCandidates(s).complete,false);
 c.collectBatch(s,'organization_ease',[{city:'乌兰察布',studyAngle:'草原生态观察',reason:'可进一步查证组织条件'},{city:'包头',studyAngle:'工业体验',reason:'便于比较交通方式'}],{taskId:'synthetic-task-b'});
 const merged=c.mergeCandidates(s);assert.equal(c.nextView(s),null);assert.equal(merged.complete,true);assert.equal(merged.candidates.length,3);assert.equal(merged.candidates[0].city,'包头');assert.deepEqual(merged.candidates[0].views,['study_value','organization_ease']);assert.deepEqual(merged.candidates[0].perspectives.map(x=>x.taskId),['synthetic-task-a','synthetic-task-b']);assert.equal(s.confirmedDestination,false);assert.equal(JSON.stringify(s.requirements),before);assert.ok(merged.candidates.every(x=>/待核实/.test(x.verification)));
});
test('同一批重复与语法无效城市去重过滤，不能用同一个task冒充双视角',()=>{
 const s=state();c.collectBatch(s,'study_value',[{city:'包头'},{city:'包头市'},{city:'换一批'},{city:'霍林郭勒'}],{taskId:'same'});assert.equal(c.collectBatch(s,'organization_ease',[{city:'北京'}],{taskId:'same'}).reason,'reused_task');assert.equal(c.nextView(s),'organization_ease');c.collectBatch(s,'organization_ease',[],{taskId:'another'});const merged=c.mergeCandidates(s);assert.deepEqual(merged.candidates.map(x=>x.city),['包头','霍林郭勒']);assert.deepEqual(merged.emptyViews,['organization_ease']);
});
test('空批次也结束对应视角，整轮无候选诚实返回空，不循环伪造补齐',()=>{
 const s=state();c.collectBatch(s,'study_value',null);assert.equal(c.nextView(s),'organization_ease');c.collectBatch(s,'organization_ease',[]);const merged=c.mergeCandidates(s);assert.equal(merged.complete,true);assert.equal(merged.status,'no_new_candidates');assert.deepEqual(merged.candidates,[]);assert.equal(c.nextView(s),null);
});
test('只有展示过的城市进入刷新排除，刷新不清需求与日计划，旧轮回包拒绝',()=>{
 const s=state();c.collectBatch(s,'study_value',[{city:'包头'},{city:'大同'}]);c.collectBatch(s,'organization_ease',[{city:'乌兰察布'},{city:'北京'}]);const old=c.mergeCandidates(s);c.recordShown(s,old.candidates);const before={requirements:JSON.stringify(s.requirements),days:JSON.stringify(s.dailyPlan.days),selected:JSON.stringify(s.selectedSpots)};
 const refresh=c.startRefresh(s);assert.deepEqual(refresh.excludeCities,old.candidates.map(x=>x.city));assert.equal(c.nextView(s),'study_value');assert.equal(c.collectBatch(s,'study_value',[{city:'北京'}],{refreshId:old.roundId}).reason,'stale_refresh');
 c.collectBatch(s,'study_value',[{city:'包头'},{city:'北京'}],{refreshId:refresh.refreshId});c.collectBatch(s,'organization_ease',[{city:'北京'},{city:'大连'}],{refreshId:refresh.refreshId});const next=c.mergeCandidates(s);assert.deepEqual(next.candidates.map(x=>x.city),['北京','大连']);c.recordShown(s,next.candidates);assert.equal(s.candidateRefresh.status,'complete');assert.equal(JSON.stringify(s.requirements),before.requirements);assert.equal(JSON.stringify(s.dailyPlan.days),before.days);assert.equal(JSON.stringify(s.selectedSpots),before.selected);
});
test('更改出发地或研学方向后重新收集，不能混合不同约束的视角批次',()=>{
 const s=state();c.collectBatch(s,'study_value',[{city:'包头'}]);const round=c.mergeCandidates(s).roundId;s.requirements.studyDirection='生态';assert.equal(c.nextView(s),'study_value');assert.notEqual(c.mergeCandidates(s).roundId,round);assert.deepEqual(c.mergeCandidates(s).candidates,[]);
});
test('手填县级城市、口语和当前展示序号都能选；换一批、不选、自己填写不是城市',()=>{
 const s=state();c.recordShown(s,[{city:'包头'},{city:'大同'}]);assert.equal(c.readManualCity(s,'2'),'大同');assert.equal(c.readManualCity(s,'要不去霍林郭勒吧'),'霍林郭勒');assert.equal(c.readManualCity(s,'阿尔山'),'阿尔山');for(const text of ['换一批','换一下','其他','不选','暂不选','自己填写','手动填写','再推荐几个城市','不要去大同','1、2'])assert.equal(c.readManualCity(s,text),null,text);s.pendingClarifications={destination:{kind:'typo'}};assert.equal(c.readManualCity(s,'呼和好特'),null);
});
test('未查证的数字车程价格及确保返校表述不能作为候选推荐承诺',()=>{
 const s=state();c.collectBatch(s,'study_value',[{city:'包头',studyAngle:'工业文明探究',reason:'车程两小时，人均500元，确保18点返校'}]);c.collectBatch(s,'organization_ease',[]);const item=c.mergeCandidates(s).candidates[0];assert.doesNotMatch(item.reason,/500|确保|两小时/);assert.equal(item.travel,'待核实');assert.equal(item.budget,'待核实');
});
test('模型把近郊周边填进city时不当作真实城市候选，县级城市仍保留',()=>{
 const s=state();c.collectBatch(s,'study_value',[{city:'呼和浩特近郊'},{city:'霍林郭勒'}]);c.collectBatch(s,'organization_ease',[{city:'包头周边'},{city:'阿尔山'}]);assert.deepEqual(c.mergeCandidates(s).candidates.map(x=>x.city),['霍林郭勒','阿尔山']);
});
