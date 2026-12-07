'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs'),{exportIntent,runNativeExport}=require('./export-flow.cjs');
function fixture(t){const store=new Store(':memory:','native-export-flow-synthetic-0000000000000000');t.after(()=>store.db.close());const identity={tenantId:'353067',actorId:'export-flow-synthetic',conversationId:'no-network'},opened=store.open(identity),scope=opened.scope,row=store.load(scope);row.state.requirements={departCity:'呼和浩特',destination:'包头',tripDays:1};row.state.run={id:'keep-run',message:'合成已记录行程'};row.state.awaiting={kind:'daily_review'};row.state.artifacts={'05':{result:{data:{days:[{day:1,events:[{name:'合成用户意向',start:null,end:null}]}]}}}};store.save(scope,row.state,row.revision);return {store,identity,scope,tripId:opened.snapshot.tripId};}
test('native export prepares an explicitly requested discussion draft without changing trip/run/awaiting/revision',t=>{
 const f=fixture(t),row=f.store.load(f.scope);row.state.requirements.planningMode='draft';f.store.save(f.scope,row.state,row.revision);const before=f.store.snapshot(f.scope);
 for(const [message,kind,format]of [['导出Word','word','word'],['下载Excel版行程单','excel','xlsx'],['把当前行程导出为CSV','excel','csv']]){
  const p=runNativeExport({...f,message,entryMode:'continue'});assert.equal(p.exportKind,kind);assert.equal(p.exportFormat,format);assert.equal(p.status,'export_prepared');assert.equal(p.fileGenerated,false);assert.equal(p.publicSharing,false);assert.equal(p.tripId,f.tripId);assert.ok((p.exportWordContent||p.exportCsvContent).includes('合成用户意向'));assert.deepEqual(f.store.snapshot(f.scope),before);
 }
});

test('guided intercity export cannot bypass an incomplete round trip or forward a file payload',t=>{
 const f=fixture(t),before=f.store.snapshot(f.scope),p=runNativeExport({...f,message:'导出Word',entryMode:'continue'});assert.equal(p.exportKind,'none');assert.match(p.replyText,/往返交通还没有规划完整/);assert.equal(p.exportWordContent,undefined);assert.deepEqual(f.store.snapshot(f.scope),before);
});
test('export request cannot steal a compound update or an email request',()=>{for(const msg of ['人数改21，再导出Word','导出Word并修改预算','导出并发给老师邮箱','Word说明书','查询Excel课程','把人数改为21人'])assert.equal(exportIntent(msg),null);});
test('generic request asks format; stale route and wrong trip never send an attachment',t=>{
 const f=fixture(t);assert.equal(runNativeExport({...f,message:'导出行程',entryMode:'continue'}).exportKind,'none');
 const row=f.store.load(f.scope);row.state.artifacts['05'].stale=true;f.store.save(f.scope,row.state,row.revision);const p=runNativeExport({...f,message:'导出Word',entryMode:'continue'});assert.equal(p.exportKind,'none');assert.match(p.replyText,/有效的逐日草案/);
 assert.throws(()=>runNativeExport({...f,tripId:'old-trip',message:'导出Excel',entryMode:'continue'}),e=>e.code==='STALE_TRIP');
});
test('export only reads its authenticated scope; other user cannot receive current trip',t=>{
 const f=fixture(t),p=runNativeExport({...f,identity:{...f.identity,actorId:'another'},message:'导出Word'});assert.equal(p.exportKind,'none');assert.ok(!p.exportWordContent);assert.match(p.replyText,/没有当前研学行程/);
});
