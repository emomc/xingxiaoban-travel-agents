'use strict';
// Read-only weather scopes from the controller's user-owned stop calendar.
// A planned activity date is not proof of presence, travel or safe weather.
const {createHash}=require('node:crypto');
const {buildJourneyCalendar}=require('./journey-itinerary.cjs');
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sameCity=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.trim().replace(/市$/,'')===b.trim().replace(/市$/,'');
function exact(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;}
function journeyWeatherContexts(state={}){
 const stops=(Array.isArray(state.journeyStops)?state.journeyStops:[]).filter(s=>s?.source==='user_constraint');if(!stops.length)return {active:false,contexts:[]};
 const calendar=buildJourneyCalendar(state),counts=new Map();for(const stop of stops)counts.set(stop.id,(counts.get(stop.id)||0)+1);
 const contexts=stops.map((stop,index)=>{
  const id=stop.id,city=typeof stop.city==='string'?stop.city.trim():'',dates=calendar.stops.find(x=>x.stopId===id)?.expectedDays||[],iso=[...new Set(dates.map(d=>d.date))].sort(),conflicts=calendar.pending.filter(p=>p.blocking&&(!p.stopId||p.stopId===id));
  let reason=null;if(typeof id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(id)||['constructor','prototype'].includes(id)||counts.get(id)!==1)reason='weather_stop_binding_invalid';
  else if(!city||city.length>80||/[、,，;；|/\\\r\n<>]/.test(city))reason='weather_stop_city_unconfirmed';
  else if(conflicts.length)reason='weather_stop_calendar_conflict';
  else if(!dates.length||iso.some(d=>!exact(d))||dates.some(d=>d.allocationUnresolved))reason='weather_stop_dates_unresolved';
  else for(let i=1;i<iso.length;i++)if(Date.parse(iso[i])-Date.parse(iso[i-1])!==86400000)reason='weather_stop_dates_not_contiguous';
  const context={mode:'journey',stopId:typeof id==='string'?id:null,stopOrder:stop.order||index+1,city,startDate:reason?null:iso[0],endDate:reason?null:iso.at(-1),dates:reason?[]:iso,reason};
  context.stopSignature=hash({stopId:context.stopId,city,dates:context.dates,order:context.stopOrder,reason,calendarIntent:dates.map(d=>({date:d.date,day:d.day,periods:d.periods,allocationUnresolved:d.allocationUnresolved}))});return context;
 });return {active:true,contexts,unallocatedDayIndexes:calendar.days.filter(d=>d.unallocated).map(d=>d.day)};
}
function selectWeatherContext(state,args={}){
 const result=journeyWeatherContexts(state);if(!result.active)return result;
 let rows=result.contexts;if(args.stopId!==undefined)rows=rows.filter(c=>c.stopId===args.stopId);else if(args.city!==undefined)rows=rows.filter(c=>sameCity(c.city,args.city));
 if(rows.length!==1)return {...result,error:args.stopId!==undefined?'weather_stop_not_current':rows.length?'weather_stop_selection_required':'weather_city_not_current_stop'};
 return {...result,context:rows[0]};
}
module.exports={journeyWeatherContexts,selectWeatherContext};
