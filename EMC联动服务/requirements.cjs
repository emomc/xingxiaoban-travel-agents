'use strict';

// Keep literal facts separate from proposed corrections. This module never
// resolves relative dates against the server clock or approves a typo itself.
const clone = v => JSON.parse(JSON.stringify(v));
const travelDates=require('./travel-dates.cjs');
const FIELD_LABELS = {departCity:'出发地',destination:'目的地',travelDate:'出发时间',tripDays:'天数',groupSize:'人数',budget:'预算',budgetBasis:'预算口径',travelTimeIncluded:'往返时间口径',returnBy:'返校截止',activityStartDate:'第一研学日',returnDate:'实际返程出发日',arrivalAt:'抵达目的地时间',departureAt:'离开目的地时间'};
const NUMBER = '[0-9零〇一二两三四五六七八九十百千万点.]+';
const ALIASES = {'呼市':'呼和浩特','包市':'包头'};
const CITY_TYPOS = {'呼和好特':'呼和浩特','呼和豪特':'呼和浩特','呼和浩特市市':'呼和浩特'};
const canonicalCity = v => ALIASES[v] || v;
const knownCities=new Set('呼和浩特 包头 乌兰察布 鄂尔多斯 赤峰 通辽 呼伦贝尔 巴彦淖尔 乌海 锡林浩特 二连浩特 北京 天津 上海 重庆 大连 青岛 大同 张家口 太原 西安 银川 榆林 沈阳 哈尔滨 长春 成都 杭州 南京 广州 深圳 武汉 长沙 洛阳'.split(' '));
const fieldFamily = field => ['travelDate','activityStartDate','returnDate'].includes(field)?[field,field+'Exact']:[field];
const affirmative = /^(?:是|是的|对|对的|没错|正确|确认|可以|嗯|好的)[。！!，,\s]*$/;
const negative = /^(?:不|不是|不对|不是的|否|不可以|不包含|不包括|不含)[。！!，,\s]*$/;
const negatingPrefix=/(?:不是|不在|不选|不要(?:坐|乘|去)?|取消|不再|不去|别去|不坐|不乘|不要求|不必|不用|不允许|不想(?:坐|乘|去)?|不考虑)\s*$/;
const DEFERABLE_DATES=['travelDate','returnDate','activityStartDate','arrivalAt','departureAt'];
const HARD_DATE_KINDS=new Set(['invalid','date_invalid','conflict','date_conflict']);
function affirmativeOccurrence(message,value){
  if(typeof value!=='string'||!value)return false;
  let index=message.indexOf(value);
  while(index>=0){if(!negatingPrefix.test(message.slice(Math.max(0,index-12),index)))return true;index=message.indexOf(value,index+value.length);}
  return false;
}
const LOCAL_COST=/(?:门票|票价|餐饮|餐食|餐费|午餐|晚餐|早餐|住宿|酒店|房费|交通费|车费|路费|接驳|保险|讲解费|材料费|活动费)/;
function wholeBudgetMarker(clause){
  const markers=/全程(?:预算|费用|花费|开销)|整体(?:预算|费用|花费|开销)|全部(?:预算|费用|花费|开销)|总(?:预算|费用|花费|开销)|预算|费用|花费/g;
  for(const m of clause.matchAll(markers)){
    if(/(?:门票|票价|餐饮|餐食|餐费|午餐|晚餐|早餐|住宿|酒店|房|交通|车|路|接驳|保险|讲解|材料|活动)(?:的)?\s*$/.test(clause.slice(0,m.index)))continue;
    return {index:m.index,label:m[0]};
  }
  return null;
}
function financialClause(raw,state){
  if(/是否|是不是|吗|[?？]/.test(raw))return null;
  const marker=wholeBudgetMarker(raw),basisMarker=/(?:人均|每个人|每人|每位(?:师生)?|每名|全团|团体总|总额|总共|合计)/.exec(raw),postPer=new RegExp(`(${NUMBER})\\s*(?:元|块)\\s*/人`).exec(raw);
  const awaitingBudget=Boolean(state.pendingClarifications?.budget||(state.awaiting?.questionSpecs||[]).some(q=>q.field==='budget'));
  // Spoken Chinese can put the amount before the label (“每天200预算”).
  // A following departure day is a different field, never the budget amount.
  if(marker){
    const reverse=new RegExp(`((?:(?:每日|每天|人均|每个人|每人|每位师生|每位|每名|全团|团体)\\s*)*(?:不超过|不高于|最多|至多)?\\s*(${NUMBER})\\s*(?:元|块)?)\\s*$`).exec(raw.slice(0,marker.index));
    const after=raw.slice(marker.index+marker.label.length),forward=new RegExp(NUMBER).exec(after),count=forward&&/^\s*(?:年|月|号|名|位|人(?!均)|天|日|个|张|份|次|晚|间|辆|公里|千米|步|分钟|小时)/.test(after.slice(forward.index+forward[0].length));
    if(reverse&&(!forward||count)){
      const fragment=raw.slice(reverse.index,marker.index+marker.label.length).trim();
      return {raw:fragment,fragment,amountRaw:reverse[2],negative:negatingPrefix.test(raw.slice(0,reverse.index))||/^(?:不要|取消|不再)/.test(raw),per:/人均|每个人|每人|每位|每名|\/人/.test(fragment),total:/全团|团体总|总预算|总额|总共|合计/.test(fragment)};
    }
  }
  let index=marker?.index??basisMarker?.index??(postPer?postPer.index:null);
  if(marker){const prefix=/(?:人均|每个人|每人|每位师生|每位|每名|全团|团体|总额|总共|合计)\s*$/.exec(raw.slice(0,marker.index));if(prefix)index=prefix.index;}
  if(index===null&&awaitingBudget&&new RegExp(`^(?:约|大约|不超过|最多)?\\s*${NUMBER}\\s*(?:元|块)?$`).test(raw))index=0;
  if(index===null)return null;
  // Local quotes are not a whole-trip budget. An explicit, unqualified budget
  // marker wins only when the money is anchored after that marker.
  if(!marker&&LOCAL_COST.test(raw))return null;
  let fragment=raw.slice(index);const boundary=/(?:\s+|(?<=元|块))(?=\d{1,4}(?:年|月|日|号)|出发地|出发日期|返校|研学|人数|天数|目的地)/.exec(fragment);if(boundary)fragment=fragment.slice(0,boundary.index).trimEnd();
  const afterLabel=marker?fragment.slice(marker.index-index+marker.label.length):fragment;
  const amount=new RegExp(NUMBER).exec(afterLabel);if(!amount)return null;
  if(/^\s*(?:年|月|号|名|位|人(?!均)|天|日|个|张|份|次|晚|间|辆|公里|千米|步|分钟|小时)/.test(afterLabel.slice(amount.index+amount[0].length)))return null;
  const currency=/(?:元|块|人民币|CNY|RMB|￥|¥)/i.test(afterLabel);
  if(!marker&&!postPer&&!awaitingBudget&&!/总额|人均|每个人|每人|每位|每名/.test(fragment)&&!currency)return null;
  const beforeNumber=afterLabel.slice(0,amount.index),negative=negatingPrefix.test(beforeNumber)||/^(?:不要|取消|不再)/.test(raw);
  const original=boundary||/[0-9零〇一二两三四五六七八九十百千万]/.test(raw.slice(0,index))?fragment:raw;
  return {raw:original,fragment,amountRaw:amount[0],negative,per:/人均|每个人|每人|每位|每名|\/人/.test(fragment),total:/全团|团体总|总预算|总额|总共|合计/.test(fragment)};
}
function budgetBasisAnswers(message){
 const rows=[],patterns=[['per_person',/(?:^|[，,。；;\s])((?:(?:是的|是|按|就按|采用|改为|改成)\s*)?(?:人均|每个人|每人|个人|每位师生|每位|每名|\/人)(?:的)?(?:预算|计算|算)?)(?=$|[，,。；;\s]|不包含|不包括|包含|包括|不含|含往返)/g],['group_total',/(?:^|[，,。；;\s])((?:(?:是的|是|按|就按|采用|改为|改成)\s*)?(?:全团总额|团体总额|团体总预算|全团总预算|全团|总额|全体合计|合计)(?:预算|计算|算)?)(?=$|[，,。；;\s]|不包含|不包括|包含|包括|不含|含往返)/g]];
 for(const[basis,pattern]of patterns)for(const m of message.matchAll(pattern)){const start=m.index+m[0].length-m[1].length,prefix=message.slice(0,start);if(negatingPrefix.test(prefix)||/(?:不按|不要按|不采用|不算|别按)\s*$/.test(prefix))continue;rows.push({basis,raw:m[1],start,end:start+m[1].length});}
 return rows;
}
function deadlineEvidence(message){
  const date='(?:(?:[0-9]{4}[年/-])?[0-9]{1,2}[月/-][0-9]{1,2}(?:日|号)?|(?:(?:这|本|下|下下)个?月)?[0-9]{1,2}(?:号|日)|(?:这|本|下|下下)?(?:周|星期)[一二三四五六日天]|最后一天|末日|返程当天)';
  const time='(?:(?:下午|晚上|傍晚|上午|中午|凌晨)\\s*)?[0-9一二两三四五六七八九十]{1,3}(?:[:：][0-9]{2}|点(?:半|[0-9一二两三四五六七八九十]{1,3}分?)?)';
  const rows=[];
  for(const clause of message.split(/[，,。；;\n]/).map(x=>x.trim())){
    if(!/返校|回校|回学校|到校|返回学校/.test(clause))continue;
    const pattern=new RegExp(`(?:${date})?\\s*${time}\\s*(?:之前|以前|前|最晚)?\\s*(?:必须|务必|要|须)?\\s*(?:返校|回校|回学校|到校|返回学校)`,'g');
    const found=[...clause.matchAll(pattern)];
    const label=/^(?:最晚)?(?:返校|回校|到校)(?:截止(?:时间)?|时间|日期)?\s*(?:为|是|改为|改成|更正为|：|:)\s*(.{1,70})$/.exec(clause);
    if(label&&!found.length)found.push({0:label[1],index:clause.indexOf(label[1])});
    for(const m of found){
      const raw=m[0].trim();if(!raw)continue;
      const before=clause.slice(0,m.index),negated=negatingPrefix.test(before)||/(?:不要求|不用|不必|不再要求)/.test(before);
      let valid=true,partialDay=false;
      const full=/(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})(?:日|号)?/.exec(raw),md=/(\d{1,2})月(\d{1,2})(?:日|号)?/.exec(raw);
      if(full){const iso=`${full[1]}-${full[2].padStart(2,'0')}-${full[3].padStart(2,'0')}`,d=new Date(iso+'T00:00:00Z');valid=Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===iso;}
      else if(md){const month=Number(md[1]),day=Number(md[2]);valid=month>=1&&month<=12&&day>=1&&day<=[31,29,31,30,31,30,31,31,30,31,30,31][month-1];}
      else if(/^\d{1,2}(?:日|号)/.test(raw)){partialDay=true;valid=Number(/^\d+/.exec(raw)[0])<=31&&Number(/^\d+/.exec(raw)[0])>0;}
      const clock=new RegExp(`([0-9一二两三四五六七八九十]{1,3})(?:[:：]([0-9]{2})|点(?:半|([0-9一二两三四五六七八九十]{1,3})分?)?)`).exec(raw);
      if(!clock)valid=false;else{const h=numberValue(clock[1]),min=clock[2]?Number(clock[2]):clock[3]?numberValue(clock[3]):0;valid=valid&&Number.isInteger(h)&&h>=0&&h<24&&Number.isInteger(min)&&min>=0&&min<60;}
      rows.push({raw,valid,partialDay,negated});
    }
  }
  return rows;
}

