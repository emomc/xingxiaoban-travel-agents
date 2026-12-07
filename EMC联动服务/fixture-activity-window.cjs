'use strict';
// Regression fixtures for subjects other than transport assume the team has
// already supplied a full destination activity window. Keep that assumption
// explicit in synthetic state; production never imports this test helper.
// These non-transport subjects explicitly opt into the former hour-window
// policy. Production defaults and transport-policy tests use whole days.
const {Store:Base}=require('./core.cjs'),{calendar}=require('./itinerary.cjs');
class Store extends Base{
 record(scope,taskId,...args){
  const task=this.db.prepare('SELECT role FROM tasks WHERE task_id=? AND scope=?').get(taskId,scope);
  this.fixtureWindows||=new Map();
  if(task?.role==='04'&&this.fixtureWindows.has(scope)){
   const row=this.load(scope),seed=this.fixtureWindows.get(scope);
   for(const field of ['arrivalAt','departureAt'])if(row.state.requirements[field]===seed[field])delete row.state.requirements[field];
   this.fixtureWindows.delete(scope);this.save(scope,row.state,row.revision);
  }
  if(task?.role==='01'){
   const row=this.load(scope),r=row.state.requirements,rows=calendar(r);
   row.state.planningPolicy={...row.state.planningPolicy,transportDays:'actual_window',transportDaysSource:'synthetic_fixture_explicit_window'};
   if(!row.state.dailyPlan?.confirmed&&r.travelTimeIncluded===true&&r.destination&&rows.length&&(!r.arrivalAt&&!r.departureAt||this.fixtureWindows.has(scope))){
    r.arrivalAt=rows[0].date+' 00:00抵达目的地';r.departureAt=rows.at(-1).date+' 23:59离开目的地';
    this.fixtureWindows.set(scope,{arrivalAt:r.arrivalAt,departureAt:r.departureAt});
    this.save(scope,row.state,row.revision);
   }
  }
  return super.record(scope,taskId,...args);
 }
}
module.exports={Store};
