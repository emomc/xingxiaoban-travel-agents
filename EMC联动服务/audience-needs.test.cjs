'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {analyzeAudience}=require('./audience-needs.cjs');

test('明确20名高中师生保留学段原词，不把教师和学生分项或年龄推出来',()=>{
 for(const [message,value]of [['20名高中师生','高中'],['本次有15位初中师生','初中'],['我们是小学师生','小学']]){const out=analyzeAudience(message);assert.equal(out.facts.studentStage,value,message);assert.ok(out.evidence.studentStage.includes(value));assert.equal(out.facts.studentCount,undefined);assert.equal(out.facts.teacherCount,undefined);assert.equal(out.facts.groupSize,undefined);}
 for(const message of ['适合高中师生的场馆','参观高中师生展览','不是高中师生'])assert.equal(analyzeAudience(message).facts.studentStage,undefined,message);
});
test('未提供不填，不从学生存在、民族或参观学校推年龄学段和餐食',()=>{
 const out=analyzeAudience('有学生和老师，想组织研学，参观小学和航空博物馆，有回族学生。');assert.deepEqual(out.facts,{});assert.deepEqual(out.clearFields,[]);assert.deepEqual(out.questions,[]);
});
test('仅保留明确学段，可混合学段；否定、更正、未定不保留相反旧值',()=>{
 let out=analyzeAudience('学生是小学五年级和初二学生。');assert.equal(out.facts.studentStage,'小学五年级；初二');
 out=analyzeAudience('不是小学生，是高中生。',{studentStage:'小学生'});assert.equal(out.facts.studentStage,'高中生');
 out=analyzeAudience('学段还没定。',{studentStage:'高中生'});assert.ok(out.clearFields.includes('studentStage'));assert.equal(out.facts.studentStage,undefined);
 out=analyzeAudience('小学或者初中还没确定');assert.equal(out.facts.studentStage,undefined);assert.equal(out.questions[0].field,'studentStage');
});
test('行动要求只采明确需求，否定轮椅不添加轮椅，喜好和查询不是硬要求',()=>{
 let out=analyzeAudience('需要轮椅通道，必须无台阶，要有电梯。');assert.deepEqual(out.facts.accessibilityNeeds,['轮椅通道','无台阶','电梯']);
 out=analyzeAudience('不需要轮椅，喜欢无障碍设计，那里有无障碍通道吗？');assert.equal(out.facts.accessibilityNeeds,undefined);
 out=analyzeAudience('有一名学生使用轮椅，不能久站。');assert.deepEqual(out.facts.accessibilityNeeds,['轮椅','不能久站']);
});
test('数组增删只作用明确项，撤回轮椅后无台阶和卫生间要求保留',()=>{
 const previous={accessibilityNeeds:['轮椅通道','无台阶','无障碍卫生间']};const out=analyzeAudience('不需要轮椅，必须有电梯。',previous);assert.deepEqual(out.facts.accessibilityNeeds,['无台阶','无障碍卫生间','电梯']);assert.deepEqual(previous.accessibilityNeeds,['轮椅通道','无台阶','无障碍卫生间']);
});
test('餐食喜好与硬忌口分开；不因民族或喜欢食物产生忌口',()=>{
 let out=analyzeAudience('学生爱吃花生，喜欢清淡，有回族学生，最好少辣。');assert.equal(out.facts.dietaryNeeds,undefined);
 out=analyzeAudience('需要清真餐，必须素食，不能吃花生和牛奶。');assert.deepEqual(out.facts.dietaryNeeds,['清真餐','素食','忌口食材：花生','忌口食材：牛奶']);
});
test('明确过敏食材分项保存，不记录姓名或推医疗措施；取消单项保留其他饮食要求',()=>{
 let out=analyzeAudience('张三对花生、牛奶严重过敏，需要清真餐。');assert.deepEqual(out.facts.dietaryNeeds,['过敏食材：花生','过敏食材：牛奶','清真餐']);assert.ok(!JSON.stringify(out).includes('张三'));assert.ok(out.evidence.dietaryNeeds.includes('对花生、牛奶严重过敏'));
 out=analyzeAudience('取消花生过敏要求，保留牛奶过敏。',{dietaryNeeds:['清真餐','过敏食材：花生','过敏食材：牛奶']});assert.deepEqual(out.facts.dietaryNeeds,['清真餐','过敏食材：牛奶']);
});
test('不是过敏不反而新增过敏，单项取消不删除独立忌口',()=>{
 const out=analyzeAudience('对花生不过敏，取消花生过敏要求。',{dietaryNeeds:['过敏食材：花生','忌口食材：花生','素食']});assert.deepEqual(out.facts.dietaryNeeds,['忌口食材：花生','素食']);
});
test('节奏和每日步行上限均取明确原话，改上限保留节奏，取消上限不清空节奏',()=>{
 let out=analyzeAudience('行程轻松一点，每天步行不超过3公里。');assert.equal(out.facts.pacePreference,'轻松；每天步行不超过3公里');
 out=analyzeAudience('步行上限改为2公里',{pacePreference:'轻松；每天步行不超过3公里'});assert.equal(out.facts.pacePreference,'轻松；步行上限改为2公里');
 out=analyzeAudience('取消步行距离上限',{pacePreference:'轻松；每天步行不超过3公里'});assert.equal(out.facts.pacePreference,'轻松');
});
test('范围或备选步行上限不自动取大值，普通徒步爱好不生成限额',()=>{
 let out=analyzeAudience('每天最多走3公里或者5公里');assert.equal(out.facts.pacePreference,undefined);assert.equal(out.questions[0].field,'pacePreference');
 out=analyzeAudience('喜欢徒步和看山');assert.equal(out.facts.pacePreference,undefined);
});
test('学生教师分项只写分项，不推年龄、不填缺失教师数、不重复其中人数',()=>{
 let out=analyzeAudience('20名师生，其中2名老师。');assert.equal(out.facts.teacherCount,2);assert.equal(out.facts.studentCount,undefined);assert.equal(out.facts.groupSize,undefined);assert.equal(out.evidence.explicitGroupTotal,true);
 out=analyzeAudience('18名学生和2名老师，师生共20人。');assert.equal(out.facts.studentCount,18);assert.equal(out.facts.teacherCount,2);assert.deepEqual(out.questions,[]);
});
test('跨轮只改教师分项保留总数语义，老师人数不能冒充总人数',()=>{
 const out=analyzeAudience('老师人数改成2名。',{groupSize:20,studentCount:18,teacherCount:3});assert.equal(out.facts.teacherCount,2);assert.equal(out.facts.groupSize,undefined);assert.equal(out.evidence.explicitGroupTotal,false);assert.deepEqual(out.questions,[]);
});
test('分项合计与总数冲突时只问人数，不悄悄覆盖总数或写入冲突分项',()=>{
 let out=analyzeAudience('18名学生，3名老师。',{groupSize:20,studentCount:18,teacherCount:2});assert.equal(out.facts.teacherCount,undefined);assert.equal(out.facts.studentCount,undefined);assert.equal(out.facts.groupSize,undefined);assert.match(out.questions[0].question,/合计21人.*总人数20人/);
 out=analyzeAudience('老师改为3名，总人数改为21人。',{groupSize:20,studentCount:18,teacherCount:2});assert.equal(out.facts.teacherCount,3);assert.deepEqual(out.questions,[]);assert.equal(out.evidence.explicitGroupTotal,true);
});
test('人数范围、约数及相反分项不擅自确定；明确更正可采纳',()=>{
 let out=analyzeAudience('大约18名学生，老师2至3名。');assert.equal(out.facts.studentCount,undefined);assert.equal(out.facts.teacherCount,undefined);assert.ok(out.questions.some(q=>q.field==='studentCount'));assert.ok(out.questions.some(q=>q.field==='teacherCount'));
 out=analyzeAudience('不是18名学生，是20名学生，教师2名。');assert.equal(out.facts.studentCount,20);assert.equal(out.facts.teacherCount,2);
});
test('取消单项忌口不清空其他饮食，取消节奏不清空步行上限',()=>{
 let out=analyzeAudience('不需要忌口花生',{dietaryNeeds:['忌口食材：花生','过敏食材：牛奶','清真餐']});assert.deepEqual(out.facts.dietaryNeeds,['过敏食材：牛奶','清真餐']);
 out=analyzeAudience('不吃素食了',{dietaryNeeds:['素食','过敏食材：牛奶']});assert.deepEqual(out.facts.dietaryNeeds,['过敏食材：牛奶']);
 out=analyzeAudience('取消节奏要求',{pacePreference:'轻松；每天步行不超过3公里'});assert.equal(out.facts.pacePreference,'每天步行不超过3公里');
});
test('多条件混合且敏感要求只留本行程必要短片段',()=>{
 const out=analyzeAudience('学生是高中生，共20名师生，其中18名学生和2名老师。必须无台阶，需要清真餐，对花生过敏，节奏适中，每天最多走5000步。');assert.equal(out.facts.studentStage,'高中生');assert.equal(out.facts.studentCount,18);assert.equal(out.facts.teacherCount,2);assert.deepEqual(out.facts.accessibilityNeeds,['无台阶']);assert.deepEqual(out.facts.dietaryNeeds,['清真餐','过敏食材：花生']);assert.equal(out.facts.pacePreference,'适中；每天最多走5000步');assert.deepEqual(out.questions,[]);assert.ok(Object.entries(out.evidence).every(([k,v])=>k==='explicitGroupTotal'||v.every(raw=>raw.length<=100)));
});
test('分项与旧总数冲突时保留本轮分项候选，未确认前不生效也不补算其他人数',()=>{
 const previous={groupSize:20,studentCount:20};const out=analyzeAudience('老师改成2名。',previous);
 assert.deepEqual(out.pendingFacts,{teacherCount:2});assert.equal(out.facts.teacherCount,undefined);assert.equal(out.facts.studentCount,undefined);assert.equal(out.facts.groupSize,undefined);assert.equal(out.questions[0].field,'groupSize');assert.deepEqual(previous,{groupSize:20,studentCount:20});
 assert.ok(out.evidence.teacherCount.includes('老师改成2名'));assert.equal(out.evidence.explicitGroupTotal,false);
 const valid=analyzeAudience('老师改成2名。',{groupSize:22,studentCount:20});assert.equal(valid.facts.teacherCount,2);assert.deepEqual(valid.pendingFacts,{});
 assert.deepEqual(analyzeAudience(undefined).pendingFacts,{});
});
