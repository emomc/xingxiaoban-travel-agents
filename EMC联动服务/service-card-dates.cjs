'use strict';
// A compact supplier card can state MM.DD plus an elapsed duration. Resolve
// only against an exact, matching date in that supplier's own preamble.
// Request dates, receipt metadata and the server clock are never year evidence.
const {exactDate}=require('./travel-dates.cjs');
const minute=t=>typeof t==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t)?Number(t.slice(0,2))*60+Number(t.slice(3)):null;
function cardDates(literal,quote,{depart,arrive,departureDateExact,sourceText}={}){
 if(!literal.valid)return literal;
 const out={...literal};let date=out.providerDepartureDateExact;
 if(!date&&typeof sourceText==='string'){
  const compact=/(?:^|\s)(\d{1,2})[.月](\d{1,2})(?:日)?\s+(?=\d{1,2}:\d{2})/.exec(quote);
  if(compact){
   const preamble=sourceText.split(/\n(?:(?:!\[[^\]]*\]\([^\n]*\))\s*\n)?\[[^\n]*[A-Z]{1,3}\d{1,5}/)[0].split('\n').filter(line=>!/^\s*[#*-]*\s*(?:查询(?:日期|时间|窗口|条件|范围)?|请求|用户要求|示例)/.test(line)).join('\n');
   const dates=[];
   for(const m of preamble.matchAll(/(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})(?:日|号)?/g)){
    const prefix=preamble.slice(Math.max(0,m.index-16),m.index);
    if(/(?:查询|检索|更新|发布|采集|开售|预售|示例)(?:日期|时间|窗口|于|到|至|为|[：:\s]){0,6}$/.test(prefix))continue;
    const d=m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0');
    if(exactDate(d)&&Number(m[2])===Number(compact[1])&&Number(m[3])===Number(compact[2]))dates.push(d);
   }
   const matches=[...new Set(dates)];
   if(matches.length===1){date=matches[0];out.providerDepartureDateExact=date;out.departureDateBasis='supplier_preamble_exact_date_and_card_month_day';}
   else if(matches.length>1)return {...out,valid:false,ambiguous:true,reason:'ambiguous_supplier_card_year'};
  }
 }
 if(date&&departureDateExact&&date!==departureDateExact)return {...out,valid:false,reason:'departure_date_mismatch'};
 // Elapsed time is evidence; a clock comparison by itself is not. Require a
 // single exact duration and exact agreement with the displayed arrival clock.
 const durations=[];
 for(const m of quote.matchAll(/(?:^|\s|总|耗时|历时)(\d{1,3})\s*(?:h|小时|时)(?:(\d{1,2})\s*(?:m|分钟|分))?(?=$|\s|[，,；;])/gi)){
  const before=quote.slice(Math.max(0,m.index-5),m.index);if(/约|大概|预计|至少|至多|不超过/.test(before))continue;
  const hours=Number(m[1]),minutes=Number(m[2]||0);if(hours<=240&&minutes<60&&hours*60+minutes>0)durations.push(hours*60+minutes);
 }
 const elapsed=[...new Set(durations)],start=minute(depart),end=minute(arrive);
 if(date&&start!==null&&end!==null&&elapsed.length===1){
  const arrival=new Date(Date.parse(date+'T00:00:00Z')+(start+elapsed[0])*60000),clock=arrival.getUTCHours()*60+arrival.getUTCMinutes();
  if(clock!==end)return {...out,valid:false,reason:'supplier_duration_clock_mismatch'};
  const arrivalDate=arrival.toISOString().slice(0,10);
  if(out.arrivalDateExact&&out.arrivalDateExact!==arrivalDate)return {...out,valid:false,reason:'supplier_duration_date_mismatch'};
  if(!out.arrivalDateExact){out.arrivalDateExact=arrivalDate;out.arrivalDateBasis='supplier_departure_date_plus_explicit_duration';}
 }
 return out;
}
module.exports={cardDates};
