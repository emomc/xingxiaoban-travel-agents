'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { createHash, timingSafeEqual, randomUUID } = require('node:crypto');
const { Store, ROLES, ApiError } = require('./core.cjs');
const {diagnostic:resultDiagnostic}=require('./model-result.cjs');
const {resourcePlan,executeQueries,pendingQueries}=require('./resource-queries.cjs');
const {annotateResourceReceipt}=require('./resource-business-evidence.cjs');
const {runFocusedSearch}=require('./focused-flow.cjs');
const {runFocusedContinuation}=require('./compound-resource.cjs');
const {runNativeExport}=require('./export-flow.cjs');
const {ConversationUnderstanding}=require('./conversation-understanding.cjs');
const {runWeather}=require('./weather-service.cjs');
const {projectWeather}=require('./weather-evidence.cjs');
const {workflowInteractionOptions,workflowInteractionMode}=require('./workflow-interaction.cjs');

const PORT = Number(process.env.PORT || 3220);
const SECRET = process.env.MCP_ACCESS_TOKEN || '';
const BRIDGE_KEY = process.env.BRIDGE_KEY || '';
const UNIT = process.env.EMC_UNIT_ID || '353067';
const DATA = process.env.EMC_AGENTS_DATA || '/var/lib/emc-agents';
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
const store = new Store(path.join(DATA, 'conversations.sqlite'), SECRET);
const conversationUnderstanding=new ConversationUnderstanding(store);
store.runtimeAdaptiveRoutes=true;
const runtime=require('./runtime-support.cjs'),resourceCache=new runtime.ResourceCache(store);
const mapRouter=new (require('./osm-routing.cjs').OsmRouting)({db:store.db,settings:require('./osm-routing.cjs').config(process.env)});
const requireSdk = createRequire(process.env.EMC_SDK_PACKAGE || '/opt/emc-site/package.json');
const { McpServer, createMcpHandler } = requireSdk('@modelcontextprotocol/server');
const { z } = requireSdk('zod/v4');
const VERSION = '0.18.22';

// A public API request cannot grant provider usage rights or supply a key.
// Missing/invalid explicit server configuration keeps weather pending and sends
// no provider request. Automatic role-07 requests additionally require a
// separate explicit opt-in; stored authorized results can always be projected.
function weatherUsageFromEnvironment(env) {
  if(env.EMC_WEATHER_LICENSE_ACKNOWLEDGED!=='true')return undefined;
  if(env.EMC_WEATHER_USAGE_MODE==='noncommercial_education')return {mode:'noncommercial_education',licenseAcknowledged:true};
  const key=env.EMC_WEATHER_API_KEY;
  if(env.EMC_WEATHER_USAGE_MODE==='commercial_customer'&&typeof key==='string'&&key.length>=8&&key.length<=512&&!/\s/.test(key))return {mode:'commercial_customer',licenseAcknowledged:true,apiKey:key};
  return undefined;
}
const WEATHER_USAGE=weatherUsageFromEnvironment(process.env);
const WEATHER_TIMEOUT=Number.isInteger(Number(process.env.EMC_WEATHER_TIMEOUT_MS))&&Number(process.env.EMC_WEATHER_TIMEOUT_MS)>0?Math.min(Number(process.env.EMC_WEATHER_TIMEOUT_MS),15000):8000;
const WEATHER_BATCH_TIMEOUT=Number.isInteger(Number(process.env.EMC_WEATHER_BATCH_TIMEOUT_MS))&&Number(process.env.EMC_WEATHER_BATCH_TIMEOUT_MS)>0?Math.min(Number(process.env.EMC_WEATHER_BATCH_TIMEOUT_MS),45000):45000;
const WEATHER_AUTO_REVIEW=process.env.EMC_WEATHER_AUTO_REVIEW==='true'&&Boolean(WEATHER_USAGE);