function destinationChoice(state, message) {
  const pending=state.awaiting?.kind==='destination';
  const options=pending?state.awaiting.options||[]:[];
  const ordinal=/^\s*([1-9])\s*[。!！]?\s*$/.exec(message);
  if(ordinal)return options[Number(ordinal[1])-1]?.city||null;
  const clause=message.trim().replace(/[。!！?？]+$/,'');
  if(/^(?:好|好的|可以|确认|就这样|是|是的|对|对的|都行|包括|包含|不含|不包括|不包含|轻松|均衡|紧凑|综合比较)$/.test(clause))return null;
  // The city is user input, not a claim that the trip is feasible. In a city
  // selection turn allow names outside a curated list, including county cities.
  const explicit=/^(?:(?:我们|我)\s*)?(?:(?:要不|不如|还是|那就|改为|改成|就|想|打算|计划|决定|选择|选)\s*)?(?:去|选|选择|目的地(?:选|是|为|改为|改成)?)\s*([\u4e00-\u9fff]{2,16}?)\s*(?:吧|呢|怎么样|可以吗|行吗|好不好|研学|旅游|游玩)?$/.exec(clause);
  const bare=clause.replace(/^(?:那就|要不|不如|还是|就|选|选择|改成|改为)/,'').replace(/(?:吧|呢|怎么样|可以吗|行吗|好不好)$/,'');
  let city=explicit?.[1]||(pending&&/^[\u4e00-\u9fff]{2,12}$/.test(bare)?bare:null);
  if(!city||/不去|不要|不想|不能|不是|不选|别去|别选|取消|未定|没定|不知道|随便|继续|重新|结束|预算|人数|天数|方向|实践|包括|包含|交通|改预算|掉|哪里|哪个|什么|景点|博物馆|学校|大学|学院|高中|初中|小学|幼儿园|酒店|场馆|换一批|推荐|先看看|候选|或者|还是|或/.test(city))return null;
  city=canonicalCity(city);
  return pending||(explicit&&/^目的地/.test(clause))||knownCities.has(city)||/市|盟|自治州|县|旗$/.test(city)?city:null;
}

