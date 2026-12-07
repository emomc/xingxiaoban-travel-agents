'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Store}=require('./core.cjs'),handoff=require('./draft-handoff.cjs'),{workflowInteractionOptions}=require('./workflow-interaction.cjs'),{runNativeExport}=require('./export-flow.cjs');
const {resourceMarkdown}=require('./resource-link.cjs');
function fixture(t,{route=true}={}){
 const store=new Store(':memory:','draft-handoff-synthetic-secret-0000'),identity={tenantId:'test',actorId:'handoff',conversationId:'private-test'},opened=store.open(identity);t.after(()=>store.db.close());const row=store.load(opened.scope),s=row.state;
 s.requirements={departCity:'呼和浩特',destination:'西安',travelDateExact:'2026-12-20',travelDate:'2026年12月20日',tripDays:5,travelTimeIncluded:true,groupSize:20};s.awaiting={kind:'transport'};s.selectedSpots=['合成研学馆'];s.run={id:'synthetic-draft-run',message:'合成已记录草案',requestId:'before-handoff'};
 s.artifacts={'03':{result:{data:{candidates:[]}}},'07':{result:{data:{conflicts:['合成研学馆指定日期闭馆冲突待调整'],pendingChecks:['团体预约名额尚未确认']}}}};
 if(route)s.artifacts['05']={complete:true,result:{data:{days:[{day:2,date:'2026-12-21',events:[{name:'合成研学馆',kind:'activity',start:null,end:null}]}]}}};
 store.save(opened.scope,s,row.revision);return {store,identity,scope:opened.scope,tripId:opened.snapshot.tripId};
}
test('普通Markdown目的地址经过平台HTML清理仍有完整网址，不产生空括号',()=>{
 const url='https://example.invalid/venue(name)?url=imeituan%3A%2F%2Fresource&v=2',text=resourceMarkdown('场馆资料',url),stripped=text.replace(/<[^>]*>/g,'');
 assert.equal(stripped,text);assert.match(stripped,/https:\/\/example.invalid\/venue%28name%29\?url=imeituan%3A%2F%2Fresource&v=2/);assert.doesNotMatch(text,/<https|\]\(\)/);
 for(const invalid of ['',null,'javascript:alert(1)','https://user:password@example.invalid/','https://example.invalid/?api_key=private','https://example.invalid/\nsecret'])assert.equal(resourceMarkdown('来源',invalid),'');
});
test('全部来源保留：单回执第3项以后和候选第2条不再截断，共享网址合并标签',t=>{
 const f=fixture(t),row=f.store.load(f.scope),s=row.state,urls=Array.from({length:12},(_,i)=>'https://example.invalid/provider/'+i);
 s.artifacts['03']={result:{data:{candidates:[{name:'甲馆',sourceLinks:[urls[0],urls[1]]},{name:'乙馆',sourceLinks:[urls[0]]}]}},resourceReceipts:[{payload:{ok:true,links:urls}}]};f.store.save(f.scope,s,row.revision);
 const links=f.store.sourceLinks(s),text=f.store.renderSourceText(s);assert.equal(links.length,12);assert.match(links.find(x=>x.url===urls[0]).label,/甲馆.*乙馆/);for(const url of urls)assert.ok(text.includes(url));assert.doesNotMatch(text,/<https|\]\(\)/);
});
test('草案确认页有同意、直接下一步及可选核实入口，文档步骤有Word和Excel',()=>{
 const p={done:true,status:'draft',tripStateJson:JSON.stringify({awaiting:{kind:'draft_review'}})};
 assert.deepEqual(workflowInteractionOptions(p).map(x=>x.text),[handoff.ACCEPT,handoff.CONTINUE,handoff.VERIFY,'先提问或聊聊']);p.status='needs_input';p.tripStateJson=JSON.stringify({awaiting:{kind:'document_ready'}});const labels=workflowInteractionOptions(p).map(x=>x.text);for(const label of ['生成Word文档','生成Excel表格',handoff.VERIFY,'结束'])assert.ok(labels.includes(label));
});
test('交通未补齐仍可明确选择下一步：保留缺项、冲突和原行程，直接准备Word与Excel',t=>{
 const f=fixture(t),before=f.store.snapshot(f.scope),next=f.store.begin(f.identity,handoff.CONTINUE,'accept-incomplete',{entryMode:'continue',tripId:f.tripId}),after=f.store.snapshot(f.scope).state;
 assert.equal(after.awaiting.kind,'document_ready');assert.equal(handoff.accepted(after),true);assert.deepEqual(after.requirements,before.state.requirements);assert.deepEqual(after.artifacts,before.state.artifacts);assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM tasks').get().n,0);assert.match(next.replyText,/讨论草案/);assert.match(next.replyText,/闭馆冲突/);assert.match(next.replyText,/文档步骤/);
 for(const [message,kind]of [['生成Word文档','word'],['生成Excel表格','excel']]){const out=runNativeExport({...f,message,entryMode:'continue'});assert.equal(out.exportKind,kind);assert.equal(out.fileGenerated,false);const content=out.exportWordContent||out.exportCsvContent;assert.match(content,/讨论草案/);assert.match(content,/闭馆冲突/);assert.match(content,/待核实|未确认/);assert.doesNotMatch(content,/已出票|预约成功/);}
});
test('尚无逐日路线也可导出已记录条件与待补清单，不伪造活动和票务',t=>{
 const f=fixture(t,{route:false});f.store.begin(f.identity,handoff.CONTINUE,'snapshot-next',{entryMode:'continue',tripId:f.tripId});const result=runNativeExport({...f,message:'导出Word',entryMode:'continue'});
 assert.equal(result.exportKind,'word');assert.match(result.exportWordContent,/呼和浩特/);assert.match(result.exportWordContent,/西安/);assert.match(result.exportWordContent,/往返交通.*待核实|待核实.*往返交通/);assert.equal(f.store.snapshot(f.scope).state.artifacts['05'],undefined);
});
test('进入文档后再次查看行程继续显示草案和生成按钮，不退回票务补齐循环',t=>{
 const f=fixture(t);f.store.begin(f.identity,handoff.CONTINUE,'accept-before-view',{entryMode:'continue',tripId:f.tripId});const view=f.store.begin(f.identity,'查看行程','view-adopted-draft',{entryMode:'continue',tripId:f.tripId});
 assert.match(view.replyText,/讨论草案/);assert.doesNotMatch(view.replyText,/往返交通还没有规划完整，先补齐票务方案/);assert.equal(f.store.snapshot(f.scope).state.awaiting.kind,'document_ready');assert.ok(workflowInteractionOptions(view).some(x=>x.text==='生成Word文档'));
});
test('后续修改行程条件使旧草案同意失效，不沿用旧确认跳过新版缺项',t=>{
 const f=fixture(t);f.store.begin(f.identity,handoff.ACCEPT,'first-adopt',{entryMode:'continue',tripId:f.tripId});const row=f.store.load(f.scope);row.state.requirements.destination='包头';row.state.conditionRevision++;f.store.save(f.scope,row.state,row.revision);
 assert.equal(handoff.accepted(f.store.snapshot(f.scope).state),false);const result=runNativeExport({...f,message:'导出Word',entryMode:'continue'});assert.equal(result.exportKind,'none');assert.match(result.replyText,/保留待核实项/);
});
test('旧版已完成对话重新打开即出现草案确认和下一步按钮，不要求重跑八角色',t=>{
 const f=fixture(t),row=f.store.load(f.scope);row.state.awaiting=null;row.state.artifacts['08']={complete:true,result:{data:{}}};f.store.save(f.scope,row.state,row.revision);const before=structuredClone(f.store.snapshot(f.scope).state);
 const packet=f.store.begin(f.identity,'打开多角色研学规划','legacy-reopen',{entryMode:'continue',tripId:f.tripId}),after=f.store.snapshot(f.scope).state;assert.equal(after.awaiting.kind,'draft_review');assert.ok(workflowInteractionOptions(packet).some(x=>x.text===handoff.CONTINUE));assert.match(packet.replyText,/讨论草案/);assert.deepEqual(after.requirements,before.requirements);assert.deepEqual(after.artifacts,before.artifacts);assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM tasks').get().n,0);
});
test('继续核实是可选支线且不会清空草案，结束后也不删除已记录行程',t=>{
 const f=fixture(t);f.store.begin(f.identity,handoff.ACCEPT,'adopt-for-checks',{entryMode:'continue',tripId:f.tripId});const before=structuredClone(f.store.snapshot(f.scope).state.requirements);const review=f.store.begin(f.identity,handoff.VERIFY,'optional-checks',{entryMode:'continue',tripId:f.tripId});assert.equal(f.store.snapshot(f.scope).state.awaiting.kind,'trip_todos');assert.match(review.replyText,/待处理清单/);assert.deepEqual(f.store.snapshot(f.scope).state.requirements,before);
 const end=f.store.begin(f.identity,'结束','close-draft',{entryMode:'continue',tripId:f.tripId});assert.equal(end.finished,true);assert.deepEqual(f.store.snapshot(f.scope).state.requirements,before);
});
