'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');const {explicitSpotChoices:p}=require('./spot-choices.cjs');const {Store}=require('./core.cjs');
test('已选择原话提取，不靠需求模型恰好回传selection',()=>{assert.deepEqual(p('注重实践，已选择包头博物馆和北方兵器城。请出28天草案'),['包头博物馆','北方兵器城']);assert.deepEqual(p('已经选定包头博物馆、包头科学技术馆；不要重复'),['包头博物馆','包头科学技术馆']);});
test('不把城市、否定、备选或待定场馆当用户确认',()=>{for(const s of ['已选择包头','不要已选择包头博物馆','未选包头博物馆','已选择包头博物馆或者北方兵器城','可能已选择包头博物馆','推荐包头博物馆','已选暂定包头博物馆'])assert.deepEqual(p(s),[],s);});
test('选馆问答支持候选外多名称，控制命令和混有时段的长句留给澄清',()=>{const state={awaiting:{kind:'spots',options:[{name:'测试文化工坊'}]}};assert.deepEqual(p('测试文化工坊、包头博物馆',state),['测试文化工坊','包头博物馆']);assert.deepEqual(p('自己填写',state),[]);assert.deepEqual(p('第1天上午去包头博物馆',state),[]);});
test('完整控制链中需求模型遗漏selection也不会重新问已选的两馆',t=>{
 const store=new Store(':memory:','spot-literal-controller-test-secret-000000000000'),id={tenantId:'353067',actorId:'spot-literal',conversationId:'synthetic'};t.after(()=>store.db.close());let packet=store.begin(id,'20名师生2026年11月20日从呼和浩特出发去包头，研学2天含往返，人均不超过500元，注重实践，已选择包头博物馆和北方兵器城。请直接生成讨论草案。','test');const scope=store.scope(id);
 for(const role of ['01','02','03']){assert.equal(packet.roleId,role);packet=store.record(scope,packet.taskId,{role,status:'draft',data:{}});}
 assert.deepEqual(store.snapshot(scope).state.selectedSpots,['包头博物馆','北方兵器城']);assert.equal(packet.roleId,'04');assert.equal(packet.awaitingUser,false);
});
