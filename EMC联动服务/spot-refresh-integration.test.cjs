'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');const {Store}=require('./core.cjs');
function fixture(t){
 const store=new Store(':memory:','spot-refresh-integration-synthetic-key-0000000000'),id={tenantId:'353067',actorId:'spot-refresh-test',conversationId:'synthetic'};let serial=0,packet=store.begin(id,'20名师生2026年11月20日从呼和浩特出发去包头，研学2天包含往返，人均不超过500元，注重实践，已选合成场馆A。请直接生成讨论草案。','first');const scope=store.scope(id);t.after(()=>store.db.close());
 const finish=(role,data={})=>{assert.equal(packet.roleId,role);packet=store.record(scope,packet.taskId,{role,status:'draft',data});return packet;};
 const send=text=>packet=store.begin(id,text,'reply-'+(++serial),{entryMode:'continue',tripId:packet.tripId});
 finish('01',{selection:{spots:['合成场馆A']}});finish('02');finish('03',{candidates:[{name:'合成场馆A'},{name:'合成场馆B'}]});finish('04');finish('05',{days:[{day:1,events:[{name:'合成场馆A',kind:'activity',start:null,end:null}]},{day:2,events:[],note:'待安排'}]});finish('06');finish('07');finish('08');
 return {store,scope,finish,send,state:()=>store.snapshot(scope).state,get packet(){return packet;},count:()=>store.db.prepare('SELECT count(*) n FROM tasks').get().n};
}
test('草案生成后景点换批只查03，新候选不覆盖旧场馆和原逐日草案，保留无需重跑04',t=>{
 const c=fixture(t),before=c.state(),oldRoute=JSON.stringify(before.artifacts['05']),oldSpots=JSON.stringify(before.selectedSpots);c.send('景点换一批');assert.equal(c.packet.roleId,'03');assert.deepEqual(c.state().candidateRefresh.excludeNames,['合成场馆A','合成场馆B']);
 c.finish('03',{candidates:[{name:'合成场馆B'},{name:'合成场馆C'}]});assert.equal(c.packet.done,true);assert.deepEqual(c.state().awaiting.options.map(x=>x.name),['合成场馆C']);assert.equal(JSON.stringify(c.state().selectedSpots),oldSpots);assert.equal(JSON.stringify(c.state().artifacts['05']),oldRoute);assert.equal(c.state().artifacts['03'].result.data.candidates.length,3);
 const count=c.count();c.send('保留原选择');assert.equal(c.count(),count);assert.equal(JSON.stringify(c.state().artifacts['05']),oldRoute);assert.equal(JSON.stringify(c.state().selectedSpots),oldSpots);assert.equal(c.state().awaiting.kind,'draft_review');assert.match(c.packet.replyText,/未重新查询交通/);
});
test('从景点换批追加一个候选时保留旧选，自己填写仅提示不调用模型',t=>{
 const c=fixture(t);c.send('再推荐几处');c.finish('03',{candidates:[{name:'合成场馆C'}]});const count=c.count();c.send('自己填写');assert.equal(c.count(),count);assert.equal(c.state().requirements.destination,'包头');assert.match(c.packet.replyText,/填写名称/);
 c.send('1');c.finish('01');assert.deepEqual(c.state().selectedSpots,['合成场馆A','合成场馆C']);assert.equal(c.state().spotRefreshReturn,undefined);assert.equal(c.state().requirements.tripDays,2);
});
test('换批无新增只显示空批，原选择和草案保留，不形成自动查询循环',t=>{
 const c=fixture(t);c.send('景点换一批');c.finish('03',{candidates:[{name:'合成场馆B'}]});assert.equal(c.packet.done,true);assert.deepEqual(c.state().awaiting.options,[]);assert.deepEqual(c.state().selectedSpots,['合成场馆A']);assert.equal(c.state().candidateRefresh.status,'empty');assert.match(c.packet.replyText,/没有找到.*新候选/);assert.equal(c.state().artifacts['05'].stale,false);
});
test('景点换批不得悄悄修改原草案的餐休建议，新候选的另一套作息不覆盖旧设置',t=>{
 const c=fixture(t),before=require('./guardrails.cjs').routineProfile(c.state(),1).value;c.send('景点换一批');c.finish('03',{candidates:[{name:'合成场馆C'}],routine:{breakfast:'08:00-09:00',lunch:'13:00-14:00',dinner:'19:00-20:00',sleep:'23:00-08:00'}});assert.deepEqual(c.state().artifacts['03'].result.data.routine,before);assert.deepEqual(require('./guardrails.cjs').routineProfile(c.state(),1).value,before);
});
