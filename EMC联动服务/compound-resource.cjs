'use strict';
// A user-requested read-only search following a main-trip edit. The controller
// still owns every edit and role transition; this module never invents one.
const {createHash}=require('node:crypto');
const {detectFocusedIntent}=require('./focused-intents.cjs');
const {interpretSessionTurn}=require('./session-turns.cjs');
const {runFocusedSearch}=require('./focused-flow.cjs');
const FOCUSED=new Set(['dining_search','lodging_search','dining_and_lodging_search']);
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const clone=v=>JSON.parse(JSON.stringify(v));
const text=v=>typeof v==='string'?v.trim():'';
const PENDING=new Set(['pending_validation']);
const SEARCH=/(?:帮我|帮我们|请)?\s*(?:查找|查询|搜索|筛选|推荐|比较|找|查一下|看看)/g;
const MAIN_EDIT=/(?:人数|总人数|天数|时长|预算|出发(?:地|日期|时间)?|目的地|返校(?:时间)?|研学方向|房间数|房数|晚数|餐次数|餐数|桌数|车辆数|趟数)[^，,。；;\n]{0,12}(?:改|调整|更正|增加|减少|取消|清空)|(?:改为|改成|调整为|更正为|增加到|减少到)\s*[0-9零〇一二两三四五六七八九十百]+\s*(?:名(?:师生|学生|教师)?|人(?!均|间))/;
const FILTER=/素食|清真|过敏|忌口|不吃|无障碍|轮椅|无台阶|包间|包厢|每人|人均|每晚|每间|元|块|入住|退房|房型|双床|大床|间房|住\s*\d+晚|餐饮|住宿|附近|周边/;
function mask(message,spans){let out=message;for(const s of spans.slice().sort((a,b)=>b.start-a.start))out=out.slice(0,s.start)+' '.repeat(s.end-s.start)+out.slice(s.end);return out;}
function splitCompoundResourceTurn(message,{state={}}={}){
 if(typeof message!=='string'||!message.trim()||message.length>20000||/^[\[{]/.test(message.trim())||/(?:模型|AI)(?:输出|建议|data)\s*[：:]/i.test(message))return null;
 const spans=[],parts=[];let collecting=false;
 for(const m of message.matchAll(/[^，,。；;\n]+/g)){
  const lead=m[0].length-m[0].trimStart().length,raw=m[0].trim(),base=m.index+lead;if(!raw)continue;
  let found=null;
  for(const action of raw.matchAll(SEARCH)){
   if(/(?:不|不要|不用|别|取消)\s*$/.test(raw.slice(0,action.index)))continue;
   const candidate=raw.slice(action.index),intent=detectFocusedIntent(candidate).intent;
   if(FOCUSED.has(intent)){found={start:base+action.index,end:base+raw.length,raw:candidate};break;}
  }
  if(found){spans.push(found);parts.push(found.raw);collecting=true;continue;}
  if(collecting&&!MAIN_EDIT.test(raw)&&FILTER.test(raw)&&!/(?:全程|整个行程|本次行程|研学方向|总人数|人数改|天数改|返校)/.test(raw)){
   spans.push({start:base,end:base+raw.length,raw});parts.push(raw);
  }else collecting=false;
 }
 if(!spans.length)return null;
 const controlMessage=mask(message,spans),main=controlMessage.replace(/[，,。；;\s]+/g,' ').trim();if(!main)return null;
 const mainIntent=detectFocusedIntent(main).intent,session=interpretSessionTurn(state,controlMessage);
 if(mainIntent!=='trip_update'&&!MAIN_EDIT.test(main)&&!session.handled)return null;
 const resourceMessage=parts.join('，'),detected=detectFocusedIntent(resourceMessage);
 if(!FOCUSED.has(detected.intent))return null;
 return {controlMessage,resourceMessage,intent:detected.intent,consumedSpans:spans,source:'user_text'};
}
function prepareFocusedContinuation(state,message,{tripId,requestId,previous=null}={}){
 const split=splitCompoundResourceTurn(message,{state}),prior=previous||state.run?.focusedContinuation;
 const cancelled=/(?:取消|不用|不要|不必|停止|先不)(?:再)?(?:查询|查找|搜索|找|推荐|比较)(?:餐馆|餐厅|酒店|住宿|餐饮|资源)?/.test(text(message));
 let continuation=null;
 if(split&&state.run&&text(tripId)&&text(requestId))continuation={version:1,id:hash([tripId,requestId,split.resourceMessage]),source:'user_text',tripId,runId:state.run.id,requestId,resourceMessage:split.resourceMessage,intent:split.intent,status:'pending_validation',requiresValidation:true,requestedAt:Date.now()};
 else if(!cancelled&&prior?.source==='user_text'&&prior.tripId===tripId&&PENDING.has(prior.status)&&state.run&&state.lifecycle!=='closed')continuation={...clone(prior),runId:state.run.id,lastRequestId:requestId,status:'pending_validation',requiresValidation:true};
 if(state.run){if(continuation)state.run.focusedContinuation=continuation;else delete state.run.focusedContinuation;}
 return {handled:Boolean(continuation),controlMessage:split?.controlMessage??message,continuation};
}
function currentValidation(store,row,queue){
 if(!queue||queue.source!=='user_text'||queue.tripId!==row.trip_id||queue.runId!==row.state.run?.id||row.state.lifecycle==='closed')return false;
 const a=row.state.artifacts?.['01'];if(!a?.complete||a.stale||!a.taskId)return false;
 const task=store.db.prepare('SELECT run_id,role,status FROM tasks WHERE scope=? AND task_id=?').get(row.scope,a.taskId);
 if(task?.run_id!==queue.runId||task.role!=='01'||task.status!=='completed')return false;
 if(Object.keys(row.state.pendingClarifications||{}).length||(row.state.pendingFixedSessions||[]).length||(row.state.sessionQuestions||[]).length)return false;
 return true;
}
function publicResult(result){
 return {status:result.status,replyText:result.replyText,links:clone(result.links||[]),focusedSearch:clone(result.focusedSearch||null),executionSource:'focused_read_only_service',modelCalls:0};
}
function decorate(packet,queue){
 if(!packet||!queue)return packet;
 const out={...packet,focusedContinuation:{intent:queue.intent,status:queue.status,modelCalls:0,verification:'reference_only_not_booking'}};
 if(queue.result){out.focusedSearchResult=clone(queue.result);if(packet.done===true){const reply=queue.result.replyText||'';if(reply&&!String(packet.replyText||'').includes(reply))out.replyText=[packet.replyText,reply].filter(Boolean).join('\n\n');out.links=[...new Set([...(packet.links||[]),...(queue.result.links||[])])];}}
 else if(packet.done===true&&queue.status==='pending_validation')out.replyText=[packet.replyText,'已保留本轮资源查询；待这次行程条件确认后继续查询。'].filter(Boolean).join('\n\n');
 return out;
}
async function runFocusedContinuation({store,identity,packet,search,timeoutMs=45000}={}){
 if(!store||!identity||!packet)return packet;
 const scope=store.scope(identity);let row;try{row=store.load(scope);}catch(error){if(error.code==='TRIP_NOT_FOUND')return packet;throw error;}
 let queue=row.state.run?.focusedContinuation;
 if(!queue||queue.tripId!==row.trip_id||queue.runId!==row.state.run?.id||packet.tripId!==row.trip_id)return packet;
 if(queue.status==='waiting_city'&&packet.executionSource==='focused_read_only_service'){
  const focused=row.state.focusedSearch,resumed=focused?.compoundBinding?.continuationId===queue.id&&focused.resumedFromRequestId===queue.focusedRequestId;
  return store.tx(()=>{
   const current=store.load(scope),q=current.state.run?.focusedContinuation;
   if(current.trip_id!==row.trip_id||current.state.run?.id!==queue.runId||current.state.conditionRevision!==queue.validatedConditionRevision||q?.id!==queue.id)return packet;
   if(resumed){q.status=packet.status==='focused_missing_city'?'waiting_city':/^focused_(?:ready|partial)$/.test(packet.status)?'completed':'failed';q.focusedRequestId=focused.requestId;q.completedAt=Date.now();q.result=publicResult(packet);}
   else if(focused?.requestId!==queue.focusedRequestId){q.status='superseded';delete q.result;}
   else return packet;
   const revision=store.save(scope,current.state,current.revision);return {...packet,revision};
  });
 }
 if(queue.status!=='pending_validation')return queue.validatedConditionRevision!==undefined&&queue.validatedConditionRevision!==row.state.conditionRevision?{...packet,focusedContinuation:{intent:queue.intent,status:'superseded',retryable:true,verification:'unverified'}}:decorate(packet,queue);
 if(!currentValidation(store,row,queue))return decorate(packet,queue);
 const binding={tripId:row.trip_id,runId:row.state.run.id,conditionRevision:row.state.conditionRevision,continuationId:queue.id},requestId='compound-focused-'+queue.id;
 const reserved=store.tx(()=>{
  const current=store.load(scope),q=current.state.run?.focusedContinuation;
  if(!q||q.id!==queue.id||q.status!=='pending_validation'||!currentValidation(store,current,q)||current.state.conditionRevision!==binding.conditionRevision)return false;
  q.status='running';q.validatedConditionRevision=binding.conditionRevision;q.focusedRequestId=requestId;store.save(scope,current.state,current.revision);return true;
 });
 if(!reserved)return packet;
 let result;
 try{result=await runFocusedSearch({store,identity,message:queue.resourceMessage,requestId,entryMode:'continue',tripId:binding.tripId,search,timeoutMs,expectedBinding:binding});}
 catch{result={status:'focused_lookup_failed',replyText:'本轮资源查询未成功，行程条件已保留；可重新发起查询。',links:[]};}
 return store.tx(()=>{
  const current=store.load(scope),q=current.state.run?.focusedContinuation;
  if(current.trip_id!==binding.tripId||current.state.run?.id!==binding.runId||current.state.conditionRevision!==binding.conditionRevision||q?.id!==binding.continuationId)return {...packet,focusedContinuation:{intent:queue.intent,status:'superseded',verification:'unverified'}};
  if(!result)result={status:'focused_lookup_failed',replyText:'本轮资源查询未能执行，已保留行程修改；请明确餐饮或住宿查询条件后重试。',links:[]};
  q.status=result.status==='focused_missing_city'?'waiting_city':/^focused_(?:ready|partial)$/.test(result.status)?'completed':'failed';q.completedAt=Date.now();q.requiresValidation=false;q.result=publicResult(result);
  const answer=decorate({...packet,revision:current.revision+1},q);
  if(packet.done===true&&answer.replyText&&answer.replyText!==packet.replyText){current.state.lastReply=answer.replyText;store.append(scope,'assistant',answer.replyText,'compound-result:'+queue.id);}
  store.save(scope,current.state,current.revision);
  return answer;
 });
}
module.exports={splitCompoundResourceTurn,prepareFocusedContinuation,runFocusedContinuation};