function numberValue(raw) {
  if(/^\d+(?:\.\d+)?$/.test(raw))return Number(raw);
  if(!raw || !/^[零〇一二两三四五六七八九十百千万]+$/.test(raw))return null;
  const digits={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
  if(!/[十百千万]/.test(raw))return raw.length===1?digits[raw]:null;
  // “三百五” can mean 305 or 350. Ask instead of choosing a convention.
  if(/[百千万][一二两三四五六七八九]$/.test(raw))return null;
  let total=0,section=0,last=0;
  for(const c of raw){if(c in digits)last=digits[c];else{const unit={十:10,百:100,千:1000,万:10000}[c];if(unit===10000){total+=(section+last)*unit;section=0;}else section+=(last||1)*unit;last=0;}}
  return total+section+last;
}

function shortReturnRows(message){return [...message.matchAll(/(?<![\d年月])(\d{1,2}(?:号|日))\s*返回(?!学校|校园)/g)].map(m=>({raw:m[1],start:m.index,end:m.index+m[0].length,negated:negatingPrefix.test(message.slice(Math.max(0,m.index-12),m.index))}));}
function dateEvidence(message, options={}) {
  const matches=[];
  const semanticDates=[...travelDates.dateRoleSpans(message,options.state||{}).filter(x=>x.role!=='outbound'),...shortReturnRows(message)];
  const full=/(?<!\d)(\d{4})[年\/-](\d{1,2})[月\/-](\d{1,2})(?:日|号)?/g;
  for(const m of message.matchAll(full)){
    const iso=`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`,date=new Date(iso+'T00:00:00Z');
    const valid=Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===iso;
    matches.push({raw:m[0],value:m[0],valid,index:m.index,exact:valid?iso:null});
  }
  for(const m of message.matchAll(/(?<!\d)(\d{1,2})月(\d{1,2})(?:日|号)?/g)){
    if(matches.some(x=>m.index>=x.index&&m.index<x.index+x.raw.length))continue;
    const month=Number(m[1]),day=Number(m[2]);
    matches.push({raw:m[0],value:m[0],valid:month>=1&&month<=12&&day>=1&&day<=[31,29,31,30,31,30,31,31,30,31,30,31][month-1],index:m.index});
  }
  for(const m of message.matchAll(/(?:(?:这|本|下|下下)个?月)?(?<!\d)([0-9]{1,2})(?:号|日)(?!游)/g)){
    if(matches.some(x=>m.index>=x.index&&m.index<x.index+x.raw.length))continue;
    if(!/号/.test(m[0])&&!/出发|启程|动身/.test(message.slice(m.index+m[0].length,m.index+m[0].length+4)))continue;
    const day=Number(m[1]),hasMonth=/月/.test(m[0]);
    matches.push({raw:m[0],value:m[0],valid:day>=1&&day<=31,index:m.index,partialDay:!hasMonth});
  }
  const relative=/(?:下下|下|这|本)?(?:周|星期|礼拜)(?:[一二三四五六日天]|末)|大后天|后天|明天|今天|明早|明晚|今晚|(?:下|这|本)个?月(?:底|初|中旬|下旬|上旬)?|月底|暑假|寒假|国庆|五一/g;
  for(const m of message.matchAll(relative))if(!matches.some(x=>m.index>=x.index&&m.index<x.index+x.raw.length))matches.push({raw:m[0],value:m[0],valid:true,index:m.index});
  // A negated old value is not a new date: “不是后天，是明天”.
  return matches.filter(m=>{
    if(semanticDates.some(x=>m.index>=x.start&&m.index<x.end))return false;
    const before=message.slice(Math.max(0,m.index-10),m.index),after=message.slice(m.index+m.raw.length).split(/[，,。\n]/)[0];
    if(negatingPrefix.test(before)&&!options.includeNegated)return false;
    if(/(?:返校|返程|回程|到校)(?:截止(?:时间)?|时间|日期)?(?:改为|改成|更正为|为|是)?[：:\s]*$/.test(before))return false;
    return !(/返校|返程|回校|回学校|到校/.test(after)&&!/出发|启程|动身/.test(after));
  }).map(m=>{
    const suffix=/^(?:的)?\s*(?:(?:早上|上午|中午|下午|晚上|凌晨|傍晚|早晨)(?:[0-9一二两三四五六七八九十]{1,3}(?:[:：][0-9]{2}|点(?:半|[0-9一二两三四五六七八九十]+分?)?))?|[0-9]{1,2}[:：][0-9]{2}|[一二两三四五六七八九十0-9]{1,3}点(?:半)?)/.exec(message.slice(m.index+m.raw.length));
    return suffix?{...m,raw:m.raw+suffix[0],value:m.value+suffix[0]}:m;
  }).sort((a,b)=>a.index-b.index);
}

function analyzeTurn(state, message) {
  const pending=clone(state.pendingClarifications||{}),unknown=clone(state.unknownFields||{}),deferred=clone(state.deferredFields||{});
  const facts={},clears=new Set(),strong=new Set(),resolved=[];
  let ambiguousConfirmation=false;
  if(/^(?:研学|师生研学|研学旅行|旅游|出游|旅行|游玩)$/.test(state.requirements.studyDirection||''))clears.add('studyDirection');
  const accept=(field,value)=>{facts[field]=value;strong.add(field);delete pending[field];delete unknown[field];resolved.push(field);};
  const issue=(field,raw,question,suggestion,kind='clarification')=>{
    const previous=pending[field]?.previous||Object.fromEntries(fieldFamily(field).filter(k=>state.requirements[k]!==undefined).map(k=>[k,state.requirements[k]]));
    pending[field]={field,raw,question,kind,...(suggestion!==undefined?{suggestion}:{}),previous};
    fieldFamily(field).forEach(k=>clears.add(k));
  };
  const separated=travelDates.extractTravelDates(state,message);
  for(const[field,value]of Object.entries(separated.facts))accept(field,value);
  for(const field of separated.clearFields)clears.add(field);
  for(const field of separated.unknownFields){unknown[field]=true;delete pending[field];}
  for(const q of separated.clarifications){
    if(q.keepRaw){pending[q.field]={field:q.field,raw:q.raw,question:q.question,kind:q.kind,previous:Object.fromEntries(fieldFamily(q.field).filter(k=>state.requirements[k]!==undefined).map(k=>[k,state.requirements[k]]))};}
    else issue(q.field,q.raw,q.question,undefined,q.kind);
  }
  const bareReturns=shortReturnRows(message),usableReturns=bareReturns.filter(x=>!x.negated);
  if(bareReturns.length&&!separated.facts.returnDate&&!separated.clarifications.some(q=>q.field==='returnDate')){
    const values=[...new Set(usableReturns.map(x=>x.raw))];
    if(values.length===1&&Number.parseInt(values[0],10)>=1&&Number.parseInt(values[0],10)<=31){accept('returnDate',values[0]);clears.add('returnDateExact');pending.returnDate={field:'returnDate',raw:values[0],question:`你说的返回日期“${values[0]}”是几月、哪一年？请补充完整年月日。`,kind:'partial_date',previous:{}};}
    else issue('returnDate',bareReturns.map(x=>x.raw).join('、'),values.length?'返回日期有多个值或日号无效，请明确完整年月日。':'已撤回这个返回日期，请说明实际返回日期。',undefined,values.length?'date_alternatives':'date_retracted');
  }
  // Capture hard limits before asking the model. An omitted field in a model
  // reply must never erase a literal deadline or turn it into a departure date.
  const returnPartial=pending.returnBy?.kind==='partial_date'?/^(\d{1,2})(?:号|日)/.exec(pending.returnBy.raw):null;
  const returnMonth=returnPartial&&!pending.travelDate&&/^\s*((?:\d{4}年)?\d{1,2}月|(?:本|这|下|下下)个?月)\s*[。!！]?\s*$/.exec(message);
  const limitRows=deadlineEvidence(returnMonth?returnMonth[1]+pending.returnBy.raw:message),limits=limitRows.filter(x=>!x.negated);
  if(limits.length){
    const invalid=limits.find(x=>!x.valid),partial=limits.find(x=>x.partialDay),unique=[...new Set(limits.map(x=>x.raw))];
    if(invalid)issue('returnBy',invalid.raw,`“${invalid.raw}”的返校日期或时刻不完整或无效，请填写明确的返校截止。`,undefined,'invalid');
    else if(partial)issue('returnBy',partial.raw,`你说的返校“${partial.raw}”是几月${/^\d+/.exec(partial.raw)[0]}号？请补充月份。`,undefined,'partial_date');
    else if(unique.length>1&&!/改为|改成|更正/.test(message))issue('returnBy',unique.join('、'),'出现了多个返校截止要求，本次按哪一个？',undefined,'conflict');
    else accept('returnBy',unique.at(-1));
  }else if(/取消返校(?:截止|要求)|不再要求.*返校|返校时间不限|不用.{0,15}返校|不要求.{0,15}返校/.test(message)){clears.add('returnBy');delete pending.returnBy;unknown.returnBy=true;}
  else if(limitRows.some(x=>x.negated))issue('returnBy',limitRows.find(x=>x.negated).raw,'已撤回这个返校截止。本次需要在什么时候返校？',undefined,'clarification');
  const repeatClauses=message.split(/[，,。；;\n]/).map(x=>x.trim()).filter(x=>/重复|复访|同一(?:基地|场馆)/.test(x));
  for(const clause of repeatClauses){
    if(/不要重复|不重复|避免重复|不要复访|不复访|不允许(?:重复|复访)/.test(clause))accept('allowRepeatSites',false);
    else if(/允许重复(?:场馆|景点|参观)?|允许复访|同一(?:基地|场馆).{0,6}(?:连续|每天)(?:实训|实践|研学)/.test(clause)&&!negatingPrefix.test(clause.split(/允许|同一/)[0]))accept('allowRepeatSites',true);
  }
  for(const clause of message.split(/[，,。；;\n]/)){
    const direct=/直接生成.{0,15}(?:草案|行程|方案)|先出.{0,8}草案|先按天数(?:出|生成|做|规划)(?:讨论)?(?:草案|方案|行程)?|暂不查票|先保留未知|跳过.{0,8}(?:分时段|逐日选择|景点选择)/.exec(clause);
    const guided=/逐日(?:选择|确认)|按天(?:选择|确认)|引导(?:我|我们).{0,6}选择/.exec(clause);
    if(direct&&!negatingPrefix.test(clause.slice(0,direct.index)))accept('planningMode','draft');
    if(guided&&!negatingPrefix.test(clause.slice(0,guided.index)))accept('planningMode','guided');
  }
  const modeQuestion=(state.awaiting?.questionSpecs||[]).some(q=>q.field==='transportMode');
  const modeClauses=message.split(/[，,。；;\n]/).map(x=>x.trim()).filter(x=>/火车|高铁|铁路|动车|飞机|航空|机票|包车|大巴|自驾|公路/.test(x)&&!/(?:车费|路费|票价|交通费|预算|元|块|博物馆|制造厂|展览馆|工业园|研学主题|研学方向)/.test(x)&&(modeQuestion||/坐|乘|搭|出行|交通|往返|去程|返程|方式|查询|对比|比较|选择|优先|考虑|可以|都行|改为|改成|采用|自驾|包车/.test(x)));
  const modePositive=(clause,m)=>!negatingPrefix.test(clause.slice(0,m.index))&&!/^(?:(?:我们|我)\s*)?(?:不坐|不乘|不考虑|不要|不选)/.test(clause.slice(m.index+m[0].length));
  const modes=modeClauses.filter(x=>[...x.matchAll(/火车|高铁|铁路|动车|飞机|航空|机票|包车|大巴|自驾|公路/g)].some(m=>modePositive(x,m)));
  if(modes.length)accept('transportMode',modes.join('；'));
  const excludedModes=modeClauses.filter(x=>[...x.matchAll(/火车|高铁|铁路|动车|飞机|航空|机票|包车|大巴|自驾|公路/g)].some(m=>!modePositive(x,m)));
  if(excludedModes.length)accept('preference',[...new Set([...(state.requirements.preference||[]),...excludedModes])]);
  if(!modes.length&&excludedModes.some(x=>[...x.matchAll(/火车|高铁|铁路|动车|飞机|航空|机票|包车|大巴|自驾|公路/g)].some(m=>state.requirements.transportMode?.includes(m[0]))))clears.add('transportMode');
  if(/(?:取消|清空|去掉)(?:原来|以前|之前|所有|全部)?(?:的)?(?:偏好|其他要求)/.test(message))accept('preference',[]);
  // Upgrade an older partially recorded date on the next turn without guessing
  // its month. Keep the original phrase in pendingClarifications.
  const oldPartial=/^\s*([0-9]{1,2})(?:号|日)(?:出发)?\s*$/.exec(state.requirements.travelDate||'');
  if(oldPartial&&!pending.travelDate)issue('travelDate',state.requirements.travelDate,`你说的“${oldPartial[1]}号”是几月${oldPartial[1]}号？可以直接填写完整出发日期。`,undefined,'partial_date');
  const unknownPattern=/(?:还?没(?:有)?定|未定|待定|不确定|不知道|暂不确定|暂时不定)/;
  const dateQuestions=(state.awaiting?.questionSpecs||[]).filter(q=>DEFERABLE_DATES.includes(q.field)),declaredUnknownDates=new Set(separated.unknownFields.filter(field=>DEFERABLE_DATES.includes(field)));
  for(const clause of message.split(/[，,。；;\n]/).map(x=>x.trim()).filter(x=>unknownPattern.test(x))){
    const explicit=[];
    for(const[field,label]of [['travelDate',/出发|去程|启程/],['returnDate',/返程(?!时刻)|回程|实际返程/],['activityStartDate',/第一(?:个)?研学日|研学开始|研学首日|开始研学/],['arrivalAt',/抵达|到达|到站|落地/],['departureAt',/离开|返程时刻/]])if(label.test(clause))explicit.push(field);
    const generic=/日期|时间|哪天|什么时候/.test(clause),bareUnknown=/^(?:都|全部|全都|两个|这些)?(?:还|暂时|暂且|目前|暂)?(?:没有定|没定|未定|不确定|不知道)[。！!\s]*$/.test(clause);
    let targets=explicit;
    if(!targets.length&&/所有日期|全部日期|所有时间/.test(clause))targets=DEFERABLE_DATES;
    else if(!targets.length&&(generic||bareUnknown)){
      if(dateQuestions.length===1)targets=[dateQuestions[0].field];
      else if(dateQuestions.length>1&&(/都|全部|全都|两个|这些/.test(clause)||generic))targets=dateQuestions.map(q=>q.field);
      else if(generic)targets=['travelDate'];
    }
    for(const field of targets){
      if(facts[field]!==undefined||facts[field+'Exact']!==undefined)continue;
      declaredUnknownDates.add(field);unknown[field]=true;delete pending[field];fieldFamily(field).forEach(k=>clears.add(k));
    }
  }
  const locationCorrection=/不是[^，,。；;]{0,20}(?:出发|出发地)[，,。\s]*(?:是|改)|出发地.{0,5}(?:改为|改成|更正)/.test(message);
  for(const [field,pattern]of Object.entries({travelDate:/(?:日期|时间|哪天|出发时间).{0,5}(?:还?没(?:有)?定|未定|待定|不定|不确定|不知道)/,groupSize:/(?:人数|多少人).{0,5}(?:还?没(?:有)?定|未定|待定|不定|不确定|不知道)/,budget:/(?:预算|费用).{0,5}(?:还?没(?:有)?定|未定|待定|不定|不确定|不知道)/,destination:/(?:目的地|去哪).{0,5}(?:还?没(?:有)?定|未定|待定|不定|不确定|不知道)/})){
    if(field==='travelDate')continue; // Date unknowns above respect their semantic role.
    if(field==='budget'&&!message.split(/[，,。；;\n]/).some(clause=>pattern.test(clause)&&wholeBudgetMarker(clause)))continue;
    if(pattern.test(message)){fieldFamily(field).forEach(k=>clears.add(k));unknown[field]=true;delete pending[field];if(field==='budget'){clears.add('budgetLimit');clears.add('budgetBasis');unknown.budgetBasis=true;delete pending.budgetBasis;}if(field==='destination')facts.destinationUndecided=true;}
  }
  if(unknownPattern.test(message)&&state.awaiting?.questionSpecs?.length===1){
    const field=state.awaiting.questionSpecs[0].field;if(['groupSize','budgetBasis'].includes(field)){fieldFamily(field).forEach(k=>clears.add(k));unknown[field]=true;delete pending[field];}
  }

  const cityMatches=[];
  const plausibleCity=value=>typeof value==='string'&&/^[\u4e00-\u9fff]{2,16}$/.test(value)&&!/(?:博物馆|博物院|纪念馆|场馆|展馆|公园|景区|基地|园区|车间|工作室|酒店|旅店|餐厅|学校|大学|学院|校门|车站|机场|大厦|广场|中心|教室|这里|那里|当地|哪里|今天|明天|周末|馆$)/.test(value);
  for(const m of message.matchAll(/(?:从|自)([\u4e00-\u9fff]{2,16}?)(?:出发)?(?:去|到|前往)([\u4e00-\u9fff]{2,16}?)(?=[，,。；;\s]|(?:研学|旅游|游玩|玩|$))/g)){
    const before=message.slice(0,m.index).split(/[，,。；;\n]/).at(-1),after=message.slice(m.index+m[0].length).split(/[，,。；;\n]/)[0];
    if(negatingPrefix.test(before)||/返程|回程|返校|回校|返回学校/.test(before+m[2]+after)||/多远|怎么走|要多久|是否|吗|[?？]/.test(m[2]+after))continue;
    if(plausibleCity(m[1]))cityMatches.push(m[1]);
    if(plausibleCity(m[2]))accept('destination',canonicalCity(m[2]));
  }
  for(const m of message.matchAll(/(?:从|自|^|[，,。\s])([\u4e00-\u9fff]{2,12})(?:出发|启程|动身)/g)){
    if(/^(?:不是|不要|不从|不想)/.test(m[1]))continue;
    let raw=m[1].replace(/^(?:我们|我|打算|计划|是|改成|改为)/,'');
    if(/^(?:后台|后天|明天|大后天|今天|这里|学校|当地|哪里|那天|周末)$/.test(raw)||/^(?:下|本|这)?周/.test(raw))continue;
    cityMatches.push(raw);
  }
  const origins=[...new Set(cityMatches.map(canonicalCity))];
  if(origins.length>1&&!locationCorrection)issue('departCity',cityMatches.join('、'),`你提到了${origins.map(x=>'“'+x+'”').join('和')}出发，本次实际从哪座城市出发？`,undefined,'conflict');
  else if(cityMatches.length){const raw=cityMatches[cityMatches.length-1];if(CITY_TYPOS[raw])issue('departCity',raw,`你写的“${raw}”是指“${CITY_TYPOS[raw]}”吗？`,CITY_TYPOS[raw],'typo');else{accept('departCity',canonicalCity(raw));if(!knownCities.has(canonicalCity(raw)))strong.delete('departCity');}}
  if(!cityMatches.length&&(state.awaiting?.questionSpecs||[]).some(q=>q.field==='departCity')){
    const initial=/^\s*([\u4e00-\u9fff]{2,12})(?=[，,\s]|$)/.exec(message)?.[1];
    if(initial&&knownCities.has(canonicalCity(initial)))accept('departCity',canonicalCity(initial));
  }
  for(const destination of message.matchAll(/(?:目的地(?:选|是|为|改成|改为)?|(?:想|打算|计划)?去)([\u4e00-\u9fff]{2,10}?)(?=[，,。\s]|(?:研学|旅游|游玩|玩|待|住|$))/g)){
    if(/(?:不|别|不要|不是|不想|不能)\s*$/.test(message.slice(Math.max(0,destination.index-4),destination.index)))continue;
    if(knownCities.has(canonicalCity(destination[1])))accept('destination',canonicalCity(destination[1]));
  }
  const clauseCities=[...new Set(message.split(/[，,。；;\n]/).map(x=>destinationChoice({...state,awaiting:null},x.trim())).filter(Boolean))];
  const chosenCity=destinationChoice(state,message)||(clauseCities.length===1?clauseCities[0]:null);
  if(chosenCity){if(CITY_TYPOS[chosenCity])issue('destination',chosenCity,`你写的“${chosenCity}”是指“${CITY_TYPOS[chosenCity]}”吗？`,CITY_TYPOS[chosenCity],'typo');else accept('destination',chosenCity);}
  if(clauseCities.length>1){delete facts.destination;strong.delete('destination');issue('destination',clauseCities.join('、'),`你提到了${clauseCities.join('和')}，这次选择哪座城市？`,undefined,'alternatives');}

  const dateTypo=/(后台|明田|后田)(?:\s*)(?:出发(?!地)|启程|动身|走)/.exec(message);
  let dates=dateEvidence(message,{state});
  const rejectedDates=dateEvidence(message,{includeNegated:true,state}).filter(x=>!affirmativeOccurrence(message,x.raw));
  const partial=pending.travelDate?.kind==='partial_date'?/^([0-9]{1,2})(?:号|日)/.exec(pending.travelDate.raw):null;
  const monthReply=partial&&/^\s*((?:[0-9]{4}年)?[0-9]{1,2}月|(?:本|这|下|下下)个?月)\s*[。!！]?\s*$/.exec(message);
  if(monthReply)dates=dateEvidence(monthReply[1]+partial[1]+'号');
  const correcting=/(?:日期|时间|出发).{0,5}(?:改成|改为|更正)|(?:改成|改为|更正)[^，,。；;]{0,20}(?:出发|启程)|不是[^，,。；;]{0,20}(?:天|周[一二三四五六日天])[，,\s]+(?:是|而是)/.test(message);
  if(dateTypo){const suggestion={后台:'后天',明田:'明天',后田:'后天'}[dateTypo[1]];issue('travelDate',dateTypo[0],`你说的“${dateTypo[0]}”是指“${suggestion}出发”吗？`,suggestion,'typo');}
  else if(!dates.length&&rejectedDates.length&&(!state.requirements.travelDate||rejectedDates.some(x=>state.requirements.travelDate.includes(x.raw))))issue('travelDate',rejectedDates[0].raw,'已撤回这个出发时间，本次实际什么时候出发？',undefined,'clarification');
  else if(dates.some(x=>!x.valid)){const invalid=dates.find(x=>!x.valid);issue('travelDate',invalid.raw,`“${invalid.raw}”不是有效日期，请确认实际出发日期。`,undefined,'invalid');}
  else if(dates.some(x=>x.partialDay)){const d=dates.find(x=>x.partialDay);issue('travelDate',d.raw,`你说的“${d.raw}”是几月${Number(/\d+/.exec(d.raw)[0])}号？可以直接填写完整出发日期。`,undefined,'partial_date');}
  else if(dates.length){
    const unique=[...new Set(dates.map(x=>x.value))];
    // A date range describes the departure's first day; alternatives do not.
    const between=dates.length>1?message.slice(dates[0].index+dates[0].raw.length,dates[1].index):'';
    const range=/到|至|—|~|～/.test(between)||/周六(?:和|、|\s)*周[日天]/.test(message);
    if(unique.length>1&&!correcting&&!range)issue('travelDate',dates.map(x=>x.raw).join('、'),`你提到了${unique.map(x=>'“'+x+'”').join('、')}，准备哪一天出发？`,undefined,'alternatives');
    else accept('travelDate',(correcting?dates[dates.length-1]:dates[0]).value);
  }

  const counts=(pattern)=>[...message.matchAll(pattern)].map(m=>({raw:m[0],value:numberValue(m[1]),index:m.index,negated:negatingPrefix.test(message.slice(Math.max(0,m.index-12),m.index))}));
  const days=counts(new RegExp(`(${NUMBER})\\s*天`,'g')).filter(m=>{
    const before=message.slice(0,m.index).split(/[，,。；;\n]/).at(-1),after=message.slice(m.index+m.raw.length).split(/[，,。；;\n]/)[0];
    if(/(?:第|每)\s*$/.test(before)||/^\s*(?:车程|路程|课程|上课|培训|住宿|住店)/.test(after))return false;
    const purpose=[...before.matchAll(/研学|游玩|行程|总时长|总天数|净玩|纯玩/g)].at(-1)?.index??-1,local=[...before.matchAll(/住宿|住店|车程|路程|课程|培训|上课/g)].at(-1)?.index??-1;
    return local<=purpose;
  });
  if(!days.length){for(const m of message.matchAll(new RegExp(`(?:研学|游玩|安排|时长|行程)\\s*(${NUMBER})\\s*日(?:游)?`,'g')))days.push({raw:m[0],value:numberValue(m[1])});}
  const localPeople=(index,raw)=>{
    const before=message.slice(0,index).split(/[，,。；;\n]/).at(-1),after=message.slice(index+raw.length).split(/[，,。；;\n]/)[0];
    return /(?:预约|预订|预定|订票|报名|接待|名额|容量|每间|每车|(?:学生|教师|老师|男生|女生)人数)[^，,。；;\n]{0,12}$/.test(before)||/(?:不要|别|不用|先不|暂不|不想)(?:修改|调整|更正|改)(?:总|团队)?人数(?:改为|改成|为|是|改)?\s*$/.test(before)||!/师生|学生|教师|老师/.test(raw)&&/^\s*(?:已)?(?:预约|预订|预定|订票|报名)/.test(after);
  };
  const people=counts(new RegExp(`([+负-]?${NUMBER})\\s*(?:名(?:师生|学生|老师|教师)?|位(?:师生|学生|老师|教师)?|人(?!均))`,'g')).filter(x=>!localPeople(x.index,x.raw));
  for(const m of message.matchAll(new RegExp(`人数\\s*(?:(为|是|改为|改成|改|更正为|调整为|调整到|约)\\s*)?([+负-]?${NUMBER})(?:\\s*(到|至|—|~|～|-)\\s*([+负-]?${NUMBER}))?`,'g'))){
    const labelPrefix=message.slice(0,m.index).split(/[，,。；;\n]/).at(-1);
    if(localPeople(m.index,m[0])||/(?:学生|教师|老师|男生|女生|预约|预订|预定|报名|接待)\s*$/.test(labelPrefix)||/(?:不要|别|不用|先不|暂不|不想)(?:修改|调整|更正|改)\s*$/.test(labelPrefix)||/^\s*(?:年|月|日|号|天|元|块|公里)/.test(message.slice(m.index+m[0].length)))continue;
    const end=m.index+m[0].length;
    for(let i=people.length-1;i>=0;i--)if(people[i].index>=m.index&&people[i].index<end)people.splice(i,1);
    people.push({raw:m[0],value:numberValue(m[2]),index:m.index,negated:negatingPrefix.test(message.slice(Math.max(0,m.index-12),m.index)),explicitGroupCorrection:/改|更正|调整/.test(m[1]||''),...(m[3]?{range:true}:{})});
  }
  people.sort((a,b)=>a.index-b.index);
  if(!days.length)days.push(...counts(new RegExp(`天数(?:为|是|改为|改成)?\\s*(${NUMBER})`,'g')));
  for(const [field,values,label]of[['tripDays',days,'天数'],['groupSize',people,'人数']]){
    if(!values.length)continue;
    const positive=values.filter(x=>!x.negated),usable=positive.filter(x=>Number.isSafeInteger(x.value)&&x.value>0&&x.value<=10000);
    const groupCorrection=field==='groupSize'?positive.filter(x=>x.explicitGroupCorrection).at(-1):null;
    if(groupCorrection){
      if(groupCorrection.range)issue(field,groupCorrection.raw,`人数“${groupCorrection.raw}”仍是范围，请明确本次采用的总人数。`,undefined,'range');
      else if(!Number.isSafeInteger(groupCorrection.value)||groupCorrection.value<=0||groupCorrection.value>10000)issue(field,groupCorrection.raw,`请确认人数的具体正整数；我收到的是“${groupCorrection.raw}”。`,undefined,'invalid');
      else if(positive.some(x=>x.index>groupCorrection.index&&!/学生|老师|教师/.test(x.raw)&&x.value!==groupCorrection.value))issue(field,positive.map(x=>x.raw).join('、'),'更正人数后又出现了不同总数，请明确最终采用的总人数。',undefined,'conflict');
      else accept(field,groupCorrection.value);
      continue;
    }
    const labeledRange=positive.find(x=>x.range);
    if(labeledRange){issue(field,labeledRange.raw,`${label}“${labeledRange.raw}”仍是范围，请明确采用的整数。`,undefined,'range');continue;}
    if(!positive.length){
      if(!state.requirements[field]||values.some(x=>x.value===state.requirements[field]))issue(field,values.map(x=>x.raw).join('、'),`已撤回这个${label}。本次实际${label}是多少？`,undefined,'clarification');
      continue;
    }
    const unit=field==='tripDays'?'天':'(?:人|名(?:师生|学生|老师|教师)?|位(?:师生|学生|老师|教师)?)';
    const corrected=new RegExp(`不是\\s*${NUMBER}\\s*${unit}[^；;。]{0,10}(?:是|而是)\\s*${NUMBER}\\s*${unit}`).test(message)||new RegExp(`${label}[^，,。；;]{0,6}(?:改为|改成|更正)`).test(message)||new RegExp(`${NUMBER}\\s*${unit}\\s*(?:改为|改成|改)\\s*${NUMBER}\\s*${unit}`).test(message)||new RegExp(`${NUMBER}\\s*${unit}[，,\\s]*不对[，,\\s]*(?:是|应为)?\\s*${NUMBER}\\s*${unit}`).test(message);
    const total=field==='groupSize'?usable.find(x=>/师生/.test(x.raw)):null;
    const students=usable.filter(x=>/学生/.test(x.raw)),teachers=usable.filter(x=>/老师|教师/.test(x.raw));
    if(usable.length!==positive.length)issue(field,positive.map(x=>x.raw).join('、'),`请确认${label}的具体整数；我收到的是“${positive.map(x=>x.raw).join('、')}”。`,undefined,'invalid');
    else if(total&&/其中|包含|包括|含/.test(message))accept(field,total.value);
    else if(field==='groupSize'&&students.length===1&&teachers.length===1&&usable.length===2&&!/其中|包含|包括|含/.test(message))accept(field,students[0].value+teachers[0].value);
    else if(new Set(usable.map(x=>x.value)).size>1&&!corrected)issue(field,values.map(x=>x.raw).join('、'),`${label}出现了${usable.map(x=>x.value).join('和')}两个值，请确认本次采用哪个。`,undefined,'conflict');
    else accept(field,(corrected?usable[usable.length-1]:usable[0]).value);
  }
  for(const [field,unit,label]of[['tripDays','天','天数'],['groupSize','人','人数']]){
    const range=new RegExp(`(${NUMBER})\\s*(?:到|至|—|~|～|-)\\s*(${NUMBER})\\s*${unit}`).exec(message);
    if(range){delete facts[field];strong.delete(field);issue(field,range[0],`你给的${label}是“${range[0]}”这个范围。要先按多少${unit}做初步方案？`,undefined,'range');}
  }
  const basisAnswers=state.pendingClarifications?.budgetBasis?budgetBasisAnswers(message):[],timeMessage=basisAnswers.slice().sort((a,b)=>b.start-a.start).reduce((text,row)=>text.slice(0,row.start)+' '.repeat(row.end-row.start)+text.slice(row.end),message);
  const transportClauses=timeMessage.split(/[，,。；;\n]/).filter(x=>!/(?:预算|费用|车费|路费|票价|门票|交通费|元|块)/.test(x)||/(?:往返|来回|交通|路上|路程|车程)时间/.test(x)),timeText=transportClauses.filter(x=>!/是否|算不算|包不包括|包不包含|含不含|吗|还没定|未定|不确定/.test(x)).join('，');
  const negativeTime=/(?:不含|不包括|不包含|不算|不计|不计算|除去|扣除|去掉).{0,6}(?:往返|来回|交通|路程|路上|车程)|(?:往返|来回|交通|路程|路上|车程).{0,6}(?:不算|不计|不包含|另外算|另算)|(?:纯玩|净玩)\s*[0-9一二两三四五六七八九十]*天/.test(timeText);
  const positivePattern=/(?:含|包括|包含|计入|算上|加上).{0,6}?(?:往返|来回|交通|路程|路上|车程)|(?:往返|来回|交通|路程|路上|车程).{0,7}?(?:计入|算在|包含在|包括在|算作|算进去|算在内|也算)|(?:天|日)(?:里|内).{0,3}?(?:有|包含)(?:往返|来回)/g;
  const positiveTime=[...timeText.matchAll(positivePattern)].some(m=>!/(?:不|别|不要)\s*$/.test(timeText.slice(0,m.index)));
  if(negativeTime&&positiveTime){
    const parts=timeText.split(/改为|改成|更正为|而是|[，,]\s*是/),last=parts.at(-1),lastNegative=/(?:不含|不包括|不包含|不算|不计).{0,6}(?:往返|来回|交通|路程|路上|车程)/.test(last);
    if(parts.length>1)accept('travelTimeIncluded',!lastNegative);
    else issue('travelTimeIncluded',message,'往返口径出现了相反表述：这些天最终包含往返，还是只算研学时间？',undefined,'conflict');
  }else if(negativeTime)accept('travelTimeIncluded',false);else if(positiveTime)accept('travelTimeIncluded',true);
  else if(transportClauses.some(x=>/(?:往返|来回|交通|路程)/.test(x)&&/是否|算不算|包不包括|包不包含|含不含|吗|还没定|未定|不确定/.test(x)))issue('travelTimeIncluded',message,'这几天的口径还未确定：包含往返交通，还是只算研学时间？',undefined,'basis');

  const moneyClauses=message.split(/[，,。；;\n]/).map(x=>financialClause(x.trim(),state)).filter(Boolean),positiveMoney=moneyClauses.filter(x=>!x.negative);
  if(moneyClauses.length&&!positiveMoney.length){
    issue('budget',moneyClauses.map(x=>x.raw).join('，'),'已撤回这个预算。本次希望按多少预算规划？',undefined,'clarification');clears.add('budgetLimit');clears.add('budgetBasis');
  }
  if(positiveMoney.length&&!clears.has('budget')){
    const corrected=/预算.{0,8}(?:改为|改成|更正)|把预算.{0,8}改成|不是.{0,25}(?:而是|改为|改成)/.test(message),clauses=corrected?[positiveMoney.at(-1)]:positiveMoney;
    const selected=clauses[0],raw=clauses.map(x=>x.raw).join('；'),per=clauses.some(x=>x.per),total=clauses.some(x=>x.total);
    accept('budget',raw);clears.add('budgetLimit');
    const amounts=[...new Set(clauses.map(x=>numberValue(x.amountRaw)))];
    if(amounts.length>1&&!(per&&total)){delete facts.budget;strong.delete('budget');issue('budget',raw,'本轮给出了不同预算金额，请确认本次采用哪一个。',undefined,'conflict');}
    else{
      const cap=new RegExp(`(?:不超过|不高于|上限(?:为|是)?|最多|至多)\\s*(${NUMBER})\\s*(元|块)?|(${NUMBER})\\s*(?:元|块)?(?:以内|以下)`).exec(selected.fragment);
      if(cap&&!/每日|每天/.test(selected.fragment)){const value=numberValue(cap[1]||cap[3]);if(value!==null)accept('budgetLimit',value);}
    }
    if(per&&total)issue('budgetBasis',raw,'你同时给出了人均和团体金额，本次以哪一种预算口径为准？',undefined,'basis');
    else if(per)accept('budgetBasis','per_person');else if(total)accept('budgetBasis','group_total');
    else if(['per_person','group_total'].includes(state.requirements.budgetBasis))accept('budgetBasis',state.requirements.budgetBasis);
    else {clears.add('budgetBasis');issue('budgetBasis',raw,`你说的“${raw}”是每人预算，还是全团总预算？`,undefined,'basis');}
  }else if(state.pendingClarifications?.budgetBasis){
    const choices=[...new Set(basisAnswers.map(x=>x.basis))];
    if(choices.length===1)accept('budgetBasis',choices[0]);
    else if(choices.length>1)issue('budgetBasis',basisAnswers.map(x=>x.raw).join('、'),'你同时回答了人均和全团总额，请明确本次采用哪一种预算口径。',undefined,'basis');
  }

  const binary=(state.awaiting?.questionSpecs||[]).filter(q=>q.kind==='confirm'||q.kind==='boolean');
  for(const p of Object.values({...pending})){
    if(typeof p.suggestion!=='string')continue;
    if(message.trim()===p.suggestion||(/^(?:是|对|没错|确认|就用|选)/.test(message)&&message.includes(p.suggestion)))accept(p.field,p.suggestion);
    else if(new RegExp('^(?:不是|不对|不要)').test(message)&&message.includes(p.suggestion)){delete pending[p.field];fieldFamily(p.field).forEach(k=>clears.add(k));}
  }
  const single=state.awaiting?.questionSpecs?.length===1?state.awaiting.questionSpecs[0]:null;
  if(single&&['tripDays','groupSize'].includes(single.field)&&new RegExp(`^${NUMBER}[。!！\\s]*$`).test(message)){const n=numberValue(message.replace(/[。!！\s]/g,''));if(Number.isSafeInteger(n)&&n>0&&n<=10000)accept(single.field,n);}
  const inclusionAnswer=/^(?:(?:是的|对|对的)[，,\s]*)?(?:都)?(?:包含|包括|含|算|算上|计入|算在内)[。！!\s]*$/.test(message),exclusionAnswer=/^(?:不包含|不包括|不含|不算|另算)[。！!\s]*$/.test(message);
  const shortClause=/^\s*(?:(?:是的|对的|对)[，,\s]*)?((?:不包含|不包括|不含|不算|另算)|(?:都)?(?:包含|包括|算上|计入|算在内|含|算))(?=$|[，,。；;！!\s]|注重|侧重|偏重|重点)/.exec(message);
  const shortRest=shortClause?message.slice(shortClause[0].length).replace(/^[，,。；;！!\s]+/,''):'';
  const directionQuestion=(state.awaiting?.questionSpecs||[]).some(q=>q.field==='studyDirection');
  const independentDirection=shortRest&&!/预算|餐费|交通费|元|块|人数|住宿|往返/.test(shortRest)&&/^(?:注重|侧重|偏重|重点|(?:研学)?方向|培养|锻炼|提升|综合比较|历史|文化|工业|生态|科技|动手|实践|红色)/.test(shortRest);
  if((inclusionAnswer||exclusionAnswer||(shortClause&&independentDirection))&&binary.some(q=>q.field==='travelTimeIncluded'))accept('travelTimeIncluded',shortClause?!/^(?:不|另)/.test(shortClause[1]):inclusionAnswer);
  else if(affirmative.test(message)||negative.test(message)){
    const yes=affirmative.test(message);
    if(binary.length===1){const q=binary[0],p=pending[q.field];
      if(q.field==='travelTimeIncluded'&&!p)accept(q.field,yes);
      else if(p&&p.suggestion!==undefined){if(yes)accept(q.field,p.suggestion);else{delete pending[q.field];fieldFamily(q.field).forEach(k=>clears.add(k));}}
      else ambiguousConfirmation=true;
    }else ambiguousConfirmation=true;
  }
  const directionText=independentDirection?shortRest:message.trim();
  const directionParts=directionText.split(/[，,。；;\n]/).map(x=>x.trim()).map(x=>{
    if(!/^(?:研学)?方向/.test(x))return x;
    return x.split(/(?=人数|总人数|预算|人均|每人|返校|回校|出发(?:地|时间|日期)?|目的地|(?:包含|包括|不含|不包含|不包括)往返)/)[0].trim();
  }).filter(x=>/^(?:注重|侧重|偏重|重点(?:是|在)?|培养|锻炼|提升|(?:研学)?方向(?:是|为|：|:)?)[:：\s]*[^，,。；;]{1,40}$/.test(x)&&!/^(?:研学)?方向(?:是|为|[:：\s])*(?:未定|没定|还没定|不确定|不知道|不要|不想|取消|无要求)/.test(x)&&!/(?:\d+\s*(?:元|块|人|名|天)|出发|返校|到校)/.test(x));
  const directionCorrection=directionParts.findLastIndex(x=>/^(?:研学)?方向\s*(?:改为|改成|更正为|调整为|换成|换为)/.test(x));
  if(directionParts.length)accept('studyDirection',[...new Set(directionParts.slice(directionCorrection<0?0:directionCorrection))].join('；'));
  else if(directionQuestion&&/^综合比较[。！!\s]*$/.test(directionText))accept('studyDirection',directionText.replace(/[。！!]+$/,''));
  else if(directionQuestion&&directionText.length<=60&&!/出发|返校|预算|费用|人数|往返|包含|包括|不去|不要|不想/.test(directionText)&&/培养|锻炼|提升|动手|实践|历史|文化|工业|生态|科技|红色/.test(directionText))accept('studyDirection',directionText.replace(/[。！!]+$/,''));
  // Explicitly referring to the original value is a confirmation of that value.
  if(/^(?:还是|沿用|按|用)(?:原来|之前|上次)(?:的)?(?:日期|时间|出发地|目的地|人数|天数)?[。！!\s]*$/.test(message)){
    const values=Object.values(pending).filter(p=>Object.keys(p.previous||{}).length);
    if(values.length===1){for(const[k,v]of Object.entries(values[0].previous))accept(k,v);delete pending[values[0].field];}else ambiguousConfirmation=true;
  }
  const draftRequest=/先出.{0,8}草案|先按天数(?:出|生成|做|规划)(?:讨论)?(?:草案|方案|行程)?|暂不查票|先保留未知/.exec(message);
  const explicitlyDraft=draftRequest&&!negatingPrefix.test(message.slice(0,draftRequest.index)),draftMode=facts.planningMode==='draft'||state.requirements.planningMode==='draft';
  for(const field of DEFERABLE_DATES){
    if(facts[field]!==undefined||facts[field+'Exact']!==undefined){delete deferred[field];continue;}
    if(HARD_DATE_KINDS.has(pending[field]?.kind)&&!declaredUnknownDates.has(field)){delete deferred[field];continue;}
    const missing=['travelDate','returnDate','activityStartDate'].includes(field)?!travelDates.exactDate(state.requirements[field+'Exact']):!state.requirements[field];
    if(explicitlyDraft&&missing||draftMode&&declaredUnknownDates.has(field))deferred[field]=true;
  }
  return {facts,clearFields:[...clears].filter(k=>facts[k]===undefined),pending,unknown,deferredFields:deferred,strongFields:[...strong],resolvedFields:resolved,ambiguousConfirmation};
}

function modelClarifications(state, data, message) {
  const clear=new Set();state.pendingClarifications||={};
  for(const item of Array.isArray(data.clarifications)?data.clarifications.slice(0,4):[]){
    if(!item||!FIELD_LABELS[item.field]||typeof item.raw!=='string'||!item.raw||!message.includes(item.raw)||typeof item.question!=='string'||item.question.length>180)continue;
    if(state.turnInterpretation?.strongFields?.includes(item.field)||state.pendingClarifications[item.field])continue;
    if(DEFERABLE_DATES.includes(item.field)&&(state.turnInterpretation?.deferredFields?.[item.field]||state.deferredFields?.[item.field])&&state.unknownFields?.[item.field])continue;
    if(!['typo','conflict','alternatives','invalid','basis'].includes(item.kind))continue;
    const suggestion=['string','number','boolean'].includes(typeof item.suggestion)?item.suggestion:undefined;
    state.pendingClarifications[item.field]={field:item.field,raw:item.raw,question:item.question,kind:item.kind,...(suggestion!==undefined?{suggestion}:{}),previous:Object.fromEntries(fieldFamily(item.field).filter(k=>state.requirements[k]!==undefined).map(k=>[k,state.requirements[k]]))};
    fieldFamily(item.field).forEach(k=>clear.add(k));
  }
  return [...clear];
}

function guardedPatch(state, patch, message) {
  const out=patch&&typeof patch==='object'&&!Array.isArray(patch)?{...patch}:{};
  delete out.travelDateExact; // Derived from an explicit valid date by Store.
  for(const field of Object.keys(state.pendingClarifications||{}))for(const k of fieldFamily(field))delete out[k];
  for(const field of Object.keys(state.unknownFields||{}))if(state.unknownFields[field])delete out[field];
  for(const [field,value]of Object.entries(state.turnInterpretation?.facts||{}))out[field]=value;
  for(const field of ['departCity','destination','returnBy'])if(typeof out[field]==='string'&&!message.includes(out[field])&&!Object.entries(ALIASES).some(([raw,value])=>value===out[field]&&message.includes(raw))&&!state.turnInterpretation?.resolvedFields?.includes(field))delete out[field];
  if(out.groupSize!==undefined&&!state.turnInterpretation?.strongFields?.includes('groupSize'))delete out.groupSize;
  if(out.tripDays!==undefined&&!state.turnInterpretation?.strongFields?.includes('tripDays'))delete out.tripDays;
  if(out.budgetBasis!==undefined&&!state.turnInterpretation?.strongFields?.includes('budgetBasis'))delete out.budgetBasis;
  if(out.budgetLimit!==undefined&&!state.turnInterpretation?.strongFields?.includes('budgetLimit'))delete out.budgetLimit;
  if(out.budget!==undefined&&!state.turnInterpretation?.strongFields?.includes('budget'))delete out.budget;
  if(out.travelTimeIncluded!==undefined&&!state.turnInterpretation?.strongFields?.includes('travelTimeIncluded'))delete out.travelTimeIncluded;
  if(out.transportMode!==undefined&&!state.turnInterpretation?.strongFields?.includes('transportMode'))delete out.transportMode;
  for(const field of ['activityStartDate','activityStartDateExact','returnDate','returnDateExact','arrivalAt','departureAt'])if(out[field]!==undefined&&!state.turnInterpretation?.strongFields?.includes(field))delete out[field];
  for(const field of ['allowRepeatSites','planningMode'])if(out[field]!==undefined&&!state.turnInterpretation?.strongFields?.includes(field))delete out[field];
  if(out.destinationUndecided!==undefined&&state.turnInterpretation?.facts?.destinationUndecided===undefined)delete out.destinationUndecided;
  for(const field of ['transportMode','studentStage','schoolNameOrAddress','studyDirection','returnBy','travelDate','activityStartDate','returnDate','arrivalAt','departureAt']){
    if(out[field]!==undefined&&!state.turnInterpretation?.resolvedFields?.includes(field)&&!affirmativeOccurrence(message,out[field]))delete out[field];
  }
  if(out.preference!==undefined&&!state.turnInterpretation?.strongFields?.includes('preference')){
    const literal=Array.isArray(out.preference)?out.preference.filter(x=>typeof x==='string'&&affirmativeOccurrence(message,x)):[];
    if(!literal.length)delete out.preference;
    else out.preference=[...new Set([...(Array.isArray(state.requirements.preference)?state.requirements.preference:[]),...literal])];
  }
  if(typeof out.travelDate==='string'&&!message.includes(out.travelDate)&&!state.turnInterpretation?.resolvedFields?.includes('travelDate'))delete out.travelDate;
  if(typeof out.travelDate==='string'&&dateEvidence(out.travelDate).some(d=>d.partialDay))delete out.travelDate;
  if(typeof out.travelDate==='string'&&!state.turnInterpretation?.strongFields?.includes('travelDate')){
    const index=message.indexOf(out.travelDate),before=index>=0?message.slice(0,index).split(/[，,。；;\n]/).at(-1):'',after=index>=0?message.slice(index+out.travelDate.length).split(/[，,。；;\n]/)[0]:'';
    const consumed=travelDates.dateRoleSpans(message,state).some(x=>x.role!=='outbound'&&index<x.end&&index+out.travelDate.length>x.start);
    if(consumed)delete out.travelDate;
    if(/(?:返校|返程|回校|到校)(?:时间|日期)?[为是：:\s]*$/.test(before)||(/返校|返程|回校|到校/.test(after)&&!/出发|启程|动身/.test(after)))delete out.travelDate;
  }
  if(typeof out.budget==='string'&&!message.includes(out.budget))delete out.budget;
  if(/^(?:研学|师生研学|研学旅行|旅游|出游|旅行|游玩)$/.test(out.studyDirection||''))delete out.studyDirection;
  for(const field of Object.keys(state.pendingClarifications||{}))for(const k of fieldFamily(field))delete out[k];
  return out;
}

function dateQuestionExample(question,field){
  if(typeof question!=='string'||/例如|示例/.test(question)||!/完整年月日|明确到年月日|哪一年|补充年份/.test(question))return question;
  const target=field||(/返校|到校截止/.test(question)?'returnBy':/抵达|到达目的地/.test(question)?'arrivalAt':/离开目的地/.test(question)?'departureAt':/第一研学日|第一.*研学|研学.*开始/.test(question)?'activityStartDate':/返程|返回日期/.test(question)?'returnDate':/去程|启程|出发/.test(question)?'travelDate':'');
  const examples={
    travelDate:'例如：“2026年11月16日出发”或“2026-11-16出发”。这里指从出发地启程的日期。',
    returnDate:'例如：“2026年11月18日从目的地返程”或“2026-11-18返程”。这里指返程发车的日期，不是返校截止。',
    activityStartDate:'例如：“第一研学日是2026年11月17日”。这里指正式开展研学活动的第一天。',
    arrivalAt:'例如：“2026年11月16日10:00抵达目的地”。',
    departureAt:'例如：“2026年11月18日15:00离开目的地”。',
    returnBy:'例如：“2026年11月18日18:00前返校”。这里指抵达学校的截止时间。'
  };
  return examples[target]?question+'\n'+examples[target]+'以上仅演示格式，请填写你的实际日期。':question;
}

function requirementQuestions(state,options={}) {
  const r=state.requirements, pending=Object.values(state.pendingClarifications||{});
  const specs=pending.map(p=>({field:p.field,kind:p.suggestion!==undefined?'confirm':'open',question:p.question}));
  const add=(field,question,kind='open')=>{if(!specs.some(q=>q.field===field))specs.push({field,kind,question});};
  if(!r.departCity)add('departCity','你们从哪个城市出发？');
  if(!r.travelDate&&!r.travelDateExact&&!state.unknownFields?.travelDate)add('travelDate','打算什么时候出发？');
  if(!r.tripDays)add('tripDays','计划安排几天？');
  if(r.tripDays&&typeof r.travelTimeIncluded!=='boolean')add('travelTimeIncluded',`这${r.tripDays}天包含往返交通时间吗？`,'boolean');
  if(!r.studyDirection)add('studyDirection','这次研学想侧重什么方向？可以自己填写，也可以回复“综合比较”。');
  const stage=options.stage||(['04'].includes(state.awaiting?.role)||state.resumeRole?.role==='04'?'transport':'');
  if(stage==='transport'){
    if(!travelDates.exactDate(r.travelDateExact))add('travelDate',`查询具体去程需要完整年月日。实际从出发地启程是哪一天${r.travelDate?'（已记录“'+r.travelDate+'”）':''}？`);
    if(r.travelTimeIncluded===false&&!travelDates.exactDate(r.returnDateExact))add('returnDate',`这${r.tripDays||'几'}天只算研学，实际从目的地出发返程是哪一天？请写完整年月日，不是返校截止。`);
  }
  if(stage==='route'&&r.travelTimeIncluded===false&&!travelDates.exactDate(r.activityStartDateExact))add('activityStartDate','这几天不含往返交通，第一研学日是哪一天？请写完整年月日；它不一定是去程出发日。');
  const conflicts=travelDates.validateTravelWindow(r).conflicts;
  if(['transport','route'].includes(stage))for(const item of conflicts)add(item.field,item.question);
  const deferred={...(state.deferredFields||{}),...(state.turnInterpretation?.deferredFields||{})};
  const selected=specs.filter(q=>!DEFERABLE_DATES.includes(q.field)||!(deferred[q.field]||r.planningMode==='draft'&&state.unknownFields?.[q.field])||conflicts.some(c=>c.field===q.field)||HARD_DATE_KINDS.has(state.pendingClarifications?.[q.field]?.kind)).slice(0,2).map(q=>({...q,question:dateQuestionExample(q.question,q.field)}));
  let prefix='';
  if(state.turnInterpretation?.ambiguousConfirmation)prefix='这句回答还不能对应到具体条件，请分别说明下面两项。\n';
  else if(pending.length){const known=[];if(r.departCity)known.push(r.departCity+'出发');if(r.tripDays)known.push('研学'+r.tripDays+'天');if(r.groupSize)known.push(r.groupSize+'名师生');if(known.length)prefix='已记录：'+known.join('，')+'。\n';}
  return {specs:selected,reply:prefix+selected.map(q=>q.question).join('\n')};
}

module.exports={analyzeTurn,modelClarifications,guardedPatch,requirementQuestions,numberValue,dateEvidence,destinationChoice,dateQuestionExample};
