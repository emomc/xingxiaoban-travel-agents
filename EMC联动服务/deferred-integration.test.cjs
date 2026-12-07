'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');const {Store}=require('./core.cjs');const {resourcePlan}=require('./resource-queries.cjs');
function fixture(t){
 const store=new Store(':memory:','deferred-integration-synthetic-key-000000000000'),id={tenantId:'353067',actorId:'date-defer-test',conversationId:'synthetic'};let n=0,packet=store.begin(id,'20名师生从呼和浩特出发去包头，净研学2天不含往返，人均不超过500元，注重实践，已选合成场馆。出发日期、研学首日和实际返程都还没定，先按天数出草案，暂不查票。','initial'),scope=store.scope(id);t.after(()=>store.db.close());
 const finish=(role,data={})=>{assert.equal(packet.roleId,role);packet=store.record(scope,packet.taskId,{role,status:'draft',data});return packet;};const send=text=>packet=store.begin(id,text,'reply-'+(++n),{entryMode:'continue',tripId:packet.tripId});
 return {store,scope,finish,send,state:()=>store.snapshot(scope).state,get packet(){return packet;},raw:data=>packet=store.record(scope,packet.taskId,data)};
}
test('明确日期未定先出草案：04不查伪日期，模型重复追问已延期项也不会造成循环',t=>{
 const c=fixture(t);c.finish('01',{selection:{spots:['合成场馆']}});c.finish('02');c.finish('03');assert.equal(c.packet.roleId,'04');const state=c.state();assert.equal(state.deferredFields.travelDate,true);assert.equal(state.deferredFields.returnDate,true);assert.equal(state.deferredFields.activityStartDate,true);assert.equal(resourcePlan('04',state).queries.length,0);assert.doesNotMatch(resourcePlan('04',state).notes.join(''),/请确认实际出发/);
 c.raw({role:'04',status:'needs_input',questions:['哪天实际返程？'],data:{inputRequests:[{field:'returnDate',question:'哪天实际返程？'}]}});assert.equal(c.packet.roleId,'05');assert.equal(c.packet.done,false);assert.equal(c.state().requirements.returnDate,undefined);
 c.finish('05',{days:[{day:1,events:[{name:'合成场馆',kind:'activity',start:null,end:null}]},{day:2,events:[],note:'待安排'}]});assert.equal(c.packet.roleId,'06');
});
test('后续补全日期解除相应延期，并按实际20日去23日回查询，不按净研学2天猜',t=>{
 const c=fixture(t);c.finish('01',{selection:{spots:['合成场馆']}});c.finish('02');c.finish('03');c.finish('04');c.finish('05',{days:[{day:1,events:[],note:'待安排'},{day:2,events:[],note:'待安排'}]});c.finish('06');c.finish('07');c.finish('08');
 c.send('2026年11月20日出发，2026年11月21日开始研学，2026年11月23日实际返程。');c.finish('01');const state=c.state();assert.equal(state.requirements.travelDateExact,'2026-11-20');assert.equal(state.requirements.activityStartDateExact,'2026-11-21');assert.equal(state.requirements.returnDateExact,'2026-11-23');for(const field of ['travelDate','returnDate','activityStartDate'])assert.equal(state.deferredFields[field],undefined);assert.match(resourcePlan('04',state).queries[0].query,/2026-11-20.*2026-11-23/);
});