function equal(a, b) {
  if (typeof a !== 'string' || !b) return false;
  const left = createHash('sha256').update(a).digest(), right = createHash('sha256').update(b).digest();
  return timingSafeEqual(left, right);
}
function authorized(req) {
  const value = String(req.headers.authorization || '');
  const match = /^Bearer\s+(\S+)$/i.exec(value);
  return Boolean(match && equal(match[1], SECRET)) || equal(String(req.headers['x-bridge-key'] || ''), BRIDGE_KEY);
}
function send(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 262144) throw new ApiError('BODY_TOO_LARGE', '请求超过256KB。', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function parseBody(raw, contentType) {
  if (!raw.length) return {};
  const s = raw.toString('utf8');
  let body;
  try { body = /application\/x-www-form-urlencoded/i.test(contentType) ? Object.fromEntries(new URLSearchParams(s)) : JSON.parse(s); }
  catch { throw new ApiError('BODY_JSON_INVALID', '请求不是合法JSON。'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('BODY_INVALID', '请求必须是对象。');
  if (typeof body.payload === 'string') {
    try { const parsed = JSON.parse(body.payload); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = {...body, ...parsed}; }
    catch { throw new ApiError('PAYLOAD_JSON_INVALID', 'payload不是合法JSON。'); }
  }
  return body;
}
function identity(input) {
  const id = { tenantId: String(input.tenantId || ''), actorId: String(input.actorId || ''), conversationId: String(input.conversationId || '') };
  if (id.tenantId !== UNIT) throw new ApiError('UNIT_DENIED', '单位范围不匹配。', 403);
  return id;
}
function contextScope(input) { return store.authorize(identity(input), input.scopeToken); }
function keepAlivePacket(input){
  // A private workflow heartbeat is a read, never a synthetic user turn.
  // Do not open a session or discover a trip from any other identity scope.
  const scope=store.scope(identity(input));
  if(typeof input.tripId!=='string'||!input.tripId.trim()||input.tripId.length>200)throw new ApiError('STALE_TRIP','缺少当前行程绑定，请从当前行程继续。',409);
  let row;try{row=store.load(scope);}catch(error){if(error.code==='TRIP_NOT_FOUND')throw new ApiError('STALE_TRIP','本次等待已不属于当前行程，请从当前行程继续。',409);throw error;}
  if(row.trip_id!==input.tripId)throw new ApiError('STALE_TRIP','本次等待已不属于当前行程，请从当前行程继续。',409);
  const closed=row.state.lifecycle==='closed';
  return store.envelope(scope,{ok:true,done:true,finished:closed,status:closed?'closed':'needs_input',awaitingUser:!closed,replyText:closed?'本次研学规划已结束。需要继续时可重新开始规划。':'行程条件仍在保留。你可以继续回答上一条问题，或补充、修改条件。',exportKind:'none',links:[]});
}
async function resumePacket(scope,key){
  const row=store.load(scope);
  const evidence=require('./feasibility-evidence.cjs'),checking=row.state.feasibility?.signature===evidence.signature(row.state)?row.state.feasibility.running:null;
  if(checking){const service=require('./feasibility-service.cjs');if(service.active(store,scope,checking.kind))return store.runtimeStatus(scope);await service.run({store,scope,kind:checking.kind,router:mapRouter,search:(q,city,opts)=>travelSearch(q,city,undefined,{...opts,cacheBinding:{scope,tripId:row.trip_id}})});return require('./trip-todos.cjs').open(store,scope);}
  const dialogue=store.db.prepare("SELECT * FROM dialogue_tasks WHERE scope=? AND trip_id=? AND status='pending' ORDER BY created DESC LIMIT 1").get(scope,row.trip_id);
  return dialogue?{...conversationUnderstanding.packet(dialogue),resumed:true}:store.resumeCurrent(scope,key);
}
function weatherOperation(input,scope){
  return runWeather({store,scope,requestId:input.requestId,tripId:input.tripId,stopId:input.stopId,allStops:input.allStops===true,city:input.city,startDate:input.startDate,endDate:input.endDate,locationId:input.locationId,usage:WEATHER_USAGE,timeoutMs:WEATHER_TIMEOUT,batchTimeoutMs:WEATHER_BATCH_TIMEOUT});
}
function resourceTaskPlan(taskContext){
  const task=store.resourceTask(taskContext),row=store.load(task.scope),input=JSON.parse(task.input);
  return {task,row,input,plan:resourcePlan(task.role,row.state,{...input,resourceContext:{tripId:row.trip_id,conditionRevision:task.condition_revision}})};
}

const journeyResourceInflight=new Map();
async function travelSearch(query,city,taskContext,options={}){
  if(!taskContext)return travelSearchOnce(query,city,taskContext,options);
  const scoped=resourceTaskPlan(taskContext);
  if(!scoped.input.journeyTask)return travelSearchOnce(query,city,taskContext,options);
  const bound=scoped.plan.queries.find(q=>q.query===String(query).trim()&&q.city===String(city).trim());
  if(!bound)throw new ApiError('TASK_QUERY_SCOPE_DENIED','多城任务只能执行本任务已绑定的城市、日期和交通腿查询。',403);
  const sameTarget=target=>JSON.stringify(target)===JSON.stringify(bound.resourceTarget);
  const previous=store.taskEvidence(taskContext).find(e=>e.query===bound.query&&sameTarget(e.resourceTarget));
  if(previous)return previous;
  const key=JSON.stringify([scoped.task.task_id,bound.query,bound.resourceTarget]);
  if(journeyResourceInflight.has(key))return journeyResourceInflight.get(key);
  const work=travelSearchOnce(bound.query,bound.city,taskContext,{...options,queryKind:bound.kind}).catch(error=>{
    // A failed attempt also consumes this task's query. Model-format retries
    // reuse the failure receipt; a new explicit task may query again.
    if(['STALE_TASK','TASK_CONTEXT_EXPIRED','TASK_CONTEXT_INVALID'].includes(error?.code))throw error;
    store.resourceTask(taskContext);
    const recorded=store.taskEvidence(taskContext).find(e=>e.query===bound.query&&sameTarget(e.resourceTarget));
    if(recorded)return recorded;
    const failed={ok:false,status:'error',code:typeof error?.code==='string'&&/^[A-Z0-9_]{1,80}$/.test(error.code)?error.code:'RESOURCE_LOOKUP_FAILED',query:bound.query,city:bound.city,queryKind:bound.kind,resourceTarget:{...bound.resourceTarget},provider:'EMC旅行聚合服务（美团酒旅CLI）',queriedAt:new Date().toISOString(),sourceType:'provider_response',links:[],directProviderConnectionVerified:false,groupInventoryConfirmed:false,bookingActionsPerformed:false};
    failed.receiptId=store.resourceReceipt(taskContext,bound.query,failed);return failed;
  }).finally(()=>journeyResourceInflight.delete(key));
  journeyResourceInflight.set(key,work);return work;
}
async function travelSearchOnce(query,city,taskContext,options={}){
  if(!taskContext&&!options.cacheBinding)return travelSearchUncached(query,city,undefined,options);
  const scoped=taskContext?resourceTaskPlan(taskContext):null,bound=scoped?.plan.queries.find(q=>q.query===query.trim()&&q.city===city.trim());
  if(scoped&&!bound)throw new ApiError('TASK_QUERY_SCOPE_DENIED','查询必须对应当前任务的城市与条件。',403);
  const prior=taskContext&&store.taskEvidence(taskContext).find(x=>x.query===query.trim()&&(!bound.resourceTarget||JSON.stringify(x.resourceTarget)===JSON.stringify(bound.resourceTarget)));if(prior)return prior;
  const binding=scoped?{scope:scoped.task.scope,tripId:scoped.row.trip_id,query:bound.query,city:bound.city,kind:bound.kind,target:bound.resourceTarget||null}:{...options.cacheBinding,query,city,kind:options.queryKind};
  if(scoped)runtime.note(store,scoped.task.task_id,'resources');
  const output=await resourceCache.load(binding,()=>travelSearchUncached(query,city,undefined,{...options,queryKind:bound?.kind||options.queryKind}),{force:scoped?.task.request_key?.startsWith('todo-query:')===true});
  if(taskContext){store.resourceTask(taskContext);if(bound.resourceTarget)output.resourceTarget={...bound.resourceTarget};output.receiptId=store.resourceReceipt(taskContext,query,output);}
  return output;
}
async function travelSearchUncached(query, city, taskContext, options={}) {
  if (typeof query !== 'string' || !query.trim() || query.length > 200) throw new ApiError('QUERY_INVALID', 'query必填且不能超过200字。');
  if (typeof city !== 'string' || city.length > 40) throw new ApiError('CITY_INVALID', '城市名不能超过40字。');
  const scoped=taskContext?resourceTaskPlan(taskContext):null;
  const boundQuery=scoped?.input.journeyTask?scoped.plan.queries.find(q=>q.query===query.trim()&&q.city===city.trim()):null;
  if(scoped?.input.journeyTask&&!boundQuery)throw new ApiError('TASK_QUERY_SCOPE_DENIED','多城任务只能执行本任务已绑定的城市、日期和交通腿查询。',403);
  const target = new URL('http://127.0.0.1:3210/api/meituan');
  target.searchParams.set('query', query.trim()); target.searchParams.set('city', city.trim()); target.searchParams.set('origin', query.trim());
  const started = Date.now();
  const timeout=AbortSignal.timeout(Math.max(1,Math.min(Number(options.timeoutMs)||45000,45000)));
  const signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout;
  const response = await fetch(target, { headers: { 'x-bridge-key': BRIDGE_KEY }, signal, redirect: 'error' });
  const bytes = Number(response.headers.get('content-length') || 0);
  if (bytes > 1024 * 1024) throw new ApiError('UPSTREAM_TOO_LARGE', '上游回包过大。', 502);
  const chunks = []; let length = 0;
  for await (const chunk of response.body) { length += chunk.length; if (length > 1024 * 1024) throw new ApiError('UPSTREAM_TOO_LARGE', '上游回包过大。', 502); chunks.push(chunk); }
  let result;
  try { result = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new ApiError('UPSTREAM_JSON_INVALID', '旅行服务回包无法解析。', 502); }
  const links = Array.isArray(result.links) ? result.links.filter(x => typeof x === 'string' && /^https?:\/\//i.test(x)).slice(0, 30) : [];
  if(signal.aborted)throw new ApiError('RESOURCE_LOOKUP_TIMEOUT','资源查询超过本次任务时限，迟到结果未写入。',504);
  if(boundQuery){const current=resourceTaskPlan(taskContext),matching=current.plan.queries.find(q=>q.query===query.trim()&&q.city===city.trim());if(!matching||JSON.stringify(matching.resourceTarget)!==JSON.stringify(boundQuery.resourceTarget))throw new ApiError('STALE_TASK','当前多城资源目标已变化，旧回包未写入。',409);}
  const output = annotateResourceReceipt({ ok: result.ok === true, status: result.status || 'error', code: result.code || null, message: result.message || '', query, city, queryKind:boundQuery?.kind||options.queryKind||'user_query', ...(boundQuery?{resourceTarget:{...boundQuery.resourceTarget}}:{}), provider: 'EMC旅行聚合服务（美团酒旅CLI）', queriedAt: new Date().toISOString(), elapsed_ms: Date.now() - started, upstream_elapsed_ms: result.elapsed_ms, cached: result.cached === true, cacheAgeMs:Number.isFinite(result.cache_age_ms)?result.cache_age_ms:null, providerAsOf:null, summary: result.summary || '', markdown: result.markdown || '', links, sourceType: 'provider_response', directProviderConnectionVerified:false, groupInventoryConfirmed:false, bookingActionsPerformed: false },{httpStatus:response.status});
  if (taskContext) output.receiptId = store.resourceReceipt(taskContext, query, output);
  return output;
}

// The workflow model has no native MCP picker. Query the same read-only provider
// before resource-dependent model calls, then attach actual receipts to the task.
async function runBusinessBegin(caller,args){
  args.assertCurrent?.();
  const action=String(args.message||'').trim().replace(/[。！!]+$/,'');
  if(['核实转场','核实场馆日期'].includes(action)){const scope=store.scope(caller),row=store.load(scope);if(args.tripId&&args.tripId!==row.trip_id)throw new ApiError('STALE_TRIP','当前行程已更新。',409);await require('./feasibility-service.cjs').run({store,scope,kind:action==='核实转场'?'routes':'venues',router:mapRouter,search:(q,city,opts)=>travelSearch(q,city,undefined,{...opts,cacheBinding:{scope,tripId:row.trip_id}})});args.assertCurrent?.();return require('./trip-todos.cjs').open(store,scope);}
  if(action==='补查住宿餐饮报价'){const scope=store.scope(caller),row=store.load(scope);if(args.tripId&&args.tripId!==row.trip_id)throw new ApiError('STALE_TRIP','当前行程已更新。',409);require('./trip-todos.cjs').restore(row.state);row.state.awaiting=null;for(const id of ['06','07','08'])if(row.state.artifacts[id])row.state.artifacts[id].stale=true;store.save(scope,row.state,row.revision);return store.envelope(scope,store.prepare(scope,'06','todo-query:'+args.requestId));}
  let result=args.nativeExportEnabled===true?runNativeExport({store,identity:caller,message:args.message,entryMode:args.entryMode,tripId:args.tripId}):null;
  if(!result)result=await runFocusedSearch({store,identity:caller,message:args.message,requestId:args.requestId,entryMode:args.entryMode,tripId:args.tripId,search:(query,city,options)=>travelSearch(query,city,undefined,options)});
  args.assertCurrent?.();
  if(!result)result=store.begin(caller,args.message,args.requestId,{entryMode:args.entryMode,tripId:args.tripId,...(args.confirmedUnderstanding?{confirmedUnderstanding:args.confirmedUnderstanding}:{})});
  return result;
}
async function hydrateResources(packet) {
  if(!packet.done&&packet.roleId==='07'&&packet.taskStatus==='pending'){
    const task=store.resourceTask(store.resourceContext(packet.taskId));runtime.note(store,packet.taskId,'routes');
    const shouldMap=mapRouter.settings.enabled&&require('./feasibility-evidence.cjs').routeChecks(store.load(task.scope).state).some(x=>x.status==='pending');
    const checks=await Promise.allSettled([hydrateWeatherReview(packet),shouldMap?require('./feasibility-service.cjs').run({store,scope:task.scope,kind:'routes',router:mapRouter,taskId:packet.taskId,maxPairs:1}):Promise.resolve(null)]);
    if(checks[0].status==='rejected')throw checks[0].reason;packet=checks[0].value;if(checks[1].status==='rejected'&&['STALE_TASK','STALE_TRIP'].includes(checks[1].reason?.code))throw checks[1].reason;
  }
  if (packet.done || !['03','04','05','06','07'].includes(packet.roleId) || packet.taskStatus !== 'pending') return packet;
  const context=store.resourceContext(packet.taskId),scoped=resourceTaskPlan(context),state=scoped.row.state,plan=scoped.plan;
  if(!plan.queries.length)return {...packet,prompt:packet.prompt+'\n资源查询说明：'+plan.notes.join('\n')};
  let evidence = store.taskEvidence(context);
  const missing=pendingQueries(plan.queries,evidence);
  if (missing.length) {
    const results=await executeQueries(missing,(q,options)=>travelSearch(q.query,q.city,context,{...options,queryKind:q.kind}));
    evidence.push(...results.map(({query,result,errorCode})=>{
      if(result)return result;
      const recorded=store.taskEvidence(context).find(e=>e.query===query.query&&JSON.stringify(e.resourceTarget||null)===JSON.stringify(query.resourceTarget||null));
      if(recorded)return recorded;
      const failed={ok:false,status:'error',code:errorCode,query:query.query,city:query.city,queryKind:query.kind,...(query.resourceTarget?{resourceTarget:{...query.resourceTarget}}:{}),provider:'EMC旅行聚合服务（美团酒旅CLI）',queriedAt:new Date().toISOString(),sourceType:'provider_response',links:[],directProviderConnectionVerified:false,groupInventoryConfirmed:false,bookingActionsPerformed:false};
      failed.receiptId=store.resourceReceipt(context,query.query,failed);return failed;
    }));
  }
  store.resourceTask(context);runtime.note(store,packet.taskId,'model');
  const materials = evidence.map(e=>{const business=annotateResourceReceipt(e);return {ok:e.ok,status:e.status,code:e.code,...Object.fromEntries(['semanticsVersion','upstreamHttpStatus','httpAvailable','providerReportedSuccess','businessStatus','usableEvidence','businessReason','priceEvidenceStatus'].map(key=>[key,business[key]])),receiptId:e.receiptId,queriedAt:e.queriedAt,cached:e.cached===true,cacheAgeMs:e.cacheAgeMs??null,providerAsOf:null,sourceType:e.sourceType,queryKind:e.queryKind||'legacy_query',...(e.resourceTarget?{resourceTarget:e.resourceTarget}:{}),query:e.query,summary:String(e.summary||'').slice(0,800),markdown:String(e.markdown||'').slice(0,5000),links:e.links||[],directProviderConnectionVerified:false,groupInventoryConfirmed:false,bookingActionsPerformed:false};});
  const journeyInstruction=scoped.input.journeyTask?.kind==='transport_leg'?'\n本次是journeyTask绑定的单腿交通，替代默认单城往返schema：data.options最多3项扁平对象{name,train,from,to,depart,arrive,price,link}，不得嵌outbound/return，不得拼其他腿。原文未明确到达日期就不填；报价单位、适用日期和团体余量缺失保留未知。':scoped.input.journeyTask?'\n本次只处理journeyTask.target城市及stopId，不把全局目的地或其他站已选场馆、票价和链接混入。':'';
  const verification=packet.roleId==='07'?require('./feasibility-evidence.cjs').venueChecks(store.load(scoped.task.scope).state,evidence):null;
  return {...packet,resourceMetrics:{queries:plan.queries.length,reused:evidence.filter(x=>x.reusedAcrossTasks).length},prompt:packet.prompt+(verification?'\n按实际日期核对的场馆规则参考（不是预约确认）：'+JSON.stringify(verification):'')+journeyInstruction+'\n资源查询边界：'+plan.notes.join('\n')+'\n总控已执行的EMC真实只读资源查询回包：\n'+JSON.stringify(materials)+'\nHTTP成功或ok=true不等于业务有结果；businessStatus为unsupported、empty、information_only或usableEvidence=false时，不能据此生成班次、包车、接驳或费用候选，保留真实缺项。returned只表示存在业务正文；priceEvidenceStatus=requires_entry_verification仍须同条核验价格、计费单位、适用日期及原始链接；not_present的场馆介绍可参考，不能补出价格。导航、估算和起价不能冒充真实报价。以上是聚合供应方回包，不代表已直连铁路/航司、指定日期可订或团体余量及预约已确认。queriedAt只是本次查询时间，不是票价有效时间；缓存和无明确有效期的价格仍为参考。仅使用可用业务正文中的具体数据和对应原始链接，不可用时写待核实。住宿房型、房间数、入住退房及餐次数未明确时，不能擅自换算全团总价。'};
}

async function hydrateWeatherReview(packet){
  const context=store.resourceContext(packet.taskId),initialTask=store.resourceTask(context),initial=store.load(initialTask.scope);
  if(initialTask.role!=='07'||packet.tripId&&packet.tripId!==initial.trip_id)throw new ApiError('STALE_TASK','天气复核任务所属行程已更新。',409);
  const tripId=initial.trip_id,runId=initialTask.run_id,conditionRevision=initialTask.condition_revision;
  const prior=projectWeather(initial.state,{tripId});
  // No implicit license. Keep a genuine pending-location choice for the user
  // instead of replacing its candidate IDs by an automatic repeat query.
  if(WEATHER_AUTO_REVIEW&&['pending','partial'].includes(prior.evidenceStatus)&&['not_queried','stale_weather','weather_unavailable','usage_configuration_required','journey_weather_incomplete'].includes(prior.reason)){
    await runWeather({store,scope:initialTask.scope,tripId,requestId:'review-weather:'+initialTask.task_id,allStops:prior.mode==='journey',reuseExisting:prior.mode==='journey',usage:WEATHER_USAGE,timeoutMs:WEATHER_TIMEOUT,batchTimeoutMs:WEATHER_BATCH_TIMEOUT});
  }
  return store.tx(()=>{
    const task=store.db.prepare('SELECT * FROM tasks WHERE task_id=?').get(initialTask.task_id),row=store.load(initialTask.scope);
    if(!task||task.role!=='07'||task.status!=='pending'||task.run_id!==runId||row.state.run?.id!==runId||task.condition_revision!==conditionRevision||row.state.conditionRevision!==conditionRevision||row.trip_id!==tripId)throw new ApiError('STALE_TASK','行程或复核任务已更新，旧天气未注入。',409);
    const weather=projectWeather(row.state,{tripId}),fingerprint=createHash('sha256').update(JSON.stringify(weather)).digest('hex');
    const receipts=store.db.prepare('SELECT receipt_id,payload FROM evidence WHERE task_id=?').all(task.task_id);
    const existing=receipts.find(receipt=>{try{const value=JSON.parse(receipt.payload);return value.queryKind==='weather_review'&&value.evidenceFingerprint===fingerprint;}catch{return false;}});
    const receiptId=existing?.receipt_id||randomUUID();
    if(!existing){
      const receipt={ok:['available','partial'].includes(weather.evidenceStatus),status:weather.evidenceStatus,queryKind:'weather_review',provider:'Open-Meteo',sourceType:'weather_model_forecast',collectedFrom:'authorized_current_trip_weather_state',queriedAt:weather.queriedAt,weather,evidenceFingerprint:fingerprint,links:weather.sources.map(source=>source.url),bookingActionsPerformed:false};
      store.db.prepare('INSERT INTO evidence VALUES(?,?,?,?,?,?)').run(receiptId,task.scope,task.task_id,'当前目的地活动天气状态及已有模式预报',JSON.stringify(receipt),Date.now());
    }
    const input=JSON.parse(task.input);input.weather={...weather,receiptId};
    const serialized=JSON.stringify(input);
    if(serialized!==task.input){const updated=store.db.prepare("UPDATE tasks SET input=? WHERE task_id=? AND status='pending' AND run_id=? AND condition_revision=?").run(serialized,task.task_id,runId,conditionRevision);if(updated.changes!==1)throw new ApiError('STALE_TASK','复核任务已更新，旧天气未注入。',409);task.input=serialized;}
    const refreshed=store.envelope(task.scope,store.taskPacket(task,row.state));
    return {...refreshed,prompt:refreshed.prompt+'\n天气证据边界：weather仅来自当前授权会话的服务端天气状态。available仅表示模式预报数据覆盖，不等于天气安全或可行性通过；pending/partial、未覆盖日期、缺失变量和officialAlerts.not_queried必须保留为待核实。receiptId记录状态读取，不代表本任务实际发起了供应方请求。'};
  });
}

function createMcpServer() {
  const server = new McpServer({ name: 'emc-agents', version: VERSION }, { instructions: '行小伴总控联动服务。真实专业模型由平台模型节点执行；本服务负责会话隔离、派发任务、接收回包和真实资源查询，不把准备任务当作已执行模型。上下文只能来自当前任务流绑定的用户和会话。只读旅行查询，不购票预约。scopeToken和taskContext不得展示给访客。' });
  const result = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
  const handle = fn => async args => {
    try { return result(await fn(args)); }
    catch (error) { return { ...result({ ok: false, code: error.code || 'SERVICE_ERROR', message: error instanceof ApiError ? error.message : '服务暂时不可用。' }), isError: true }; }
  };
  server.registerTool('emc_agent_capabilities', { title: '查看八角色能力', description: '列出真实模型任务的职责、依赖、暂停及恢复协议；这里只返回能力，不执行或模拟模型。', inputSchema: {} }, handle(async () => ({version:VERSION,roles:ROLES.map(({id,name,dependencies,instruction})=>({id,name,dependencies,instruction})),execution:'chaoxing_model_node',independentAgentApiConfigured:false,sharedState:{scope:'trusted_user_and_conversation',currentTripHistory:true,fullHistoryStored:true},control:{roleStatuses:['ready','draft','needs_input','blocked'],pauseForMissingInput:true,longItineraries:'validated_daily_batches_with_resume',viewWithoutModel:['requirements','itinerary_day_range']},resources:{connector:'EMC聚合旅行桥接',evidence:'provider_response_with_receipt',directProviderConnectionsAudited:false,bookingActionsPerformed:false}})));
  server.registerTool('emc_travel_search', { title: '查询真实景点交通住宿资源', description: '通过已部署EMC旅行服务只读查询，保留业务正文和供应方原始跳转链接。HTTP成功或ok=true不代表业务有结果；必须查看businessStatus/usableEvidence，unsupported或empty不能生成候选。returned正文仍不等于已核验价格、余量或预约；导航链接不是交通报价。传入任务包中的taskContext可归入本次角色，不能伪造授权。', inputSchema: { query: z.string().trim().min(1).max(200), city: z.string().max(40).default(''), taskContext: z.string().max(1500).optional() } }, handle(({query,city,taskContext})=>travelSearch(query,city,taskContext)));
  const scopeSchema = { tenantId: z.string().max(256), actorId: z.string().max(256), conversationId: z.string().max(256), scopeToken: z.string().max(1500) };
  server.registerTool('emc_trip_progress',{title:'查看本次规划进度',description:'仅读取当前授权会话的实际任务阶段和已保存天数，不伪报模型仍在思考。',inputSchema:scopeSchema},handle(async args=>store.runtimeStatus(contextScope(args))));
  server.registerTool('emc_trip_resume',{title:'恢复当前规划步骤',description:'复用当前待处理任务或重发原问题，保留用户选择；不是新建行程。',inputSchema:{...scopeSchema,requestId:z.string().min(1).max(200)}},handle(async args=>hydrateResources(await resumePacket(contextScope(args),args.requestId))));
  server.registerTool('emc_trip_todos',{title:'查看行程待处理清单',description:'列出当前行程尚需处理的选馆、转场、开放预约及费用缺口，保留当前步骤以便返回。',inputSchema:scopeSchema},handle(async args=>require('./trip-todos.cjs').open(store,contextScope(args))));
  server.registerTool('emc_trip_read', { title: '读取当前会话行程单', description: '只读取当前会话已授权行程，不按用户最新一条回退，不跨会话查找。身份字段必须由可信平台系统变量绑定，不能从用户正文提取。', inputSchema: scopeSchema }, handle(async args=>store.snapshot(contextScope(args))));
  server.registerTool('emc_trip_history', { title: '读取当前会话服务交互记录', description: '按序读取本会话的用户消息与总控返回文本；这是服务端记录，不声称确认客户端已显示。', inputSchema: {...scopeSchema,afterSeq:z.number().int().nonnegative().default(0)} }, handle(async args=>store.history(contextScope(args),args.afterSeq)));
  server.registerTool('emc_trip_export', { title: '生成当前行程打印版或CSV', description: '仅生成本会话已授权当前行程的HTML或CSV内容；不创建公开分享地址，不伪称Word或Excel文件。由客户端保存返回的filename/content。',inputSchema:{...scopeSchema,format:z.enum(['html','csv']).default('html')}},handle(async args=>store.exportDocument(contextScope(args),args.format)));
  server.registerTool('emc_trip_weather', {title:'查询当前行程逐站活动天气',description:'仅查询本会话已确认城市及canonical活动日期。多城用stopId查询某站或allStops=true逐站查询，最多两站并行；不复制首站代表全程。同名地点保留本站真实候选，用户提供stopId和locationId续查。身份和scopeToken必须绑定可信平台变量。服务端须显式配置来源用途许可；调用参数不能授权用途或传API密钥。缺失预报和气象部门官方预警均保持待核实。',inputSchema:{...scopeSchema,requestId:z.string().min(1).max(200),tripId:z.string().max(200).optional(),stopId:z.string().max(160).optional(),allStops:z.boolean().optional(),city:z.string().max(80).optional(),startDate:z.string().max(10).optional(),endDate:z.string().max(10).optional(),locationId:z.number().int().positive().optional()}},handle(async args=>weatherOperation(args,contextScope(args))));
  return server;
}
const mcpHandler = createMcpHandler(createMcpServer, { legacy: 'stateless', maxRequestBodySize: 262144 });

const schema = {
  openapi: '3.0.3', info: { title: 'EMC行小伴联动服务', version: VERSION }, servers: [{url:'https://www.emomc.cn'}],
  paths: { '/api/agents/run': { post: { summary:'总控任务派发、角色回传和会话读取', security:[{bearerAuth:[]}], requestBody:{required:true,content:{'application/json':{schema:{type:'object',required:['op','tenantId','actorId','conversationId'],properties:{op:{type:'string',enum:['begin','complete','read','history']},tenantId:{type:'string'},actorId:{type:'string'},conversationId:{type:'string'},scopeToken:{type:'string'},userMessage:{type:'string'},requestId:{type:'string'},taskId:{type:'string'},modelOutput:{type:'string'}}}}}},responses:{'200':{description:'任务包或总控回复'},'401':{description:'没有服务授权'},'403':{description:'会话不匹配'},'409':{description:'旧任务或版本冲突'}} } }, '/api/agents/travel':{post:{summary:'真实旅行资源只读查询',security:[{bearerAuth:[]}],responses:{'200':{description:'真实上游回包，保留markdown和links'}}}} },
  components:{securitySchemes:{bearerAuth:{type:'http',scheme:'bearer'}}},
};
Object.assign(schema.paths['/api/agents/run'].post.requestBody.content['application/json'].schema.properties,{
  entryMode:{type:'string',enum:['start','continue','auto'],description:'start开始、continue续办，auto由控制器判定；continue必须绑定当前任务包tripId，不由访客文本构造。'},
  tripId:{type:'string',maxLength:200,description:'continue必须传当前任务包的tripId；携带该值要求当前已存在同一授权行程，不能从用户文本提取或跨会话复用。'},
  nativeExportEnabled:{type:'boolean',description:'仅true才启用平台原生附件导出准备分支；由已配置原生导出插件的任务流绑定，不代表已生成文件。'},
  afterSeq:{type:'integer',minimum:0,default:0,description:'history仅返回该序号之后的当前会话服务交互记录。'},
  payload:{type:'string',description:'平台插件可用JSON文本包裹上述字段；该形式响应仅含packetJson字符串。'},
  format:{type:'string',enum:['html','csv'],description:'export操作返回受保护的文档内容，不建立公开链接。'},
  city:{type:'string',maxLength:80,description:'weather可选，只允许当前确认目的地或其已确认地理候选，不会修改主目的地。'},
  startDate:{type:'string',format:'date',description:'weather可选，仅当前canonical活动日期内的明确起日。'},
  endDate:{type:'string',format:'date',description:'weather可选，仅当前canonical活动日期内的明确止日。'},
  locationId:{type:'integer',minimum:1,description:'weather可选，只能选择本次已保存真实地理候选的地点ID。'},
  stopId:{type:'string',maxLength:160,description:'weather多城时选择当前已确认站点ID，不接受外部任意城市覆盖。'},
  allStops:{type:'boolean',description:'weather设true按各站明确活动日期查询全程，最多两站并行；不能同时提供单站城市、日期或候选ID。'},
});
schema.paths['/api/agents/run'].post.requestBody.content['application/json'].schema.properties.op.enum.push('export','weather','progress','resume','todos');
const runRequestSchema=schema.paths['/api/agents/run'].post.requestBody.content['application/json'].schema;
runRequestSchema.anyOf=[{required:runRequestSchema.required},{required:['payload']}];delete runRequestSchema.required;
const travelFields={query:{type:'string',minLength:1,maxLength:200,description:'非空的明确只读资源查询，不能超过200字。'},city:{type:'string',maxLength:40,default:''},taskContext:{type:'string',maxLength:1500,description:'可选，平台当前任务包绑定的资源授权；不是访客文本。'}};
schema.paths['/api/agents/travel'].post.requestBody={required:true,content:{'application/json':{schema:{type:'object',properties:{...travelFields,params:{type:'object',properties:travelFields,required:['query']},input:{type:'object',properties:travelFields,required:['query']},payload:{type:'string',description:'可选JSON文本包装，内容仍需query。'}},anyOf:[{required:['query']},{required:['params']},{required:['input']},{required:['payload']}]}}}};
schema.paths['/api/agents/travel'].get={summary:'与POST相同的真实旅行只读查询',security:[{bearerAuth:[]}],parameters:Object.entries(travelFields).map(([name,field])=>({name,in:'query',required:name==='query',schema:field})),responses:schema.paths['/api/agents/travel'].post.responses};

const server = http.createServer(async (req, res) => {
  const requestId = randomUUID();
  res.setHeader('X-Request-ID', requestId);
  try {
    const url = new URL(req.url, 'http://127.0.0.1:' + PORT);
    if (url.pathname === '/api/agents/health') return send(res, 200, { ok:true,service:'emc-agents',version:VERSION,storage:'sqlite',roles:8,modelExecution:'platform_model_nodes',independentAgentApiConfigured:false });
    if (url.pathname === '/api/agents/openapi.json') return send(res,200,schema);
    if (!authorized(req)) {
      console.error(JSON.stringify({event:'authorization_denied',requestId,path:url.pathname,bridgeHeaderPresent:Boolean(req.headers['x-bridge-key']),bridgeHeaderLength:String(req.headers['x-bridge-key']||'').length}));
      return send(res,401,{ok:false,code:'UNAUTHORIZED',message:'需要服务端授权。'});
    }
    const host = String(req.headers.host || '').toLowerCase();
    if (!['www.emomc.cn','emomc.cn','127.0.0.1:'+PORT,'localhost:'+PORT].includes(host)) return send(res,403,{ok:false,code:'HOST_DENIED'});
    const origin = req.headers.origin;
    if (origin && !['https://www.emomc.cn','https://emomc.cn','https://robot.chaoxing.com','https://n2026ai.openai.chaoxing.com'].includes(origin)) return send(res,403,{ok:false,code:'ORIGIN_DENIED'});
    const raw = await readBody(req);
    if (url.pathname === '/api/agents/mcp') {
      const headers = new Headers();
      for (const [key,val] of Object.entries(req.headers)) if (typeof val === 'string') headers.set(key,val);
      const request = new Request('https://www.emomc.cn'+url.pathname,{method:req.method,headers,...(!['GET','HEAD'].includes(req.method)?{body:raw}: {})});
      const response = await mcpHandler.fetch(request);
      res.writeHead(response.status,Object.fromEntries(response.headers));
      if (response.body) for await (const chunk of response.body) res.write(Buffer.from(chunk));
      return res.end();
    }
    if (url.pathname === '/api/agents/travel' && ['GET','POST'].includes(req.method)) {
      let body = req.method === 'GET' ? Object.fromEntries(url.searchParams) : parseBody(raw,req.headers['content-type']||'');
      for (const key of ['params','input']) if (body[key] && typeof body[key] === 'object') body={...body,...body[key]};
      return send(res,200,await travelSearch(body.query,body.city||'',body.taskContext));
    }
    if (url.pathname !== '/api/agents/run') return send(res,404,{ok:false,code:'NOT_FOUND'});
    if (req.method !== 'POST') return send(res,405,{ok:false,code:'POST_REQUIRED'});
    const body = parseBody(raw,req.headers['content-type']||'');
    let result;
    if(body.op==='keep_alive'&&typeof body.payload==='string')result=keepAlivePacket(body);
    else if (body.op === 'begin') {
      const caller=identity(body);
      const active=store.db.prepare('SELECT trip_id FROM sessions WHERE scope=?').get(store.scope(caller));
      const directResume=/^(?:继续当前步骤|重试失败步骤)[。！!\s]*$/.test(String(body.userMessage||''));
      if(directResume&&active&&body.tripId===active.trip_id)result=await resumePacket(store.scope(caller),body.requestId||randomUUID());
      else result=body.dialogueMode==='model_first'
        ?conversationUnderstanding.begin(caller,body.userMessage,body.requestId,{entryMode:body.entryMode,tripId:body.tripId,nativeExportEnabled:body.nativeExportEnabled})
        :await runBusinessBegin(caller,{message:body.userMessage,requestId:body.requestId,entryMode:body.entryMode,tripId:body.tripId,nativeExportEnabled:body.nativeExportEnabled});
    }
    else {
      const scope=contextScope(body);
      if (body.op === 'complete') {
        try { result=conversationUnderstanding.owns(body.taskId)
          ?await conversationUnderstanding.complete(scope,body.taskId,body.modelOutput,args=>runBusinessBegin(identity(body),args))
          :store.record(scope,body.taskId,body.modelOutput); }
        catch (error) {
          if (/^MODEL_(JSON|SCHEMA|STATUS)_INVALID$/.test(error.code||'')) result=store.retryTask(scope,body.taskId,error.message+' '+resultDiagnostic(body.modelOutput));
          else throw error;
        }
      }
      else if(body.op==='progress')result=store.runtimeStatus(scope);
      else if(body.op==='resume'){if(body.tripId&&body.tripId!==store.load(scope).trip_id)throw new ApiError('STALE_TRIP','恢复请求不属于当前行程。',409);result=await resumePacket(scope,body.requestId||randomUUID());}
      else if(body.op==='todos')result=require('./trip-todos.cjs').open(store,scope);
      else if (body.op === 'read') result=store.envelope(scope,{done:true,status:'snapshot'});
      else if (body.op === 'history') result={ok:true,...store.history(scope,Number(body.afterSeq)||0)};
      else if (body.op === 'export') result=store.exportDocument(scope,body.format||'html');
      else if (body.op === 'weather') result=await weatherOperation(body,scope);
      else throw new ApiError('OP_INVALID','操作只能为begin、complete、read、history、export、weather、progress、resume或todos。');
    }
    // A single string field is reliable in platform plugins whose schema editor
    // drops rapidly edited nested fields. Keep the ordinary API fields as well.
    if(['begin','complete'].includes(body.op)&&!result.conversationLayer)result=await runFocusedContinuation({store,identity:identity(body),packet:result,search:(query,city,options)=>travelSearch(query,city,undefined,options)});
    result = await hydrateResources(result);
    // Internal state can grow beyond the platform's string-field limit. The
    // workflow only needs this task and its authorization, not the entire DB
    // snapshot or duplicated provider receipts. The read API retains snapshots.
    // Platform loop variables may retain fields omitted by a later response.
    // Every packet explicitly clears the previous native-export branch; only
    // a real prepared export can override these defaults with its arguments.
    // End this platform execution when a reply is ready. This wire-only flag
    // never closes the stored trip or replaces its business `finished` value.
    const workflowPacket = {exportKind:'none',exportFormat:'',exportToFormat:'',exportWordContent:'',exportCsvContent:'',exportTitle:'',...result,...(workflowInteractionOptions(result).length?{status:'needs_input'}:{}),endTurn:result.done===true,interactionOptions:workflowInteractionOptions(result),interactionMode:workflowInteractionMode(result)};
    delete workflowPacket.tripStateJson;
    const packetJson = JSON.stringify(workflowPacket);
    if(typeof body.payload==='string')console.log(JSON.stringify({event:'workflow_packet',status:typeof workflowPacket.status==='string'&&/^[a-z_]{1,60}$/.test(workflowPacket.status)?workflowPacket.status:'unknown',done:workflowPacket.done===true,endTurn:workflowPacket.endTurn,finished:workflowPacket.finished===true,roleId:/^0[0-8]$/.test(workflowPacket.roleId||'')?workflowPacket.roleId:'',exportKind:['none','word','excel'].includes(workflowPacket.exportKind)?workflowPacket.exportKind:'none'}));
    return send(res,200,typeof body.payload === 'string' ? {packetJson} : {...result,packetJson});
  } catch (error) {
    const expected=error instanceof ApiError;
    // Do not log user messages, query strings, tokens, or external response bodies.
    console.error(JSON.stringify({event:'request_failed',requestId,code:error.code||'INTERNAL_ERROR',http:expected?error.http:500}));
    return send(res,expected?error.http:500,{ok:false,status:'error',code:error.code||'INTERNAL_ERROR',message:expected?error.message:'服务暂时不可用，请联系管理员并提供请求编号。',requestId});
  }
});
server.requestTimeout=90000; server.headersTimeout=15000;
server.listen(PORT,'127.0.0.1',()=>console.log(JSON.stringify({event:'started',service:'emc-agents',version:VERSION,port:PORT})));
process.on('SIGTERM',()=>server.close(()=>{store.db.close();process.exit(0);}));
