'use strict';
const {dayCount,periodsFor}=require('./duration-calendar.cjs');
const BOUNDS={AM:[0,720],PM:[720,1080],EVENING:[1080,1440]};
function scopeFor(state,day){
  const count=dayCount(state?.requirements),periods=periodsFor(state,day);
  return {calendarDayCount:count,periods,known:periods.length>0,partial:count>0&&periods.length!==3};
}
function clockAllowed(state,day,start,end){
  const scope=scopeFor(state,day);
  if(!scope.calendarDayCount)return null;
  if(!scope.known)return false;
  if(scope.periods.length===3)return true;
  if(!Number.isInteger(start)||!Number.isInteger(end))return null;
  return end>start&&scope.periods.some(p=>start>=BOUNDS[p][0]&&end<=BOUNDS[p][1]);
}
module.exports={scopeFor,clockAllowed};
