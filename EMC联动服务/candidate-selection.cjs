'use strict';
// State helpers only: the caller schedules and records the two real role02
// model tasks. A merged suggestion is never a user choice or verified quote.
const {createHash}=require('node:crypto');
const {destinationChoice}=require('./requirements.cjs');
const VIEWS=Object.freeze(['study_value','organization_ease']);
const VIEW_LABELS=Object.freeze({study_value:'研学价值优先',organization_ease:'组织便利优先'});
const clone=value=>JSON.parse(JSON.stringify(value));
const syntaxCity=raw=>{
  if(typeof raw!=='string')return null;
  const value=raw.trim();
  if(!/^[\u4e00-\u9fff]{2,16}$/.test(value)||/自己填写|手动填写|手填|不选|暂不|换一批|换几个|换一下|再来|再推荐|重新|其他|更多|比较|待定|未定|还没定|近郊|周边|附近|一带|沿线/.test(value))return null;
  const parsed=destinationChoice({awaiting:{kind:'destination',options:[]}},value);
  return parsed?parsed.replace(/市$/,''):null;
};
function contextKey(state){
  const r=state.requirements||{},fields=Object.keys(r).sort();
  return createHash('sha256').update(JSON.stringify(Object.fromEntries(fields.map(k=>[k,r[k]??null])))).digest('hex').slice(0,20);
}
function ensure(state){
  const context=contextKey(state),prior=state.destinationComparison;
  if(!prior||prior.contextKey!==context){
    const round=(prior?.round||0)+1;
    state.destinationComparison={version:1,contextKey:context,round,roundId:`destinations-${context}-${round}`,batches:{},shownCities:[],lastShown:[],excludeCities:[]};
    if(state.candidateRefresh?.kind==='destinations')state.candidateRefresh={...state.candidateRefresh,status:'superseded_by_conditions'};
  }
  return state.destinationComparison;
}
function cleanText(value,max){return typeof value==='string'?value.trim().replace(/[\r\n]+/g,' ').slice(0,max):'';}
function candidateText(value,max){const text=cleanText(value,max);return /(?:\d|[零一二两三四五六七八九十百]+)\s*(?:小时|分钟|公里|元)|确保.{0,8}返校|保证.{0,8}(?:返校|接待|余票)|符合预算|满足预算|预算内|无需预约|免费/.test(text)?'交通、费用及团体接待条件需另行核实':text;}
function collectBatch(state,view,rows,{taskId=null,refreshId=null}={}){
  if(!VIEWS.includes(view))throw new RangeError('Unknown destination comparison view.');
  const p=ensure(state);
  if(refreshId!==null&&refreshId!==p.roundId)return {accepted:false,reason:'stale_refresh',view,roundId:p.roundId};
  if(taskId&&Object.values(p.batches).some(b=>b.view!==view&&b.taskId===taskId))return {accepted:false,reason:'reused_task',view,roundId:p.roundId};
  const candidates=[],seen=new Set();
  for(const raw of Array.isArray(rows)?rows:[]){
    const city=syntaxCity(raw?.city);if(!city||seen.has(city))continue;seen.add(city);
    candidates.push({city,studyAngle:candidateText(raw.studyAngle,45),reason:candidateText(raw.reason,40)});
    if(candidates.length===2)break;
  }
  p.batches[view]={view,label:VIEW_LABELS[view],taskId:typeof taskId==='string'?taskId:null,roundId:p.roundId,candidates};
  return {accepted:true,view,roundId:p.roundId,candidateCount:candidates.length,complete:VIEWS.every(v=>Boolean(p.batches[v]))};
}
function nextView(state){const p=ensure(state);return VIEWS.find(view=>!p.batches[view])||null;}
function mergeCandidates(state){
  const p=ensure(state),byCity=new Map(),excluded=new Set(p.excludeCities);
  for(const view of VIEWS){
    const batch=p.batches[view];if(!batch)continue;
    for(const [rank,raw]of batch.candidates.entries()){
      if(excluded.has(raw.city))continue;
      let item=byCity.get(raw.city);
      if(!item){item={city:raw.city,studyAngle:raw.studyAngle,reason:raw.reason,views:[],perspectives:[],verification:'往返交通、全程团体报价、预约和接待名额均待核实',travel:'待核实',budget:'待核实',groupReception:'待核实',sourceType:'model_suggestion',firstSeen:byCity.size};byCity.set(raw.city,item);}
      item.views.push(view);item.perspectives.push({view,label:VIEW_LABELS[view],rank:rank+1,studyAngle:raw.studyAngle,reason:raw.reason,taskId:batch.taskId});
      if(!item.studyAngle&&raw.studyAngle)item.studyAngle=raw.studyAngle;if(!item.reason&&raw.reason)item.reason=raw.reason;
    }
  }
  // Cross-view agreement comes first. Otherwise use balanced round-robin
  // positions rather than inventing a numeric feasibility score.
  const all=[...byCity.values()].sort((a,b)=>b.views.length-a.views.length||Math.min(...a.perspectives.map(x=>x.rank))-Math.min(...b.perspectives.map(x=>x.rank))||a.firstSeen-b.firstSeen);
  const candidates=all.slice(0,3).map(({firstSeen,...item})=>item);
  const complete=nextView(state)===null;
  return {candidates,complete,emptyViews:VIEWS.filter(v=>p.batches[v]&&!p.batches[v].candidates.length),excludedCities:[...p.excludeCities],roundId:p.roundId,awaitingViews:VIEWS.filter(v=>!p.batches[v]),status:complete?(candidates.length?'candidates_ready':'no_new_candidates'):'collecting',note:'两种筛选视角独立产生建议；未执行车程、报价或团体余量核实，未替用户选城。'};
}
function recordShown(state,rows){
  const p=ensure(state),candidates=[];
  for(const raw of Array.isArray(rows)?rows:[]){const city=syntaxCity(raw?.city);if(!city||candidates.some(x=>x.city===city))continue;candidates.push({...clone(raw),city});if(candidates.length===3)break;}
  p.lastShown=candidates;p.shownCities=[...new Set([...p.shownCities,...candidates.map(x=>x.city)])];
  if(state.candidateRefresh?.kind==='destinations'&&state.candidateRefresh.refreshId===p.roundId){state.candidateRefresh.status=candidates.length?'complete':'empty';state.candidateRefresh.resultCount=candidates.length;}
  return candidates;
}
function startRefresh(state,{kind='destinations',excludeNames=null}={}){
  if(kind==='spots'){
    const prior=state.candidateRefresh?.kind==='spots'?state.candidateRefresh:null,city=state.requirements?.destination||null,round=prior?.city===city?(prior.round||0)+1:1;
    const names=Array.isArray(excludeNames)?excludeNames:state.dailyPlan?.shownNames||[];
    state.candidateRefresh={kind,city,round,refreshId:`spots-${createHash('sha256').update(String(city)).digest('hex').slice(0,12)}-${round}`,status:'pending',excludeNames:[...new Set(names.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim()))]};
    return clone(state.candidateRefresh);
  }
  if(kind!=='destinations')throw new RangeError('Unknown candidate refresh kind.');
  const p=ensure(state);p.round++;p.roundId=`destinations-${p.contextKey}-${p.round}`;p.batches={};p.excludeCities=[...p.shownCities];p.lastShown=[];
  state.candidateRefresh={kind,round:p.round,refreshId:p.roundId,status:'pending',excludeCities:[...p.excludeCities]};
  return clone(state.candidateRefresh);
}
function readManualCity(state,text){
  if(typeof text!=='string'||state.pendingClarifications?.destination)return null;
  const raw=text.trim();if(/^(?:自己填写|手动填写|手填|不选|暂不选|换一批|再来一批|重新推荐|再推荐几个城市)[。！!\s]*$/.test(raw))return null;
  const options=state.awaiting?.kind==='destination'?state.awaiting.options||[]:ensure(state).lastShown;
  const parsed=destinationChoice({...state,awaiting:{kind:'destination',options}},raw);
  return parsed&&syntaxCity(parsed)?parsed:null;
}
module.exports={VIEWS,VIEW_LABELS,collectBatch,nextView,mergeCandidates,recordShown,startRefresh,readManualCity};
