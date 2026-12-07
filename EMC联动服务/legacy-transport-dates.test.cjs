'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const g=require('./guardrails.cjs'),{Store}=require('./core.cjs');
const LINKS=['https://example.invalid/legacy-dates-out','https://example.invalid/legacy-dates-back'];
function fixture({tripDays=1,outArrival='2026-11-21',backDate='2026-11-20',backArrival=backDate,fixed=true}={}){
 const option={name:'合成跨日参考',outbound:{train:'K1',from:'呼和浩特',to:'包头',depart:'09:00',arrive:'11:00',price:49,link:LINKS[0]},return:{train:'K2',from:'包头',to:'呼和浩特',depart:'16:00',arrive:'17:00',price:49,link:LINKS[1]}},receipt={receiptId:'synthetic-source-only',payload:{ok:true,links:LINKS,markdown:`[K1 呼和浩特→包头 2026-11-20 09:00出发 ${outArrival} 11:00到达 单人49元](${LINKS[0]})\n[K2 包头→呼和浩特 ${backDate} 16:00出发 ${backArrival} 17:00到达 单人49元](${LINKS[1]})`}};
 const last=tripDays===1?'2026-11-20':'2026-11-21',state={requirements:{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',returnDateExact:last,tripDays,travelTimeIncluded:true,returnBy:last+' 18点前返校'},artifacts:{'04':{stale:false,resourceReceipts:[receipt]}},selectedSpots:['合成馆'],recommendedTransport:option};
 if(fixed)state.fixedSessions=[{id:'synthetic-fixed',venue:'合成馆',date:last,start:'14:00',end:'15:00',required:true,source:'user_constraint'}];return {state,option,receipts:[receipt]};
}
test('transportEvidence保留同条来源出发到达日与receipt，Boolean兼容且不读取模型sourceDates',()=>{
 const f=fixture(),leg=f.option.outbound,before=JSON.stringify(f),expected={fromCity:'呼和浩特',toCity:'包头',departureDateExact:'2026-11-20'},e=g.transportEvidence(leg,f.receipts,expected);assert.equal(e.receiptId,'synthetic-source-only');assert.equal(e.providerDepartureDateExact,'2026-11-20');assert.equal(e.arrivalDateExact,'2026-11-21');assert.equal(e.requestedDepartureDateExact,'2026-11-20');assert.equal(g.transportBacked(leg,f.receipts,expected),true);assert.equal(JSON.stringify(f),before);
 leg.sourceDates={arrivalDateExact:'2026-11-20',providerDepartureDateExact:'2026-11-20',verification:'provider_reference_not_booking'};assert.equal(g.transportEvidence(leg,f.receipts,expected).arrivalDateExact,'2026-11-21');
});
test('legacy真实来源次日到达不能采用当日固定场次及更早返程，持久状态无需marker也能复算',()=>{
 const f=fixture(),issues=g.transportIssues(f.option,f.state.requirements,f.state);assert.ok(issues.some(x=>x.includes('去程真实来源到达日期时刻')));assert.ok(issues.some(x=>x.includes('固定场次')&&x.includes('2026-11-21')));
 f.option.outbound.sourceDates={arrivalDateExact:'2026-11-20'};assert.deepEqual(g.transportIssues(f.option,f.state.requirements,f.state),issues);
});
test('当前04选择阶段的真实receipts可用于复验，实际Store拒收原先会误采纳的跨日组合',()=>{
 const f=fixture();delete f.state.artifacts['04'];assert.ok(g.transportIssues(f.option,f.state.requirements,{...f.state,transportReceipts:f.receipts}).length);
 const store=new Store(':memory:','synthetic-legacy-dates-store-key-00000000000');try{store.chooseTransport(f.state,{data:{options:[f.option]}},f.receipts);assert.equal(f.state.transportOptions.length,0);assert.equal(f.state.recommendedTransport,null);assert.ok(f.state.transportRejections.some(x=>x.includes('到达')||x.includes('固定场次')));}finally{store.db.close();}
});
test('去程跨夜与第二日场次、当日返程明确相容时保留候选，不人为按出发日套到达',()=>{
 const f=fixture({tripDays:2,backDate:'2026-11-21'});assert.deepEqual(g.transportIssues(f.option,f.state.requirements,f.state),[]);
});
test('返程真实次日到达即使钟点早于18点也晚于前日返校截止',()=>{
 const f=fixture({tripDays:2,outArrival:'2026-11-20',backDate:'2026-11-21',backArrival:'2026-11-22',fixed:false}),issues=g.transportIssues(f.option,f.state.requirements,f.state);assert.ok(issues.some(x=>x.includes('2026-11-22')&&x.includes('返校截止')));
});
test('明确抵达或离开要求按来源完整日期比较，前后约束不误当必须同钟点',()=>{
 const f=fixture({tripDays:2,backDate:'2026-11-21',fixed:false});f.state.requirements.arrivalAt='2026年11月20日12点前抵达包头';assert.ok(g.transportIssues(f.option,f.state.requirements,f.state).some(x=>x.includes('抵达要求')&&x.includes('2026-11-21')));
 f.state.requirements.arrivalAt='2026年11月21日12点前抵达包头';f.state.requirements.departureAt='2026年11月21日17点前离开包头';assert.deepEqual(g.transportIssues(f.option,f.state.requirements,f.state),[]);
 f.state.requirements.departureAt='2026年11月21日17点后离开包头';assert.ok(g.transportIssues(f.option,f.state.requirements,f.state).some(x=>x.includes('离开要求')));
});
test('sanitizeDays按实际抵达日撤回首日活动钟点保留意向，来源跨日交通不压成同日',()=>{
 const f=fixture({tripDays:2,backDate:'2026-11-21',fixed:false}),days=[{day:1,date:'2026-11-20',events:[{name:'合成馆参观',kind:'activity',start:'14:00',end:'15:00'},{name:'乘K1赴包头',kind:'transport',start:'09:00',end:'11:00'}]},{day:2,date:'2026-11-21',events:[{name:'合成馆实践',kind:'activity',start:'14:00',end:'15:00'}]}];f.state.requirements.allowRepeatSites=true;
 const checked=g.sanitizeDays(f.state,days),first=checked.days[0].events;assert.ok(first.every(e=>e.start===null&&e.end===null));assert.ok(first.some(e=>e.name==='合成馆参观'));assert.equal(checked.days[1].events[0].start,'14:00');assert.ok(checked.issues.some(x=>x.includes('跨日交通')));
 const exact=g.sanitizeDays(f.state,[{day:1,date:'2026-11-20',events:[{name:'乘K1赴包头',kind:'transport',start:'09:00',end:'11:00',endDate:'2026-11-21'}]}]);assert.equal(exact.days[0].events[0].start,'09:00');
});
test('没有真实receipt时伪造已确认sourceDates不补成实际日期，旧stale来源不重新采用',()=>{
 const f=fixture({tripDays:2,backDate:'2026-11-21',fixed:false});f.option.outbound.sourceDates={providerDepartureDateExact:'2026-11-20',arrivalDateExact:'2026-11-20',verification:'provider_reference_not_booking'};f.option.return.sourceDates={providerDepartureDateExact:'2026-11-21',arrivalDateExact:'2026-11-21',verification:'provider_reference_not_booking'};f.state.artifacts['04'].stale=true;
 const review=g.review(f.state);assert.ok(review.pendingChecks.some(x=>x.includes('模型sourceDates')));assert.equal(g.transportEvidence(f.option.outbound,[],{fromCity:'呼和浩特',toCity:'包头',departureDateExact:'2026-11-20'}),null);
});
