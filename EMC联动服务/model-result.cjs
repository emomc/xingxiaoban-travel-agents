'use strict';
const MAX_TEXT=120000;
const MAX_EXTRA_CLOSERS=8;
// Recover exactly one independently valid object followed only by a short
// surplus of closing delimiters. Never repair the object or search past an
// internal mismatch. The caller must still run its full business schema check.
function extraCloserCandidate(text){
  if(!text.startsWith('{')||text.length>MAX_TEXT)return null;
  const stack=[];let inString=false,escaped=false,boundary=-1;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(inString){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')inString=false;continue;}
    if(c==='"'){inString=true;continue;}
    if(c==='{'||c==='['){stack.push(c);continue;}
    if(c==='}'||c===']'){
      const expected=c==='}'?'{':'[';
      if(stack.pop()!==expected)return null;
      if(!stack.length){boundary=i+1;break;}
    }
  }
  if(boundary<0||inString)return null;
  const suffix=text.slice(boundary);
  if(!/^[ \t\r\n}\]]+$/.test(suffix))return null;
  const closers=suffix.match(/[}\]]/g)||[];
  if(!closers.length||closers.length>MAX_EXTRA_CLOSERS)return null;
  let value;try{value=JSON.parse(text.slice(0,boundary));}catch{return null;}
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  return {value,recovery:{kind:'single_object_extra_closers',removedClosers:closers.length,objectClosers:closers.filter(c=>c==='}').length,arrayClosers:closers.filter(c=>c===']').length}};
}
function parseModelJson(raw){
  if(typeof raw!=='string')return {ok:false,recovered:false,reason:'not_string'};
  if(raw.length>MAX_TEXT)return {ok:false,recovered:false,reason:'text_too_large'};
  const text=raw.trim();
  try{return {ok:true,value:JSON.parse(text),recovered:false,recovery:null};}catch{
    const candidate=extraCloserCandidate(text);
    return candidate?{ok:true,value:candidate.value,recovered:true,recovery:candidate.recovery}:{ok:false,recovered:false,reason:'invalid_json'};
  }
}
// Schema-only diagnostics: never retain or echo model text, credentials, or
// exception excerpts. Distinguish an empty binding from truncated JSON.
function shape(raw){
  let value=raw;
  for(let i=0;i<4;i++){
    if(value&&typeof value==='object'&&!Array.isArray(value)){
      if(!value.role&&('finalContent'in value||'output'in value)){value=value.finalContent||value.output;continue;}
      return {type:'object',hasRole:typeof value.role==='string',hasData:Boolean(value.data&&typeof value.data==='object'),dayCount:Array.isArray(value.data?.days)?value.data.days.length:null,dayTypes:Array.isArray(value.data?.days)?[...new Set(value.data.days.map(d=>typeof d?.day))]:[]};
    }
    if(typeof value!=='string')return {type:typeof value};
    const text=value.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
    try{value=JSON.parse(text);}catch{
      let depth=0,inString=false,escaped=false;
      for(const c of text){if(escaped){escaped=false;continue;}if(c==='\\'&&inString){escaped=true;continue;}if(c==='"'){inString=!inString;continue;}if(!inString){if(c==='{'||c==='[')depth++;else if(c==='}'||c===']')depth--;}}
      const candidate=extraCloserCandidate(text);
      return {type:'invalid_json_string',length:text.length,empty:!text,startsJson:/^[{[]/.test(text),endsClosed:/[}\]]$/.test(text),openContainers:depth,unclosedString:inString,...(candidate?{extraClosersRecovery:candidate.recovery}:{})};
    }
  }
  return {type:typeof value};
}
function diagnostic(raw){const s=shape(raw);return JSON.stringify(s);}
module.exports={shape,diagnostic,parseModelJson};
