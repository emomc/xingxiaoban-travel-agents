'use strict';
const {createHash}=require('node:crypto');
const CONTINUE='保留待核实项，进入下一步',ACCEPT='同意使用这份草案',VERIFY='继续核实完善';
const clone=x=>JSON.parse(JSON.stringify(x));
function signature(state){
 return createHash('sha256').update(JSON.stringify([state.conditionRevision,require('./itinerary.cjs').planningSignature(state),...['05','06','07'].map(id=>{const a=state.artifacts?.[id];return a&&!a.stale?a.result?.data||null:null;})])).digest('hex');
}
function accepted(state){return state.draftHandoff?.source==='explicit_user_input'&&state.draftHandoff.signature===signature(state);}
function meaningful(state){return Boolean(state.requirements?.destination||state.requirements?.departCity||state.journeyStops?.length||state.artifacts?.['05']);}
function canContinue(state){
 return state.awaiting?.kind!=='daily_choices'&&meaningful(state)&&(Boolean(state.artifacts?.['05'])||state.selectedSpots?.length>0||['draft_review','trip_todos','transport','route_repair','route_repair_cancel','route_repair_proposal'].includes(state.awaiting?.kind));
}
function accept(state){
 const quality=require('./itinerary-quality.cjs').report(state),checks=require('./guardrails.cjs').review(state);
 state.draftHandoff={signature:signature(state),source:'explicit_user_input',acceptedAt:Date.now(),returnAwaiting:clone(state.awaiting||null),pendingChecks:[...new Set([...quality.issues,...checks.pendingChecks])],conflicts:[...new Set(checks.conflicts)],verification:'discussion_draft',bookingConfirmed:false};
 state.awaiting={kind:'document_ready'};
}
function footer(state){
 if(state.awaiting?.kind==='document_ready')return '\n\n已按讨论草案进入文档步骤。待核实项和冲突仍保留，不代表已预约、已出票或可直接执行。可选择生成Word文档、生成Excel表格，或继续核实完善。';
 return '\n\n这份方案仍是讨论草案。可同意使用，或直接选择“'+CONTINUE+'”，进入总结和文档生成；待核实项会随文档保留。';
}
module.exports={CONTINUE,ACCEPT,VERIFY,signature,accepted,meaningful,canContinue,accept,footer};
