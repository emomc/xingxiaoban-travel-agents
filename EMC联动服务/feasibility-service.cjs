'use strict';
const {randomUUID}=require('node:crypto');
const evidence=require('./feasibility-evidence.cjs');
const jobs=new Map();
function queries(state,names){
 const days=state.artifacts?.['05']?.result?.data?.days||[],dates=[...new Set(days.map(d=>d.date).filter(Boolean))].sort(),city=state.requirements?.destination||'';
 const out=[];for(let i=0;i<names.length&&out.length<2;i+=3){const chosen=names.slice(i,i+3),q=`只读查询，不预约。核实${city}的${chosen.join('、')}在${dates[0]||'出行日期待明确'}至${dates.at(-1)||'末日待明确'}的开放时间、闭馆日、临时调整、师生团体预约及单批人数限制。逐馆保留来源链接；未找到就明确缺项。`;if(q.length<=200)out.push({kind:'venue_policy',city,query:q,names:chosen});}return out;
}
async function run({store,scope,kind,search,router,taskId,maxPairs=2}){
 const row=store.load(scope),signature=evidence.signature(row.state),key=JSON.stringify([scope,row.trip_id,signature,kind]);if(jobs.has(key))return jobs.get(key);
 const work=(async()=>{
  const s=row.state,valid=s.feasibility?.signature===signature,previous=valid?s.feasibility:{routes:{},policyReceipts:[]};const operationId=randomUUID();
  s.feasibility={...previous,signature,version:1,running:{kind,operationId,startedAt:Date.now()}};store.save(scope,s,row.revision);
  const routes={},receipts=[];let failed=0,processed=0;
  try{
   if(kind==='routes'){
    const pairs=evidence.routeChecks(s).filter(x=>x.status==='pending').slice(0,Math.min(2,maxPairs)),publicNames=evidence.publicVenues(s);
    for(const pair of pairs){const result=await router.route({from:pair.from,to:pair.to,city:s.requirements.destination,publicVenueNames:publicNames});routes[evidence.routeKey(pair)]=result;processed++;if(result.status!=='reference')failed++;}
   }else if(kind==='venues'){
    const pending=[...new Set(evidence.venueChecks(s).filter(x=>x.status==='pending').map(x=>x.name))],plan=queries(s,pending),results=await require('./resource-queries.cjs').executeQueries(plan,(q,opts)=>search(q.query,q.city,{...opts,queryKind:q.kind}),{timeoutMs:25000});
    for(const {query,result,errorCode}of results){processed+=query.names.length;if(result){receipts.push({receiptId:'policy-'+randomUUID(),payload:{...result,queryKind:'venue_policy',query:query.query,queriedAt:result.queriedAt||new Date().toISOString()}});if(result.ok!==true)failed++;}else {failed++;receipts.push({receiptId:'policy-'+randomUUID(),payload:{ok:false,queryKind:'venue_policy',query:query.query,code:errorCode,links:[]}});}}
   }
  }finally{
   const latest=store.load(scope);if(latest.trip_id!==row.trip_id||evidence.signature(latest.state)!==signature){if(latest.trip_id===row.trip_id&&latest.state.feasibility?.running?.operationId===operationId){delete latest.state.feasibility.running;store.save(scope,latest.state,latest.revision);}throw new (require('./core.cjs').ApiError)('STALE_TASK','出行条件已更新，旧核实结果没有覆盖新行程。',409);}
   const current=latest.state.feasibility?.signature===signature?latest.state.feasibility:{routes:{},policyReceipts:[]};latest.state.feasibility={...current,version:1,signature,routes:{...current.routes,...routes},policyReceipts:[...(current.policyReceipts||[]),...receipts].slice(-40),lastCheck:{kind,processed,failed,completedAt:Date.now()}};if(current.running?.operationId===operationId)delete latest.state.feasibility.running;store.save(scope,latest.state,latest.revision);
  }
  if(taskId){const task=store.db.prepare('SELECT status FROM tasks WHERE task_id=?').get(taskId);if(task?.status==='pending')require('./runtime-support.cjs').note(store,taskId,'model');}
  return {kind,processed,failed,routes:evidence.routeChecks(store.load(scope).state),venues:evidence.venueChecks(store.load(scope).state)};
 })().finally(()=>jobs.delete(key));jobs.set(key,work);return work;
}
function active(store,scope,kind){const row=store.load(scope);return jobs.has(JSON.stringify([scope,row.trip_id,evidence.signature(row.state),kind]));}
module.exports={run,queries,active};
