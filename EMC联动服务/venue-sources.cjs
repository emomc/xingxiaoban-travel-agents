'use strict';

// A provider receipt is reference material, not a reservation, a group quote or
// an official verification. A link elsewhere in the receipt proves none of a
// candidate's address/opening claims. Keep those claims within a named entry.
const UNKNOWN_LOCATION='位置待核实';
const POLICY_LABEL=/开放|营业|闭馆|闭园|预约|预订|门票|票价|收费|免费|免票|接待/;
const PROPERTY_TITLE=/^(?:详细地址|地址|位置|地点|开放时间|营业时间|开放|营业|预约政策|预约|门票信息|门票|票价|费用|收费|师生亮点|研学亮点|小贴士|温馨提示|注意事项|推荐理由|交通|交通信息|小结|总结)$/;
const string=(v,max=1000)=>typeof v==='string'?v.trim().slice(0,max):'';
const titleText=v=>String(v||'').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/\*\*|__|`/g,'').replace(/^\s*(?:#{1,6}\s*|(?:\d+|[一二三四五六七八九十]+)[.．、)）]\s*)/,'').trim().replace(/[：:]$/,'');
function sameTitle(title,name){return title===name||title.startsWith(name)&&/^[\s（(：:｜|]/.test(title.slice(name.length));}
function displayPolicy(raw){
  // Keep the exact excerpt in metadata, but avoid embedding partial Markdown
  // links in a plain-text workflow message (the platform appends ')' to URLs).
  return titleText(raw).replace(/\]\([^)]*$/,'（链接见资源）').replace(/https?:\/\/\S+/g,'（链接见资源）').replace(/[\[\]]/g,'');
}
function candidatesIn(text,names){return names.filter(name=>text.includes(name));}
function linksIn(raw,allowed){
  return [...new Set([...raw.matchAll(/\]\((https?:\/\/[^\s)]+)\)/g)].map(m=>m[1]).filter(x=>allowed.includes(x)))];
}
function namedEntries(raw,names){
  if(!raw)return [];
  const lines=raw.split(/\r?\n/),entries=[];let current=null,tableHeaders=null;
  const finish=()=>{if(current){current.raw=current.lines.join('\n');delete current.lines;entries.push(current);current=null;}};
  for(const line of lines){
    const trimmed=line.trim();
    if(/^\|.*\|$/.test(trimmed)){
      finish();const cells=trimmed.slice(1,-1).split('|').map(titleText);
      if(cells.some(c=>/^(?:地址|位置|地点|详细地址)$/.test(c))){tableHeaders=cells;continue;}
      if(cells.every(c=>/^:?-+:?$/.test(c)))continue;
      const found=candidatesIn(line,names);
      if(found.length===1){const column=tableHeaders?.findIndex(c=>/^(?:地址|位置|地点|详细地址)$/.test(c));entries.push({name:found[0],raw:line,table:true,addressTexts:column>=0?[cells[column]||'']:[]});}
      continue;
    }
    if(trimmed)tableHeaders=null;
    const linked=/^\s*(?:\d+[.．、)）]\s*)?\[([^\]]{2,180})\]\(https?:\/\/[^)]+\)/.exec(line);
    const heading=/^\s*#{1,6}\s+(.+)/.exec(line);
    const bold=/^\s*(?:(?:\d+|[一二三四五六七八九十]+)[.．、)）]\s*)?\*\*([^*]{2,120})\*\*(.*)$/.exec(line);
    const numbered=/^\s*(?:\d+|[一二三四五六七八九十]+)[.．、)）]\s*([^：:\n]{2,100})(?:[：:]|$)/.exec(line);
    const exact=names.find(name=>titleText(line)===name);
    const plainVenue=!/^(?:每周|周[一二三四五六日天]|星期|闭馆|闭园|暂停|开放时间|营业时间)/.test(trimmed)&&/^[\u4e00-\u9fff（）()·\s]{2,70}(?:馆|园|基地|中心|兵器城)[：:]?$/.test(trimmed)?titleText(trimmed):null;
    let title=linked?titleText(linked[1]):heading?titleText(heading[1]):bold&&!PROPERTY_TITLE.test(titleText(bold[1]))?titleText(bold[1]):numbered?titleText(numbered[1]):exact||plainVenue||null;
    if(title&&PROPERTY_TITLE.test(title))title=null;
    if(title){
      finish();const owners=names.filter(name=>sameTitle(title,name));
      // Every explicit entry heading, including another/unknown venue, closes
      // the previous one. It cannot donate its address to the previous venue.
      current={name:owners.length===1?owners[0]:null,lines:[line],addressTexts:[]};
    }else if(current)current.lines.push(line);
  }
  finish();
  return entries.filter(e=>e.name);
}
function addressTexts(entry,names){
  const parts=[...(entry.addressTexts||[])];
  for(const line of entry.raw.split(/\r?\n/)){
    if(names.some(name=>name!==entry.name&&line.includes(name)))continue;
    const m=/^\s*(?:\*\*|__)?(?:详细地址|地址|位置|地点|坐落|位于)(?:\*\*|__)?\s*[：:]?\s*(.+)/.exec(line);
    if(m)parts.push(m[1]);
  }
  return parts;
}
function shortPolicy(entry,names){
  const lines=entry.raw.split(/\r?\n/);
  for(const [index,line]of lines.entries()){
    if(names.some(name=>name!==entry.name&&line.includes(name)))continue;
    const labeled=/^(?:开放(?:时间)?|营业(?:时间)?|闭馆|闭园|预约(?:政策|规则|说明)?|预订|门票(?:信息)?|票价|收费|费用)[：:\s]/.test(titleText(line));
    if((index===0||entry.table||labeled)&&POLICY_LABEL.test(line)&&!/[<>]/.test(line))return line.trim().slice(0,100);
  }
  return '';
}
function normalizeCandidates(rows,receipts,{userSelected=[]}={}){
  const selected=new Set(Array.isArray(userSelected)?userSelected.filter(x=>typeof x==='string').map(x=>x.trim()).filter(Boolean):[]);
  const input=[],seen=new Set();
  for(const row of Array.isArray(rows)?rows:[]){
    if(!row||typeof row!=='object'||Array.isArray(row))continue;
    const name=string(row.name,101);if(!name||name.length>100||/[<>\r\n]/.test(name)||seen.has(name))continue;
    seen.add(name);input.push({...row,name});
  }
  for(const name of selected)if(!seen.has(name)&&name.length<=100&&!/[<>\r\n]/.test(name)){seen.add(name);input.push({name});}
  const names=input.map(x=>x.name),sources=[];
  for(const receipt of Array.isArray(receipts)?receipts:[]){
    if(!receipt||typeof receipt!=='object')continue;
    const payload=receipt.payload&&typeof receipt.payload==='object'?receipt.payload:receipt;
    const receiptId=string(receipt.receiptId||receipt.receipt_id||payload.receiptId,100);
    if(payload.ok!==true||!receiptId)continue;
    const materials=[payload.markdown,payload.summary].filter(x=>typeof x==='string'&&x.trim());
    const allowed=Array.isArray(payload.links)?payload.links.filter(x=>typeof x==='string'&&/^https?:\/\//.test(x)):[];
    sources.push({receiptId,materials,allowed,entries:materials.flatMap(raw=>namedEntries(raw,names))});
  }
  return input.map(row=>{
    const activity=string(row.studyActivity,220),minutes=row.suggestedMinutes;
    const item={name:row.name,location:UNKNOWN_LOCATION,studyActivity:activity?(activity.startsWith('建议')?activity:'建议开展：'+activity):'研学活动待用户确认',suggestedMinutes:typeof minutes==='number'&&Number.isFinite(minutes)&&minutes>0&&minutes<=1440?minutes:null,durationSource:'model_suggestion'};
    if(selected.has(row.name))return {...item,source:'user_input',verificationLevel:'user_input',sourceReceiptId:null,sourceExcerpt:null,sourceLinks:[],verification:'用户填写的场馆；名称、开放、费用和团体接待仍待核实。'};
    const mentions=sources.filter(s=>s.materials.some(raw=>raw.includes(row.name)));
    if(!mentions.length)return {...item,source:'unverified_candidate',verificationLevel:'unverified_candidate',sourceReceiptId:null,sourceExcerpt:null,sourceLinks:[],verification:'模型候选；当前成功回执没有该名称，存在性、位置、开放、费用和团体接待待核实。'};
    const entries=mentions.flatMap(s=>s.entries.filter(e=>e.name===row.name).map(entry=>({entry,source:s})));
    const proposed=string(row.location,300),address=proposed&&entries.find(({entry})=>addressTexts(entry,names).some(raw=>raw.includes(proposed)));
    if(address&&!/[<>]/.test(proposed))item.location=proposed;
    const evidence=entries.find(({entry})=>shortPolicy(entry,names))||address||entries[0];
    const source=evidence?.source||mentions[0],excerpt=evidence?shortPolicy(evidence.entry,names):'';
    return {...item,source:'provider_response',verificationLevel:evidence?'provider_entry_reference':'name_mention_only',sourceReceiptId:source.receiptId,sourceExcerpt:excerpt||null,sourceLinks:evidence?linksIn(evidence.entry.raw,source.allowed):[],...(address?{locationReceiptId:address.source.receiptId}:{}),verification:excerpt?'供应方参考原文：'+displayPolicy(excerpt)+'；团体预约、接待名额和师生优惠仍待核实。':'供应方资料仅能对应名称，尚无可对齐的开放或预约政策；费用和团体接待待核实。'};
  });
}
module.exports={normalizeCandidates,namedEntries,addressTexts,linksIn};
