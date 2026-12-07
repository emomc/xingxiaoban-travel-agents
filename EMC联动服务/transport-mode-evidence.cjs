'use strict';
// Callers must supply the already matched provider entry from transportEvidence,
// never the model's option name or an unverified serialized sourceDates marker.
const escape=x=>String(x).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function positiveWords(text,pattern){
 return [...String(text||'').matchAll(pattern)].filter(m=>!/(?:不坐|不乘|不要|不选|不考虑|不采用|别坐|非|不支持|不提供)\s*$/.test(String(text).slice(Math.max(0,m.index-10),m.index)));
}
function requestedTransportModes(raw){
 const text=typeof raw==='string'?raw:'',modes=[];
 const add=(mode,railType=null)=>{if(!modes.some(x=>x.mode===mode&&x.railType===railType))modes.push({mode,railType});};
 if(positiveWords(text,/高铁|动车/g).length)add('rail','highspeed');
 if(positiveWords(text,/普速|绿皮/g).length)add('rail','conventional');
 if(positiveWords(text,/铁路|火车(?!站)/g).length)add('rail');
 if(positiveWords(text,/飞机|机票|航班|航空(?!博物馆|文化馆)/g).length)add('air');
 if(positiveWords(text,/包车|大巴|客车|客运|巴士|公路|自驾|公交|汽车(?!博物馆)/g).length)add('road');
 return modes;
}
function modeEvidence(serviceCode,quote){
 const code=typeof serviceCode==='string'?serviceCode.trim():'',text=typeof quote==='string'?quote:'',unknown=reason=>({mode:null,railType:null,known:false,reason});
 if(!code||code.length>100||!text||text.length>20000||!new RegExp('(?:^|[^A-Za-z0-9])'+escape(code)+'(?![A-Za-z0-9])').test(text))return unknown('service_not_matched_to_provider_entry');
 const rail=/^[GDKTZCYLS]\d{1,5}$/i.test(code),air=/^(?:[A-Z]{2}|[A-Z][0-9]|[0-9][A-Z])\d{3,4}$/i.test(code),requested=requestedTransportModes(text),explicit=new Set(requested.map(x=>x.mode));
 if(rail){
  // Letter+digits can be ambiguous with an airline identifier. An explicit
  // contradictory mode in this same source entry stays unknown, not renamed.
  if(explicit.has('air'))return unknown('provider_mode_conflicts_with_service_code');
  const railType=/^[GDC]/i.test(code)?'highspeed':/^[KTZ]/i.test(code)?'conventional':requested.find(x=>x.mode==='rail'&&x.railType)?.railType||null;
  if(railType==='highspeed'&&requested.some(x=>x.railType==='conventional')||railType==='conventional'&&requested.some(x=>x.railType==='highspeed'))return unknown('provider_rail_subtype_conflicts');
  return {mode:'rail',railType,known:true,source:'matched_provider_service_code',reason:railType?null:'rail_subtype_not_explicit'};
 }
 if(air){if(explicit.has('rail')||explicit.has('road'))return unknown('provider_mode_conflicts_with_service_code');return {mode:'air',railType:null,known:true,source:'matched_provider_service_code',reason:null};}
 if(explicit.size!==1)return unknown(explicit.size?'provider_entry_has_multiple_modes':'provider_mode_not_explicit');
 const mode=[...explicit][0],subtypes=[...new Set(requested.filter(x=>x.mode==='rail'&&x.railType).map(x=>x.railType))];if(subtypes.length>1)return unknown('provider_rail_subtype_not_unique');
 return {mode,railType:mode==='rail'?subtypes[0]||null:null,known:true,source:'explicit_matched_provider_text',reason:mode==='rail'&&!subtypes.length?'rail_subtype_not_explicit':null};
}
function matchTransportPreference(rawPreference,legs){
 const requested=requestedTransportModes(rawPreference),preferenceKnown=requested.length>0,evidence=(Array.isArray(legs)?legs:[]).map(leg=>modeEvidence(leg?.serviceCode,leg?.quote));
 if(!preferenceKnown)return {matches:false,preferenceKnown:false,requested,evidence,reason:'transport_preference_not_explicit'};
 if(!evidence.length||evidence.some(e=>!e.known))return {matches:false,preferenceKnown:true,requested,evidence,reason:'one_or_more_provider_modes_unknown'};
 const matches=evidence.every(e=>requested.some(p=>p.mode===e.mode&&(p.mode!=='rail'||!p.railType||p.railType===e.railType)));
 return {matches,preferenceKnown:true,requested,evidence,reason:matches?null:'provider_mode_does_not_match_declared_alternatives'};
}
module.exports={modeEvidence,requestedTransportModes,matchTransportPreference};
