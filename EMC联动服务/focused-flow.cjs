'use strict';
const {createHash,randomUUID}=require('node:crypto');
const {detectFocusedIntent}=require('./focused-intents.cjs');
const {interpretSessionTurn}=require('./session-turns.cjs');
const {assessResourceBusiness,isUsableResourceReceipt}=require('./resource-business-evidence.cjs');
const FOCUSED=new Set(['dining_search','lodging_search','dining_and_lodging_search']);
const initialized=new WeakSet();
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clone=value=>JSON.parse(JSON.stringify(value));
const text=value=>typeof value==='string'?value.trim():'';
function schema(store){
  if(initialized.has(store.db))return;
  store.db.exec(`CREATE TABLE IF NOT EXISTS focused_requests(scope TEXT NOT NULL,request_id TEXT NOT NULL,fingerprint TEXT NOT NULL,trip_id TEXT NOT NULL,base_run_id TEXT,job_id TEXT NOT NULL,status TEXT NOT NULL,result TEXT,created INTEGER NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(scope,request_id));`);
  initialized.add(store.db);
}
function visible(value,max=800){
  return String(value||'').replace(/<(script|style|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi,'').replace(/<[^>]*>/g,'').replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/https?:\/\/[^\s]+/gi,'').replace(/[*_`#]/g,'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').split(/\r?\n/).filter(line=>!/scopeToken|taskContext|x-bridge-key|authorization|bearer|api.?key|password|cookie|secret|身份证|银行卡|手机号|联系人|联系电话/i.test(line)).join('\n').trim().slice(0,max);
}
function safeLink(value){
  if(typeof value!=='string'||value.length>2048||/[\s<>]/.test(value))return null;
  try{
    const u=new URL(value),h=u.hostname.toLowerCase();
    if(!/^https?:$/.test(u.protocol)||u.username||u.password||h==='localhost'||h.endsWith('.localhost')||h.includes(':')||/^127\.|^10\.|^192\.168\.|^169\.254\.|^0\./.test(h)||/^172\.(?:1[6-9]|2\d|3[01])\./.test(h))return null;
    if([...u.searchParams.keys()].some(k=>/scopeToken|taskContext|authorization|api.?key|password|cookie|secret|token/i.test(k)))return null;
    return value;
  }catch{return null;}
}
function publicConditions(value){
  const out={};
  for(const key of ['city','checkInDate','checkOutDate','roomType','mealDate','mealType','priceConstraint','studentStage','pacePreference','groupSizeRange'])if(typeof value?.[key]==='string'){const v=visible(value[key],150);if(v)out[key]=v;}
  for(const key of ['cities','dietaryNeeds','dietaryPreferences','accessibilityNeeds'])if(Array.isArray(value?.[key]))out[key]=value[key].filter(x=>typeof x==='string').map(x=>visible(x,100)).filter(Boolean).slice(0,20);
  for(const key of ['groupSize','roomCount','nightCount'])if(Number.isSafeInteger(value?.[key])&&value[key]>0&&value[key]<=10000)out[key]=value[key];
  if(typeof value?.privateRoom==='boolean')out.privateRoom=value.privateRoom;
  return out;
}
function publicSources(value,conditions){
  const out={};for(const key of Object.keys(conditions)){
    const s=value?.[key];if(!s||!['user_text','previous_confirmed','mixed','focused_selection'].includes(s.kind))continue;
    out[key]={kind:s.kind,...(Array.isArray(s.quotes)?{quotes:s.quotes.map(x=>visible(x,150)).filter(Boolean).slice(0,6)}:{}),...(Array.isArray(s.previousFields)?{previousFields:s.previousFields.filter(x=>['destination','groupSize','dietaryNeeds','accessibilityNeeds','studentStage','pacePreference','cities'].includes(x)).slice(0,6)}:{})};
  }return out;
}
function cityName(value){
  const raw=text(value).replace(/^[在去到]/,'').replace(/^(?:城市|目的地)(?:是|为|：|:)?/,'').replace(/(?:吧|呢|。|！|!)$/,'').trim();
  return /^[\u4e00-\u9fff]{2,16}$/.test(raw)&&!/继续|规划|研学|结束|取消|不去|不要|不是|不知道|不确定|没定|未定|预算|人数|天数|方向|老师|学生|餐馆|餐厅|酒店|素食|清真|轮椅|无台阶|确认|好的|可以|重新|看看|附近|周边|张三|联系人|学校|大学|学院|家里/.test(raw)?raw:null;
}
function packet(tripId,revision,status,replyText,extra={}){
  return {ok:true,status,done:true,finished:false,awaitingUser:status==='focused_missing_city'||extra.retryable===true,roleId:'',roleName:'',taskId:'',prompt:'',persona:'',tripId,revision,replyText,links:[],executionSource:'focused_read_only_service',modelCalls:0,...extra};
}
const conditionLabel={city:'查询城市',cities:'备选城市',groupSize:'团体人数',groupSizeRange:'人数范围',dietaryNeeds:'餐食要求',dietaryPreferences:'餐食偏好',accessibilityNeeds:'行动要求',studentStage:'学段',pacePreference:'节奏偏好',checkInDate:'入住原话',checkOutDate:'退房原话',roomCount:'房间数',nightCount:'晚数',roomType:'房型',mealDate:'用餐日期原话',mealType:'用餐时段',priceConstraint:'价格筛选',privateRoom:'包间要求'};
function conditionLines(conditions,sources){return Object.entries(conditions).map(([k,v])=>`${conditionLabel[k]||k}：${Array.isArray(v)?v.join('、'):typeof v==='boolean'?v?'需要':'不需要':v}${sources[k]?.kind==='previous_confirmed'?'（沿用当前已确认行程）':sources[k]?.kind==='mixed'?'（当前行程与本轮更新）':'（本轮明确）'}`);}
function queriesFor(intent,c){
  const kinds=intent==='dining_and_lodging_search'?['dining','lodging']:[intent==='dining_search'?'dining':'lodging'];
  return kinds.map(kind=>{
    const lines=['只读查询，不预订、不购票。',`查询${c.city}${kind==='dining'?'餐馆或团体用餐套餐':'酒店或团体住宿候选'}。`];
    if(c.groupSize)lines.push(`${c.groupSize}名师生；`);else lines.push('团体人数未明确；');
    if(c.groupSizeRange)lines.push(`人数范围原话：${c.groupSizeRange}；`);
    for(const key of kind==='dining'?['mealDate','mealType','priceConstraint','dietaryNeeds','dietaryPreferences','accessibilityNeeds','studentStage','privateRoom']:['checkInDate','checkOutDate','roomCount','nightCount','roomType','priceConstraint','accessibilityNeeds','studentStage'])if(c[key]!==undefined)lines.push(`${conditionLabel[key]}：${Array.isArray(c[key])?c[key].join('、'):typeof c[key]==='boolean'?c[key]?'需要':'不需要':c[key]}；`);
    lines.push('日期缺年/月时只作资源发现，不补日期、不保证团体可订。返回名称、对应报价单位与原始链接。');
    const query=lines.join('');return {kind,city:c.city,query,valid:query.length<=200};
  });
}
function safeResult(raw,kind){
  const semantics=assessResourceBusiness(raw,{queryKind:kind}),publicSemantics={upstreamHttpStatus:semantics.upstreamHttpStatus,httpAvailable:semantics.httpAvailable,providerReportedSuccess:semantics.providerReportedSuccess,businessStatus:semantics.businessStatus,usableEvidence:semantics.usableEvidence,businessReason:semantics.businessReason,priceEvidenceStatus:semantics.priceEvidenceStatus};
  if(!raw||raw.ok!==true||!isUsableResourceReceipt(raw,{queryKind:kind}))return {kind,ok:false,...publicSemantics,usableEvidence:false,code:semantics.businessStatus==='unsupported'?'FOCUSED_BUSINESS_UNSUPPORTED':semantics.businessStatus==='empty'?'FOCUSED_BUSINESS_EMPTY':semantics.businessStatus==='information_only'?'FOCUSED_INFORMATION_ONLY':'FOCUSED_LOOKUP_FAILED',summary:semantics.businessStatus==='unsupported'?'供应方明确表示本项业务暂不支持，未取得可用候选。':semantics.businessStatus==='empty'?'供应方未返回本项业务数据或具体正文，不能据请求成功判断已查到资源。':semantics.businessStatus==='information_only'?'仅取得导航或估算信息，不能作为实际交通报价。':'本项未取得成功的供应方结果。',links:[],verification:'unverified'};
  const links=[...new Set((Array.isArray(raw.links)?raw.links:[]).map(safeLink).filter(Boolean))].slice(0,8),summary=visible(raw.markdown,1600)||visible(raw.summary,800);
  return {kind,ok:true,...publicSemantics,provider:'EMC旅行聚合服务',sourceType:'provider_response',queriedAt:new Date().toISOString(),cached:raw.cached===true,summary:summary||'供应方返回了结果，但没有可安全展示的摘要，请以原始跳转页面核实。',links,verification:'reference_only',groupInventoryConfirmed:false,bookingActionsPerformed:false};
}
async function lookup(queries,search,timeoutMs){
  const controller=new AbortController(),max=Math.max(1,Math.min(Number(timeoutMs)||45000,45000));
  let timer;const timedOut=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null);},max);});
  try{
    return await Promise.all(queries.map(async q=>{
      if(!q.valid)return {kind:q.kind,ok:false,code:'FOCUSED_QUERY_TOO_LONG',summary:'条件超出单次查询长度，未截断或漏掉条件后提交。',links:[],verification:'unverified'};
      const work=Promise.resolve().then(()=>search(q.query,q.city,{signal:controller.signal,timeoutMs:max,queryKind:q.kind})).then(raw=>safeResult(raw,q.kind),()=>({kind:q.kind,ok:false,code:controller.signal.aborted?'FOCUSED_LOOKUP_TIMEOUT':'FOCUSED_LOOKUP_FAILED',summary:'本项查询未成功，条件已保留，可重新发送查询重试。',links:[],verification:'unverified'}));
      const result=await Promise.race([work,timedOut]);return result||{kind:q.kind,ok:false,code:'FOCUSED_LOOKUP_TIMEOUT',summary:'本项查询超时，条件已保留。',links:[],verification:'unverified'};
    }));
  }finally{clearTimeout(timer);}
}
function render(conditions,sources,results){
  const lines=['独立资源查询｜供应方参考，主行程保持不变',...conditionLines(conditions,sources)];
  for(const result of results){lines.push('\n'+(result.kind==='dining'?'餐饮查询':'住宿查询')+(result.ok?'（参考结果）':'（未完成）'),result.summary);for(const [i,url]of result.links.entries())lines.push(`原始来源${i+1}：${url}`);}
  lines.push('\n查询时间不代表价格有效期。开放、报价单位、团体容量、预约及实际日期可订性仍需核实；未执行预订或购票。');return lines.join('\n');
}
function bindingMatches(row,binding){
  if(!binding)return true;
  return row?.trip_id===binding.tripId&&row.state.run?.id===binding.runId&&row.state.conditionRevision===binding.conditionRevision&&row.state.run?.focusedContinuation?.id===binding.continuationId;
}
async function runFocusedSearch({store,identity,message,requestId,entryMode='start',tripId,search,timeoutMs=45000,expectedBinding=null}){
  const raw=text(message),id=text(requestId);if(!store||!raw||!id||id.length>200||raw.length>20000)return null;
  const scope=store.scope(identity),mode=entryMode||'start';let current=null;
  try{current=store.load(scope);}catch(error){if(error.code!=='TRIP_NOT_FOUND')throw error;}
  if(expectedBinding&&!bindingMatches(current,expectedBinding))return packet(tripId||'',current?.revision||0,'focused_stale','行程条件或本轮查询意向已更新，旧查询未执行。',{retryable:true});
  // This is a read-only preflight. An actual user session edit or pending
  // session answer belongs to Store.begin even when the same message also
  // asks for a hotel. Merely mentioning nearby courses is not a session edit.
  const sessionState=mode==='continue'&&tripId===current?.trip_id?current.state:{};
  const sessionTurn=interpretSessionTurn(sessionState,raw);
  if(sessionTurn.handled||sessionTurn.consumedSpans?.length)return null;
  const pending=current?.state.focusedSearch,canResume=mode==='continue'&&tripId===current?.trip_id&&pending?.status==='waiting_city'&&pending.baseRunId===(current.state.run?.id||null);
  const initial=detectFocusedIntent(raw),shortCity=canResume&&!FOCUSED.has(initial.intent)?cityName(raw):null;
  if(shortCity&&pending.compoundBinding&&!expectedBinding)expectedBinding=clone(pending.compoundBinding);
  if(expectedBinding&&!bindingMatches(current,expectedBinding))return packet(tripId||'',current?.revision||0,'focused_stale','行程条件或本轮查询意向已更新，旧查询未执行。',{retryable:true});
  if(!FOCUSED.has(initial.intent)&&!shortCity)return null;
  if(!['start','continue','auto'].includes(mode))return packet(current?.trip_id||tripId||'',current?.revision||0,'focused_conflict','入口模式无效，请从当前会话重新发起查询。',{retryable:true});
  if(mode==='continue'&&(!current||!tripId||tripId!==current.trip_id))return packet(tripId||'',current?.revision||0,'focused_stale','这条查询所属行程已更新，请从当前行程重新发起。',{retryable:true});
  if(!current){store.open(identity);current=store.load(scope);}
  schema(store);
  const fingerprint=digest({raw,mode,tripId:mode==='continue'?tripId:null}),stored=store.db.prepare('SELECT * FROM focused_requests WHERE scope=? AND request_id=?').get(scope,id);
  if(stored){
    if(stored.fingerprint!==fingerprint)return packet(current.trip_id,current.revision,'focused_conflict','同一请求编号不能对应不同查询，请重新发送本次查询。',{retryable:true});
    if(stored.trip_id!==current.trip_id)return packet(stored.trip_id,current.revision,'focused_stale','这条旧查询的行程已更新，请从当前行程重新发起。',{retryable:true});
    if(stored.result)return JSON.parse(stored.result);
    return packet(stored.trip_id,current.revision,'focused_in_progress','这次查询仍在进行中，请稍后重试同一请求。',{retryable:true});
  }
  const detected=shortCity?{intent:pending.intent,conditions:{...clone(pending.conditions),city:shortCity},sources:{...clone(pending.sources),city:{kind:'user_text',quotes:[shortCity]}}}:detectFocusedIntent(raw,{previousRequirements:current.state.requirements,allowPrevious:mode==='continue'&&tripId===current.trip_id});
  if(shortCity){delete detected.conditions.cities;delete detected.sources.cities;}
  const conditions=publicConditions(detected.conditions),sources=publicSources(detected.sources,conditions),city=cityName(conditions.city),jobId=randomUUID(),startedAt=Date.now(),baseRunId=current.state.run?.id||null;
  if(city)conditions.city=city;else delete conditions.city;
  const wantsCity=!city||conditions.cities?.length>1;
  const reserve=store.tx(()=>{
    const row=store.load(scope);if(row.trip_id!==current.trip_id||!bindingMatches(row,expectedBinding))return {conflict:true};
    const collision=store.db.prepare('SELECT * FROM focused_requests WHERE scope=? AND request_id=?').get(scope,id);
    if(collision){const answer=collision.fingerprint!==fingerprint?packet(row.trip_id,row.revision,'focused_conflict','同一请求编号不能对应不同查询，请重新发送。',{retryable:true}):collision.trip_id!==row.trip_id?packet(collision.trip_id,row.revision,'focused_stale','旧查询所属行程已更新，请重新发起。',{retryable:true}):collision.result?JSON.parse(collision.result):packet(collision.trip_id,row.revision,'focused_in_progress','这次查询仍在进行中，请稍后重试同一请求。',{retryable:true});return {answer,tripId:collision.trip_id,revision:row.revision};}
    const f={version:1,requestId:id,jobId,tripId:row.trip_id,baseRunId,intent:detected.intent,conditions,sources,status:wantsCity?'waiting_city':'running',startedAt,results:[],...(expectedBinding?{compoundBinding:clone(expectedBinding)}:{}),...(shortCity?{resumedFromRequestId:pending.requestId}:{})};
    row.state.focusedSearch=f;const revision=store.save(scope,row.state,row.revision);
    store.append(scope,'user','独立资源查询：'+(detected.intent==='dining_search'?'餐饮':detected.intent==='lodging_search'?'住宿':'餐饮和住宿')+'\n'+conditionLines(conditions,sources).join('\n'),'focused-u:'+digest(id));
    let answer=null;
    if(wantsCity){const reply=['独立资源查询条件已保留。',...conditionLines(conditions,sources),conditions.cities?.length?'请先选一座城市查询，直接回复城市名。':'你想查询哪座城市？直接回复城市名即可。'].join('\n');answer=packet(row.trip_id,revision,'focused_missing_city',reply,{focusedSearch:{intent:detected.intent,conditions,sources,status:'waiting_city'}});store.append(scope,'assistant',reply,'focused-a:'+digest(id));}
    store.db.prepare('INSERT INTO focused_requests VALUES(?,?,?,?,?,?,?,?,?,?)').run(scope,id,fingerprint,row.trip_id,baseRunId,jobId,wantsCity?'waiting_city':'running',answer?JSON.stringify(answer):null,startedAt,startedAt);
    return {answer,tripId:row.trip_id,revision};
  });
  if(reserve.conflict)return packet(current.trip_id,current.revision,'focused_conflict','查询开始前行程已改变，请从当前行程重新发送。',{retryable:true});
  if(reserve.answer)return reserve.answer;
  const queries=queriesFor(detected.intent,conditions),results=await lookup(queries,search,timeoutMs);
  return store.tx(()=>{
    const row=store.load(scope),f=row.state.focusedSearch;
    const changedTrip=row.trip_id!==reserve.tripId,changedRun=(row.state.run?.id||null)!==baseRunId,changedQuery=f?.requestId!==id||f?.jobId!==jobId;
    if(changedTrip||changedRun||changedQuery||!bindingMatches(row,expectedBinding)){
      const status=changedTrip?'focused_stale':'focused_conflict',answer=packet(reserve.tripId,row.revision,status,'查询期间已有新的行程或资源请求，旧结果未写入当前行程。请重新发送需要的查询。',{retryable:true});
      store.db.prepare('UPDATE focused_requests SET status=?,result=?,updated=? WHERE scope=? AND request_id=? AND job_id=?').run('superseded',JSON.stringify(answer),Date.now(),scope,id,jobId);return answer;
    }
    const success=results.some(r=>r.ok),all=results.every(r=>r.ok),reply=render(conditions,sources,results),status=all?'focused_ready':success?'focused_partial':'focused_lookup_failed';
    f.status=all?'completed':success?'partial':'failed';f.completedAt=Date.now();f.results=results;
    const revision=store.save(scope,row.state,row.revision),answer=packet(reserve.tripId,revision,status,reply,{focusedSearch:{intent:detected.intent,conditions,sources,status:f.status,results},links:[...new Set(results.flatMap(r=>r.links))],...(success?{}:{retryable:true})});
    store.append(scope,'assistant',reply,'focused-a:'+digest(id));store.db.prepare('UPDATE focused_requests SET status=?,result=?,updated=? WHERE scope=? AND request_id=? AND job_id=?').run(f.status,JSON.stringify(answer),Date.now(),scope,id,jobId);return answer;
  });
}
module.exports={runFocusedSearch};
