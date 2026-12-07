'use strict';
const {createHash}=require('node:crypto');
const LABEL={queued:'等待处理',resources:'查询资源资料',model:'等待平台模型回传',routes:'核对地图路线',venues:'核对场馆日期',complete:'本步骤已保存',failed:'本步骤需要重试'};
function init(store){store.db.exec(`CREATE TABLE IF NOT EXISTS task_progress(task_id TEXT PRIMARY KEY,phase TEXT NOT NULL,updated INTEGER NOT NULL,detail TEXT NOT NULL DEFAULT '');CREATE TABLE IF NOT EXISTS resource_cache(cache_key TEXT PRIMARY KEY,expires INTEGER NOT NULL,payload TEXT NOT NULL);CREATE INDEX IF NOT EXISTS resource_cache_expiry ON resource_cache(expires);`);}
function note(store,taskId,phase,detail=''){
 if(!Object.hasOwn(LABEL,phase))return;const task=store.db.prepare('SELECT scope,status,run_id,condition_revision FROM tasks WHERE task_id=?').get(taskId);if(!task)return;
 const current=store.load(task.scope);if(task.run_id!==current.state.run?.id||task.condition_revision!==current.state.conditionRevision)return;
 store.db.prepare('INSERT INTO task_progress VALUES(?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET phase=excluded.phase,updated=excluded.updated,detail=excluded.detail').run(taskId,phase,Date.now(),String(detail).slice(0,160));
}
function pending(store,scope){const row=store.load(scope);return store.db.prepare("SELECT * FROM tasks WHERE scope=? AND run_id=? AND condition_revision=? AND status='pending' ORDER BY ordinal DESC LIMIT 1").get(scope,row.state.run?.id||'',row.state.conditionRevision);}
function status(store,scope,{now=Date.now()}={}){
 const row=store.load(scope),s=row.state,task=pending(store,scope),phase=task&&store.db.prepare('SELECT * FROM task_progress WHERE task_id=?').get(task.task_id);
 const role=task?require('./core.cjs').ROLES.find(x=>x.id===task.role):null;
 const covered=s.routeProgress?.days?.length||s.artifacts?.['05']?.result?.data?.days?.length||0,total=Math.ceil(s.requirements?.tripDays||0);
 let dialogue=null;if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='dialogue_tasks'").get())dialogue=store.db.prepare("SELECT created,input FROM dialogue_tasks WHERE scope=? AND trip_id=? AND status='pending' ORDER BY created DESC LIMIT 1").get(scope,row.trip_id);
 // A progress query is itself interpreted first, but must not report that
 // observer request as unfinished travel work after the reply is delivered.
 if(dialogue){try{if(/^(?:查看进度|当前进度)[。！!\s]*$/.test(JSON.parse(dialogue.input).originalMessage||''))dialogue=null;}catch{}}
 const checking=s.feasibility?.signature===require('./feasibility-evidence.cjs').signature(s)?s.feasibility.running:null,updated=checking?.startedAt||phase?.updated||task?.created||dialogue?.created||row.updated||now,elapsedSeconds=Math.max(0,Math.floor((now-updated)/1000));
 const waiting=Boolean(s.awaiting)&&!checking,closed=s.lifecycle==='closed',label=closed?'本次行程已结束':checking?(checking.kind==='routes'?'正在核对地图路线':'正在核对场馆日期'):dialogue?'正在理解本轮表达':waiting?'等待你完成当前选择':task?(LABEL[phase?.phase]||LABEL.model)+' · '+role.name:'当前没有待执行的模型步骤';
 const replyText=['当前进度：'+label,total?`逐日安排已保存${covered}/${total}天。`:'已有出行条件与选择保留。',(task||checking||dialogue)&&!waiting?`当前步骤距最近状态更新${elapsedSeconds}秒；这表示尚未收到新的回包，不代表模型仍在持续思考。`:'',(task||checking||dialogue)&&!waiting&&elapsedSeconds>=90?'可回复“继续当前步骤”恢复；不会重建行程或重新确认已选内容。':'',waiting?'可继续完成当前选择；选项失效可要求重新发送。':''].filter(Boolean).join('\n');
 return {phase:closed?'closed':checking?checking.kind:dialogue?'understanding':waiting?'awaiting_input':task?phase?.phase||'model':'idle',roleName:role?.name||'',savedDays:covered,totalDays:total,elapsedSeconds,updatedAt:new Date(updated).toISOString(),potentiallyStalled:Boolean((task||checking||dialogue)&&!waiting&&elapsedSeconds>=90),replyText};
}
function resume(store,scope,key){
 const row=store.load(scope),state=row.state;if(state.lifecycle==='closed')return store.envelope(scope,{done:true,status:'closed',finished:true,replyText:'这次行程已结束，原条件仍保留。需要新的研学时可明确重新开始。'});
 if(state.awaiting)return store.envelope(scope,{done:true,status:'needs_input',awaitingUser:true,replyText:store.reopenPrompt(state)});
 const task=pending(store,scope);if(task)return store.envelope(scope,{...store.taskPacket(task,state),resumed:true});
 const failed=store.db.prepare("SELECT * FROM tasks WHERE scope=? AND run_id=? AND condition_revision=? AND status='failed' ORDER BY ordinal DESC LIMIT 1").get(scope,state.run?.id||'',state.conditionRevision);
 if(failed)return store.envelope(scope,store.prepare(scope,failed.role,'recover:'+String(key)));
 if(state.routeProgress&&!state.routeProgress.complete)return store.envelope(scope,store.prepare(scope,'05','recover:'+String(key)));
 return store.envelope(scope,{done:true,status:'snapshot',replyText:store.reopenPrompt(state)});
}
function cacheKey(binding){return createHash('sha256').update(JSON.stringify(binding)).digest('hex');}
const TTL={rail:120000,air:120000,road:120000,local_transfer:1800000,venue_policy:21600000,attractions:21600000,lodging:600000,dining:600000};
class ResourceCache{
 constructor(store,{now=Date.now}={}){this.store=store;this.now=now;this.inflight=new Map();}
 async load(binding,loader,{force=false}={}){
  const key=cacheKey(binding),now=this.now();if(!force){const hit=this.store.db.prepare('SELECT payload,expires FROM resource_cache WHERE cache_key=? AND expires>?').get(key,now);if(hit){const value=JSON.parse(hit.payload);return {...value,cached:true,cacheAgeMs:Math.max(0,now-Date.parse(value.queriedAt||''))||0,reusedAcrossTasks:true};}}
  if(this.inflight.has(key))return structuredClone(await this.inflight.get(key));
  const work=Promise.resolve().then(loader).then(value=>{
   if(require('./resource-business-evidence.cjs').isUsableResourceReceipt(value,{queryKind:binding.kind})&&value.ok===true){const clean={...value};delete clean.receiptId;this.store.db.prepare('INSERT INTO resource_cache VALUES(?,?,?) ON CONFLICT(cache_key) DO UPDATE SET expires=excluded.expires,payload=excluded.payload').run(key,this.now()+(TTL[binding.kind]||300000),JSON.stringify(clean));this.store.db.prepare('DELETE FROM resource_cache WHERE expires<?').run(this.now());}
   return value;
  }).finally(()=>this.inflight.delete(key));this.inflight.set(key,work);return structuredClone(await work);
 }
}
module.exports={init,note,pending,status,resume,ResourceCache};
