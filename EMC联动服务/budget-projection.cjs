'use strict';
// Upgrade a saved pre-adapter transport row at read time. Original state and
// receipts stay unchanged; this does not confirm quantities or a supplier.
function budgetProjection(state,budget){
 if(!budget||state.journeyStops?.length)return budget;
 const t=state.recommendedTransport,row=budget.items?.find(x=>/^(城际交通|往返交通|交通)$/.test(x.category||''));
 if(!t||state.confirmedTransport?.ref!==t.ref||!row?.referenceOnly||row.amount!==t.total)return budget;
 const proof=require('./ticket-plan.cjs').evidence(state,t),{singleFareBasis}=require('./transport-fare-basis.cjs');
 if(!proof||!['outbound','return'].every(key=>singleFareBasis(proof[key],t[key].price)))return budget;
 const copy=structuredClone(state),receipts=Object.values(copy.artifacts||{}).filter(a=>!a.stale).flatMap(a=>a.resourceReceipts||[]);
 const assessment=require('./budget-coverage.cjs').assessBudgetCoverage({state:copy,items:structuredClone(budget.items),receipts});
 const transport=assessment.items.find(x=>/^(城际交通|往返交通|交通)$/.test(x.category||''));
 if(!transport?.includedInPlan||transport.referenceOnly)return budget;
 transport.verification='已选交通意向，按供应方单坐席/单人单程参考价核算；未出票，全团同价余量与师生优惠待核实';
 const summary=require('./budget-math.cjs').summarizeBudget({requirements:state.requirements,items:assessment.items,coverageComplete:assessment.complete});
 return {...budget,items:assessment.items,summary,coverage:Object.fromEntries(['complete','required','exclusions','missing','questions','scopeNote','verification'].map(k=>[k,assessment[k]])),missing:[...new Set([...(budget.missing||[]).filter(x=>x!=='往返交通尚无用户确认、真实日期及单人单程口径均齐的完整来源组合。'),...assessment.missing])]};
}
module.exports={budgetProjection};
