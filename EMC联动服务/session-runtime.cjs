'use strict';
const {interpretSessionTurn}=require('./session-turns.cjs');
const digest=value=>JSON.stringify(value);
function maskSessionSpans(message,spans=[]){
  let value=message;
  for(const span of spans.slice().sort((a,b)=>b.start-a.start)){
    if(!Number.isInteger(span.start)||!Number.isInteger(span.end)||span.start<0||span.end>message.length||span.end<span.start||message.slice(span.start,span.end)!==span.raw)continue;
    value=value.slice(0,span.start)+' '.repeat(span.end-span.start)+value.slice(span.end);
  }
  return value;
}
function applySessionTurn(state,message){
  const parsed=interpretSessionTurn(state,message),controlMessage=maskSessionSpans(message,parsed.consumedSpans);
  if(!parsed.handled)return {...parsed,controlMessage,applied:false};
  const before=digest([state.fixedSessions||[],state.pendingFixedSessions||[]]);
  state.fixedSessions=parsed.sessions;state.pendingFixedSessions=parsed.pending;state.sessionQuestions=parsed.questions;
  const changed=before!==digest([state.fixedSessions,state.pendingFixedSessions]);
  if(changed){
    state.conditionRevision=(state.conditionRevision||0)+1;state.routeProgress=null;
    for(const[id,artifact]of Object.entries(state.artifacts||{}))if(Number(id)>=5)artifact.stale=true;
    const required=parsed.sessions.filter(s=>s.source==='user_constraint'&&s.required===true&&typeof s.venue==='string'&&s.venue.trim()).map(s=>s.venue);
    state.selectedSpots=[...new Set([...(state.selectedSpots||[]),...required])];
  }
  return {...parsed,changed,controlMessage,applied:true};
}
module.exports={maskSessionSpans,applySessionTurn};
