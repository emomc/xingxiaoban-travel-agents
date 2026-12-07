'use strict';
const {parseBoundary}=require('./event-windows.cjs');
const {exactDate}=require('./travel-dates.cjs');
const {calendar,journeyWindow,minute}=require('./itinerary.cjs');
const sameCity=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.replace(/市$/,'')===b.replace(/市$/,'');
const sameCityTrip=state=>Boolean(state?.requirements?.departCity&&state?.requirements?.destination)&&sameCity(state.requirements.departCity.trim(),state.requirements.destination.trim());
const stamp=(date,time)=>exactDate(date)&&minute(time)!==null?Date.parse(date+'T00:00:00Z')+minute(time)*60000:null;
const required=state=>state.requirements?.travelTimeIncluded===true&&Boolean(state.requirements.departCity&&state.requirements.destination)&&!sameCity(state.requirements.departCity,state.requirements.destination);
const wholeDay=state=>state.planningPolicy?.transportDays!=='actual_window';
function isTravelDay(state,day){
  if(!wholeDay(state))return false;
  if(state.journeyScope){
    const scope=state.journeyScope,row=(scope.localDays||scope.expectedDays||[]).find(x=>(x.localDay||x.day)===day);
    if(!row)return false;
    return (scope.transport||[]).some(x=>{const c=x.selected&&x.candidate,from=c?.providerDepartureDateExact,to=c?.arrivalDateExact;return exactDate(row.date)&&exactDate(from)&&exactDate(to)&&row.date>=from&&row.date<=to;});
  }
  const v=availability(state);
  if(v.status==='resolved')return Boolean(v.wholeDay&&v.byDay[day]?.reserved);
  return false;
}
function availability(state){
  const r=state.requirements||{},included=required(state),crossCity=Boolean(r.departCity&&r.destination)&&!sameCityTrip(state);
  if(!included&&!(crossCity&&r.travelTimeIncluded===false&&wholeDay(state)))return {required:false,status:'not_applicable'};
  const rows=calendar(r),base={required:included,status:included?'needs_transport':'not_applicable',reason:'往返抵离的完整日期和时刻尚未明确，不能把全程天数全部算作游玩天数。默认交通占用的日期全天不安排景点。'};
  if(!rows.length)return {...base,reason:'请明确出发的完整年月日，再按实际往返交通计算可用研学时段。'};
  let arrival=null,departure=null,source=null,homeArrival=null;
  const option=state.confirmedTransport?.ref&&state.transportOptions?.find(x=>x.ref===state.confirmedTransport.ref),stored=state.artifacts?.['04'];
  if(option&&stored&&!stored.stale){
    // A model's serialized sourceDates is never enough: revalidate both exact
    // linked supplier entries from the controller's current receipt store.
    const guards=require('./guardrails.cjs'),window=journeyWindow(r),receipts=stored.resourceReceipts||[];
    const out=guards.transportEvidence(option.outbound,receipts,{fromCity:r.departCity,toCity:r.destination,departureDateExact:window.outboundDate});
    const back=guards.transportEvidence(option.return,receipts,{fromCity:r.destination,toCity:r.departCity,departureDateExact:stored.transportStage==='before_scenic_counts'?(r.returnDateExact||null):window.returnDepartureDate});
    if(out&&back){arrival=stamp(out.arrivalDateExact,option.outbound.arrive);departure=stamp(back.providerDepartureDateExact,option.return.depart);homeArrival=stamp(back.arrivalDateExact,option.return.arrive);source='selected_provider_reference';}
  }
  if(arrival===null||departure===null){
    const a=parseBoundary(r.arrivalAt,{kind:'arrival'}),d=parseBoundary(r.departureAt,{kind:'departure'}),limit=/之前|以后|之后|以前|最晚|最早|不晚于|不早于|[点时]前|[点时]后|\d{2}:\d{2}\s*[前后]/;
    if(a.status==='resolved'&&d.status==='resolved'&&!limit.test(a.raw)&&!limit.test(d.raw)){arrival=stamp(a.date,a.time);departure=stamp(d.date,d.time);source='explicit_user_datetimes';}
  }
  if(arrival===null||departure===null)return base;
  const start=stamp(rows[0].date,'00:00'),end=stamp(rows.at(-1).date,'23:59')+60000;
  if(arrival>=departure||included&&(arrival<start||departure>=end||homeArrival!==null&&homeArrival>=end))return {...base,required:true,status:'conflict',reason:'实际往返时间与全程天数冲突或没有目的地活动窗口，请调整交通或总天数；不能删掉跨夜在途日期后安排景点。'};
  // These are explicit planning margins, not claims about real transfer time.
  const reserveWholeDay=wholeDay(state),arrivalBuffer=60,departureBuffer=90,dayMs=86400000;
  const usableFrom=reserveWholeDay?Math.floor(arrival/dayMs)*dayMs+dayMs:arrival+arrivalBuffer*60000,usableTo=reserveWholeDay?Math.floor(departure/dayMs)*dayMs:departure-departureBuffer*60000;
  const byDay=Object.fromEntries(rows.map(row=>{const midnight=stamp(row.date,'00:00');return [row.dayIndex,{from:Math.max(0,Math.min(1440,(usableFrom-midnight)/60000)),to:Math.max(0,Math.min(1440,(usableTo-midnight)/60000)),...(reserveWholeDay?{reserved:midnight<usableFrom||midnight>=usableTo}:{}),date:row.date}];}));
  const reservedDates=rows.filter(row=>byDay[row.dayIndex].reserved).map(row=>row.date),activityDates=rows.filter(row=>!byDay[row.dayIndex].reserved).map(row=>row.date);
  if(!included&&reservedDates.length)return {...base,required:true,status:'conflict',reason:`这${r.tripDays}天约定不含往返，但${reservedDates.join('、')}与实际交通日重叠。交通日全天留空，请调整第一研学日、返程日期或天数，不能减少约定的研学天数。`};
  const signature=JSON.stringify([r.departCity,r.destination,r.travelDateExact,r.tripDays,arrival,departure,homeArrival,source,state.confirmedTransport?.ref||null,reserveWholeDay?'whole_day':'actual_window']);
  const local=value=>new Date(value).toISOString().replace('T',' ').slice(0,16);
  return {required:included,status:'resolved',source,arrival,departure,usableFrom,usableTo,arrivalText:local(arrival),departureText:local(departure),arrivalBuffer,departureBuffer,signature,byDay,wholeDay:reserveWholeDay,reservedDates,activityDates,note:reserveWholeDay?`交通日全天不安排景点，包括抵达目的地当天、从目的地返程当天及跨夜在途日期。${reservedDates.length?'本次留空日期：'+reservedDates.join('、')+'；':''}可安排研学的日期共${activityDates.length}个；用餐、休息和必要交通保留。`:'已按用户明确选择，按实际抵离时段扣除交通；到站后预留60分钟、返程发车前预留90分钟是规划缓冲，实际接驳和团体办理时间仍须核实。'};
}
module.exports={required,availability,sameCityTrip,wholeDay,isTravelDay};
