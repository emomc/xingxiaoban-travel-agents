'use strict';
// Activity boundaries supplied by a user are planning constraints, not tickets.
// Recheck both service entries against current controller-owned receipts before
// allowing a guided intercity plan to leave the transport stage.
const guards=require('./guardrails.cjs');
const {journeyWindow,calendar}=require('./itinerary.cjs');
const {parseBoundary}=require('./event-windows.cjs');
const {exactDate}=require('./travel-dates.cjs');
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.trim().replace(/市$/,'')===b.trim().replace(/市$/,'');
const clock=x=>typeof x==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x);
const stamp=(d,t)=>exactDate(d)&&clock(t)?Date.parse(d+'T'+t+':00Z'):null;
function required(state){const r=state?.requirements||{};return r.planningMode!=='draft'&&Boolean(r.departCity&&r.destination)&&!same(r.departCity,r.destination)&&!state.journeyStops?.length;}
function evidence(state,option){
 const r=state.requirements||{},a=state.artifacts?.['04'];if(!a||a.stale||!option)return null;
 const w=journeyWindow(r),receipts=a.resourceReceipts||[],early=a.transportStage==='before_scenic_counts';
 const out=guards.transportEvidence(option.outbound,receipts,{fromCity:r.departCity,toCity:r.destination,departureDateExact:w.outboundDate});
 const back=guards.transportEvidence(option.return,receipts,{fromCity:r.destination,toCity:r.departCity,departureDateExact:early?(r.returnDateExact||null):w.returnDepartureDate});
 if(!out||!back)return null;
 const times=[stamp(out.providerDepartureDateExact,option.outbound?.depart),stamp(out.arrivalDateExact,option.outbound?.arrive),stamp(back.providerDepartureDateExact,option.return?.depart),stamp(back.arrivalDateExact,option.return?.arrive)];
 if(times.some(x=>x===null)||times.some((x,i)=>i&&x<=times[i-1]))return null;
 if(guards.transportIssues(option,r,state).length)return null;
 return {outbound:out,return:back};
}
function options(state){return (state.transportOptions||[]).filter(o=>evidence(state,o));}
function review(state){
 if(!required(state))return {required:false,ready:true,options:[]};
 const usable=options(state),selected=usable.find(o=>o.ref===state.confirmedTransport?.ref);
 return {required:true,ready:Boolean(selected),selected:selected||null,options:usable};
}
function gapPrompt(state){
 const r=state.requirements||{},w=journeyWindow(r),a=state.artifacts?.['04'];
 const boundary=parseBoundary(r.departureAt,{kind:'departure'}),returnDeparture=r.returnDateExact||(boundary.status==='resolved'?boundary.date:null),latest=r.travelTimeIncluded===true?calendar(r).at(-1)?.date:null;
 const notes=[...(state.transportRejections||[]),...(a&&!a.stale?Array.isArray(a.result?.data?.missing)?a.result.data.missing:[]:[])].filter(x=>typeof x==='string'&&x.trim());
 return ['往返交通还没有规划完整，先补齐票务方案。',
  require('./rail-presale.cjs').explanation(state),
  `去程：${r.departCity||'出发地待明确'} → ${r.destination||'目的地待明确'}；出发日：${w.outboundDate||'待明确'}。`,
  `返程：${r.destination||'目的地待明确'} → ${r.departCity||'出发地待明确'}；实际出发日：${returnDeparture||'须按完整班次核对，不能把全程末日当发车日'}。`,
  ...(latest?[`包含往返的全程最迟应于${latest}结束；返校原要求：${r.returnBy||'具体到校截止时刻待明确'}。跨夜返程须按实际抵达日期核对。`]:[]),
  '两程都需要对应出行日期的班次、出发/到达完整日期时刻、票价及其口径、原始查询链接，并由你选择整套方案。',
  ...(r.arrivalAt||r.departureAt?['你填写的抵离时间已保留为规划条件，它不能代替往返班次或票务来源。']:[]),
  ...[...new Set(notes)].slice(0,3).map(x=>'待核实项（尚非供应方确认）：'+x),
  '若尚未开售、无票或接口未返回，需要分别说明；未查到数据不等于无票。团体余量和出票状态不能凭参考方案认定。',
  '请选择“重新查询往返交通”，或修改出行日期、交通方式后重查。已有景点意向保留；补齐前不输出交通缺失的完整行程。'].join('\n');
}
module.exports={required,evidence,options,review,gapPrompt};
