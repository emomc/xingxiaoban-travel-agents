'use strict';
// Ordinary railway ticket sales, not a timetable horizon or an inventory API
// guarantee. Booking/appointment products and temporary railway notices may
// follow their own rules. Never apply this window to air or road transport.
const {exactDate,addDays}=require('./travel-dates.cjs');
const {journeyWindow}=require('./itinerary.cjs');
const {parseBoundary}=require('./event-windows.cjs');
const SOURCE='https://help.12306.cn/cms/answer/h5/001531826595438842083440b580b2e0';
function chinaDate(now=new Date()){
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now),get=type=>parts.find(p=>p.type===type).value;
 return `${get('year')}-${get('month')}-${get('day')}`;
}
function applies(state){
 const mode=String(state?.requirements?.transportMode||'');
 if(/铁路|火车|高铁|动车|普速|卧铺/.test(mode))return true;
 if(/飞机|航空|航班|机票|包车|大巴|自驾|公路|客运/.test(mode))return false;
 return true; // Unknown/mixed mode: the wording explicitly scopes this to rail.
}
function info(state,{today=chinaDate()}={}){
 if(!applies(state)||!exactDate(today))return null;
 const r=state.requirements||{},w=journeyWindow(r),boundary=parseBoundary(r.departureAt,{kind:'departure'}),back=r.returnDateExact||(boundary.status==='resolved'?boundary.date:null),through=addDays(today,14);
 const legs=[['去程',w.outboundDate],['返程',back]].filter(([,date])=>exactDate(date)).map(([leg,date])=>({leg,departureDate:date,status:date<today?'past':date>through?'outside_presale':'within_presale',expectedWindowEntryDate:addDays(date,-14)}));
 return {kind:'ordinary_rail_sales',presaleDaysIncludingToday:15,timeZone:'Asia/Shanghai',today,through,legs,source:SOURCE,inventoryConfirmed:false};
}
function explanation(state,options){
 const data=info(state,options);if(!data)return '';
 if(data.legs.length&&data.legs.every(l=>l.status==='within_presale'))return '铁路售票范围：本次已知发车日期在常规15天预售期内，当前缺项需按具体班次来源核对。';
 const future=data.legs.filter(l=>l.status==='outside_presale'),lines=[
  '铁路预售期说明：普通火车票通常实行15天预售期（含当天）；这是正式售票的时间范围，列车时刻参考、预约购票与实时可售余票并不相同。',
 ];
 if(future.length){
  lines.push(`按北京时间${data.today}计算，常规预售范围为${data.today}至${data.through}。`);
  for(const leg of future)lines.push(`${leg.leg}${leg.departureDate}超出常规预售范围，按该规则预计${leg.expectedWindowEntryDate}起进入预售期；具体车次的起售时刻以12306为准。`);
  lines.push('超出预售期时，尚不能确认该日可售票价与余票，这是铁路售票规则的正常限制，不表示本系统故障，也不表示已经售罄。');
 }
 lines.push('去程、返程按各自实际发车日期分别计算；部分车次预约购票或临时调整另以12306公告为准。预售期内若接口未返回或查询失败，会单独说明，不归因为预售期限制。',`规则来源：中国铁路12306 ${SOURCE}`);
 return lines.join('\n');
}
module.exports={chinaDate,info,explanation};
