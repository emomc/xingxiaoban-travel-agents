'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');const {Store}=require('./core.cjs'),g=require('./guardrails.cjs');
test('模型无证据推断闭馆或余票售罄只列待核实，不把猜测当确定冲突',t=>{
 const s=new Store(':memory:','review-evidence-synthetic-secret-00000000000'),id={tenantId:'353067',actorId:'review-test',conversationId:'synthetic'};t.after(()=>s.db.close());let p=s.begin(id,'20名师生2026年11月20日从呼和浩特出发去包头，研学2天包含往返，人均不超过500元，注重实践，已选合成馆。请直接生成讨论草案。','test'),scope=s.scope(id);
 const complete=(role,data={},status='draft')=>{assert.equal(p.roleId,role);p=s.record(scope,p.taskId,{role,status,data});};complete('01',{selection:{spots:['合成馆']}});complete('02');complete('03');complete('04');complete('05',{days:[{day:1,events:[{name:'合成馆',kind:'activity',start:null,end:null}]},{day:2,events:[],note:'待安排'}]});complete('06');complete('07',{conflicts:['合成馆周一闭馆','返程余票已售罄']},'blocked');assert.equal(p.roleId,'08');assert.equal(p.done,false);const review=s.snapshot(scope).state.artifacts['07'].result.data;assert.equal(review.conflicts.length,0);assert.ok(review.pendingChecks.some(x=>x.includes('模型提示')&&x.includes('闭馆')));
});
test('即使费用未齐，已经纳入的小计超过用户明确上限仍是确定预算冲突',()=>{
 const state={requirements:{budgetLimit:100,budgetBasis:'per_person'},artifacts:{'06':{result:{data:{summary:{complete:false,withinBudget:null,knownReferenceTotal:120,comparison:{relation:'known_subtotal_above_limit'}},missing:['住宿报价待核实']}}}}};const out=g.review(state);assert.ok(out.conflicts.some(x=>x.includes('超过明确预算')));assert.ok(out.pendingChecks.some(x=>x.includes('住宿')));
});
