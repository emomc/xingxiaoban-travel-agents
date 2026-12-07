'use strict';

// User quantity intentions only. This module neither selects a supplier nor
// confirms a booking, price, room availability, or capacity.
const {numberValue}=require('./requirements.cjs');
const {exactDate}=require('./travel-dates.cjs');
const clone=value=>JSON.parse(JSON.stringify(value));
const KINDS=['lodging','dining','transport'];
const COUNTS=new Set(['roomCount','nightCount','mealCount','tableCount','tableMealCount','personCount','vehicleCount','tripCount']);
const LABEL={checkIn:'入住日期',checkOut:'退房日期',roomCount:'房间数',nightCount:'住宿晚数',roomType:'房型',mealCount:'全程用餐次数',tableCount:'桌数',tableMealCount:'计费桌餐总数',personCount:'每餐实际人数',vehicleCount:'车辆数',tripCount:'每辆车计费趟数',tableScope:'桌数口径',tableMealScope:'桌餐总数范围',tripCountScope:'车辆趟数口径'};
const VALUE='[+负-]?(?:[0-9]+(?:\\.[0-9]+)?|[零〇一二两三四五六七八九十百千万]+)';
const EXPR=`(${VALUE}(?:\\s*(?:到|至|或者|或|—|~|～|-)\\s*${VALUE})?)`;
const DATE='(?:[0-9]{4}[年/-][0-9]{1,2}[月/-][0-9]{1,2}(?:日|号)?|[0-9]{1,2}月[0-9]{1,2}(?:日|号)?|[0-9]{1,2}(?:日|号)|今天|明天|后天|(?:本|这|下)周[一二三四五六日天])';
const UNIT_NEEDS={room_night:['roomCount','nightCount'],per_person_night:['nightCount'],per_person_meal:['mealCount'],per_table:['tableCount'],per_table_meal:['tableMealCount'],vehicle_trip:['vehicleCount','tripCount']};
const UNIT_KIND={room_night:'lodging',per_person_night:'lodging',per_person_meal:'dining',per_table:'dining',per_table_meal:'dining',vehicle_trip:'transport'};
const int=value=>Number.isSafeInteger(value)&&value>=0&&value<=10000;
const groupSize=state=>Number.isSafeInteger(state.requirements?.groupSize)&&state.requirements.groupSize>0?state.requirements.groupSize:null;
const key=(kind,field)=>kind+'.'+field;
function ensure(state){
  if(!state.costQuantities||state.costQuantities.version!==1)state.costQuantities={version:1,groupSizeSnapshot:groupSize(state),lodging:{},dining:{},transport:{},pending:{}};
  const q=state.costQuantities;for(const kind of KINDS)q[kind]||={};q.pending||={};return q;
}
function pending(q,kind,field,raw,question,type='open'){
  q.pending[key(kind,field)]={field:'costQuantities.'+key(kind,field),kind:'quantity',type,raw:String(raw||'').slice(0,160),question};
}
function effectiveStatus(state,field,record){
  if(!record)return 'missing';
  if(COUNTS.has(field)&&record.status==='confirmed'&&record.groupSizeAtConfirmation!==null&&record.groupSizeAtConfirmation!==undefined&&record.groupSizeAtConfirmation!==groupSize(state))return 'needs_reconfirmation';
  return record.status;
}
function record(state,kind,field,value,raw,status='confirmed',extra={}){
  const q=ensure(state);q[kind][field]={value,raw:String(raw).slice(0,160),status,source:'user_text',...(COUNTS.has(field)?{groupSizeAtConfirmation:groupSize(state)}:{}),...extra};delete q.pending[key(kind,field)];
  if(status==='proposal')pending(q,kind,field,raw,`“${raw}”先作为${LABEL[field]||field}提议，是否确认采用${String(value)}？`,'proposal');
}
function dateValue(raw){
  const m=/^(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})(?:日|号)?$/.exec(raw),md=/^(\d{1,2})月(\d{1,2})(?:日|号)?$/.exec(raw),day=/^(\d{1,2})(?:日|号)$/.exec(raw);
  if(m){const exact=exactDate(`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`);return {exact,valid:Boolean(exact)};}
  if(md){const month=Number(md[1]),d=Number(md[2]);return {exact:null,valid:month>=1&&month<=12&&d>0&&d<=[31,29,31,30,31,30,31,31,30,31,30,31][month-1]};}
  if(day)return {exact:null,valid:Number(day[1])>0&&Number(day[1])<=31};
  return {exact:null,valid:true};
}
function invalidateHeadcount(state,q){
  const current=groupSize(state),prior=q.groupSizeSnapshot;
  if(prior!==null&&prior!==undefined&&prior!==current)for(const kind of KINDS)for(const[field,r]of Object.entries(q[kind]))if(COUNTS.has(field)&&r.status==='confirmed'){
    r.status='needs_reconfirmation';pending(q,kind,field,r.raw,`团队人数已变化，原${LABEL[field]}${r.value}是否仍适用？请明确确认或更正。`,'reconfirmation');
  }
  q.groupSizeSnapshot=current;
}
function validateDates(state,q){
  for(const field of ['checkOut','nightCount'])if(q.pending[key('lodging',field)]?.origin==='date_validation')delete q.pending[key('lodging',field)];
  const issue=(field,raw,question,type)=>{pending(q,'lodging',field,raw,question,type);q.pending[key('lodging',field)].origin='date_validation';};
  const a=q.lodging.checkIn,b=q.lodging.checkOut,n=q.lodging.nightCount;
  if(!a?.exact||!b?.exact)return;
  if(b.exact<a.exact){issue('checkOut',b.raw,'退房日期早于入住日期，请更正实际入住或退房日期。','conflict');return;}
  const nights=Math.round((Date.parse(b.exact+'T00:00:00Z')-Date.parse(a.exact+'T00:00:00Z'))/86400000);
  if(n&&effectiveStatus(state,'nightCount',n)==='confirmed'&&n.value!==nights)issue('nightCount',n.raw,`已给入住${a.value}、退房${b.value}相隔${nights}晚，与“${n.raw}”不一致。请明确更正日期或晚数。`,'conflict');
  else if(!n&&!q.pending['lodging.nightCount'])issue('nightCount',a.raw+'；'+b.raw,`已记录入住和退房日期。请明确这次计费住几晚；不会从研学天数补出晚数。`,'open');
}
function confirmTurn(state,message,q){
  const raw=message.trim();let kinds=[];
  const unchanged=/(?:房数|房间数|晚数|房型|住宿数量|餐次数|餐数|桌数|桌餐总数|桌次总数|每餐人数|车辆数|车数|趟数)(?:仍然)?不变/.test(raw),fields=new Set();
  for(const[field,pattern]of Object.entries({roomCount:/房间数|房数/,nightCount:/晚数/,roomType:/房型/,checkIn:/入住日期/,checkOut:/退房日期/,mealCount:/餐次数|餐数/,tableCount:/桌数/,tableMealCount:/桌餐总数|桌次总数/,personCount:/每餐人数/,vehicleCount:/车辆数|车数/,tripCount:/趟数/}))if(pattern.test(raw))fields.add(field);
  if((/^(?:确认|确定|沿用|保持|仍按|数量不变|都不变)/.test(raw)||unchanged)&&!/不确认|不要确认|别确认/.test(raw)){
    if(/全部(?:费用)?数量|所有(?:费用)?数量|全部不变/.test(raw))kinds=KINDS;
    else{if(/住宿|房间|房数|晚数|酒店/.test(raw))kinds.push('lodging');if(/餐饮|餐次|餐数|桌数|桌餐|桌次|每餐/.test(raw))kinds.push('dining');if(/用车|车辆|趟数|交通/.test(raw))kinds.push('transport');}
    if(!kinds.length&&/^(?:确认数量|数量不变|都不变)[。！!\s]*$/.test(raw)){
      const groups=KINDS.filter(kind=>Object.values(q[kind]).some(r=>['proposal','needs_reconfirmation'].includes(r.status)));
      if(groups.length===1)kinds=groups;
    }
  }
  // A plain yes only confirms the single quantity the controller is asking.
  if(!kinds.length&&/^(?:是|是的|对|确认|好的)[。！!\s]*$/.test(raw)){
    const specs=state.awaiting?.questionSpecs||[];
    if(specs.length===1&&/^costQuantities\./.test(specs[0].field||'')){
      const [kind,field]=specs[0].field.split('.').slice(1),r=q[kind]?.[field],p=q.pending[key(kind,field)];
      if(r&&['proposal','reconfirmation'].includes(p?.type)){record(state,kind,field,r.value,r.raw,'confirmed',{confirmationRaw:raw,...(Object.hasOwn(r,'exact')?{exact:r.exact}:{})});return true;}
    }
  }
  let did=false;
  for(const kind of kinds)for(const[field,r]of Object.entries(q[kind]))if((!fields.size||fields.has(field))&&['proposal','needs_reconfirmation'].includes(r.status)&&['proposal','reconfirmation'].includes(q.pending[key(kind,field)]?.type)){
    record(state,kind,field,r.value,r.raw,'confirmed',{confirmationRaw:raw,...(Object.hasOwn(r,'exact')?{exact:r.exact}:{})});did=true;
  }
  return did;
}
function confirmedQuantities(state,kindOrOptions={}){
  const options=typeof kindOrOptions==='string'?{kind:kindOrOptions}:kindOrOptions||{},q=state.costQuantities;
  const one=kind=>{
    const out={};if(!q?.[kind])return out;
    for(const[field,r]of Object.entries(q[kind]))if(r.source==='user_text'&&effectiveStatus(state,field,r)==='confirmed'&&!q.pending?.[key(kind,field)]){
      if(COUNTS.has(field)){if(int(r.value))out[field]=r.value;}
      else if(['needed','checkIn','checkOut','roomType','tableScope','tableMealScope','tripCountScope'].includes(field)){out[field]=r.value;if(r.exact)out[field+'Exact']=r.exact;}
    }
    if(out.needed===false)return {needed:false};
    // vehicle_trip multiplies cars by each-car trips, never by fleet totals.
    if(kind==='transport'&&out.tripCountScope!=='per_vehicle'&&out.vehicleCount!==1)delete out.tripCount;
    if(kind==='lodging'&&q.pending?.['lodging.checkOut']?.type==='conflict')delete out.nightCount;
    if(kind==='lodging'&&q.pending?.['lodging.roomType']?.type==='conflict')delete out.roomCount;
    if(kind==='dining'&&out.personCount!==undefined&&groupSize(state)!==null&&out.personCount>groupSize(state))delete out.personCount;
    return out;
  };
  if(options.kind)return KINDS.includes(options.kind)?one(options.kind):{};
  return Object.fromEntries(KINDS.map(kind=>[kind,one(kind)]));
}
function selectedDining(state){const s=state.costSelections?.dining;return s?.source==='user_text'&&s.status==='confirmed'&&s.names?.length===1?s.names[0]:null;}
function reconcileTableSelection(state,message=''){
  const q=state.costQuantities,d=q?.dining,name=selectedDining(state);if(!d||!d.tableCount&&!d.tableMealCount)return {changed:false,questions:[]};
  const before=JSON.stringify(q),raw=String(message).trim();
  if(name)for(const field of ['tableCount','tableMealCount','mealCount']){
    const r=d[field];if(r?.source!=='user_text')continue;
    if(r.selectionName===name)continue;
    const explicit=raw&&((r.raw&&raw.includes(r.raw))||r.confirmationRaw===raw&&/^(?:确认|确定|沿用|保持|仍按|是|对|好的)|不变/.test(raw));
    if(explicit&&r.status==='confirmed'&&!q.pending[key('dining',field)]){r.selectionName=name;r.selectionSource='user_selected_merchant';}
    else if(r.status==='confirmed'){
      r.status='needs_reconfirmation';pending(q,'dining',field,r.raw,`原${LABEL[field]}${r.value}${r.selectionName?'属于'+r.selectionName:'尚未关联餐馆'}。是否用于本方案已选的${name}？请明确确认或更正，其他费用条件保留。`,'reconfirmation');
    }
  }
  return {changed:before!==JSON.stringify(q),questions:quantityQuestions(state,{kind:'dining'})};
}
function tablePricing(quote){
  const raw=typeof quote==='string'?quote:'';
  if(/(?:所有|全部|各)桌[^，,。；;\n]{0,12}(?:合计|总价|总额)|(?:合计|总价|总额)[^，,。；;\n]{0,12}(?:所有|全部)桌/.test(raw))return {unit:'group_total',scope:'all_tables_total',quotedMealCount:null};
  const tableRate=/(?:元|块)\s*[／/]\s*桌|每桌(?:每餐|每顿)?(?:整桌)?(?:价格|单价|总价|费用|费|为|是|[：:\s]){0,8}\s*\d+(?:\.\d+)?\s*元|整桌(?:总价|价格|费用)[为是：:\s]*\d+(?:\.\d+)?\s*元|每桌套餐(?:总价|价格|费用|为|是|[：:\s])*\d+(?:\.\d+)?\s*元|每桌[^，,。；;\n]{0,12}餐套餐[^，,。；;\n]{0,12}\d+(?:\.\d+)?\s*元/.test(raw);
  if(!tableRate)return {unit:null,scope:'unknown',quotedMealCount:null};
  if(/每桌每(?:餐|顿)|[／/]\s*桌\s*[／/]\s*(?:餐|顿)|[／/]\s*桌(?:餐|次)|每桌[^，,。；;\n]{0,10}每(?:餐|顿)/.test(raw))return {unit:'per_table_meal',scope:'per_meal',quotedMealCount:null};
  const m=new RegExp(`(?:含|包含|覆盖|全程|共|合计)\\s*(${VALUE})\\s*(?:餐|顿)|每桌\\s*(${VALUE})\\s*餐套餐`).exec(raw),n=m?numberValue(m[1]||m[2]):null;
  if(/套餐/.test(raw)&&(/全程|含|包含|覆盖/.test(raw)||m))return {unit:'per_table',scope:'package',quotedMealCount:int(n)&&n>0?n:null};
  return {unit:'per_table',scope:/本餐|这餐|单餐|本场|本次(?:用餐|宴席)|一次(?:用餐|宴席)/.test(raw)?'single_event':'unknown',quotedMealCount:null};
}
function tableQuantityFor(state,{name,unit,scope='unknown',quotedMealCount=null}={}){
  const q=state.costQuantities,d=q?.dining||{},values=confirmedQuantities(state,'dining'),questions=[];
  const out={ready:false,unit,confirmedQuantity:{},questions,reason:'',verification:'user_quantity_intent_only'};
  const ask=(field,question)=>{if(!questions.some(x=>x.field==='costQuantities.dining.'+field))questions.push({field:'costQuantities.dining.'+field,kind:'quantity',type:'scope',raw:d[field]?.raw||'',question});};
  const fail=reason=>{out.reason=reason;out.questions=questions.slice(0,2);return out;};
  if(!name||selectedDining(state)!==name)return fail('餐馆尚未由用户唯一选定，数量不能关联到所有候选。');
  if(values.needed===false)return fail('用户已取消团餐，不能将原数量用于报价。');
  const bound=field=>d[field]?.selectionName===name&&d[field]?.selectionSource==='user_selected_merchant'&&values[field]!==undefined;
  if(!['per_table','per_table_meal'].includes(unit))return fail('不是明确的按桌计价单位，不能混用人均、全场总价或桌餐乘数。');
  if(unit==='per_table_meal'){
    let total=null,totalKind=null;
    if(values.tableMealCount!==undefined){
      if(!bound('tableMealCount'))ask('tableMealCount',`请确认${name}的计费桌餐总数及其适用范围；不能把其他餐馆的桌次套用。`);
      else if(!['trip_total','event_total'].includes(values.tableMealScope))ask('tableMealScope','这些桌餐数是本方案全程合计，还是明确的一次用餐？请确认适用范围。');
      else{total=values.tableMealCount;totalKind='explicit_table_meal_total';}
    }
    if(total===null&&values.tableCount!==undefined&&values.tableScope==='trip_total'&&bound('tableCount')){total=values.tableCount;totalKind='confirmed_table_count_total';}
    if(values.tableCount!==undefined&&values.tableScope==='per_meal'&&values.mealCount!==undefined){
      if(!bound('tableCount')){if(total===null)ask('tableCount',`请确认${name}每餐实际使用的桌数。`);}
      else if(!bound('mealCount')){if(total===null)ask('mealCount',`请确认在${name}实际安排几餐，不能使用全程其他餐馆的餐数。`);}
      else{const product=values.tableCount*values.mealCount;if(total!==null&&total!==product){ask('tableMealCount',`明确桌餐总数${total}与每餐${values.tableCount}桌、${values.mealCount}餐合计${product}不一致，请更正其中一项。`);return fail('桌餐总数与明确分项冲突，不能取一项或重复乘餐数。');}if(total===null){total=product;totalKind='confirmed_per_meal_product';}}
    }else if(total===null){
      if(values.tableCount===undefined)ask('tableCount',`请明确${name}每餐的桌数，或提供该餐馆全程计费桌餐总数；不从人数推桌数。`);
      else if(values.tableScope!=='per_meal')ask('tableScope','请明确这些桌数是每餐桌数、单场桌数还是全程累计桌次；不能跨口径相乘。');
      else if(values.mealCount===undefined)ask('mealCount',`请明确在${name}安排几餐；不从研学天数推算。`);
    }
    if(questions.length||total===null)return fail('按桌每餐的实际数量或商家关联待确认。');
    if(!Number.isSafeInteger(total)||total<0)return fail('桌餐总数不在可精确核算的整数范围。');
    out.ready=true;out.confirmedQuantity={tableMealCount:total};out.calculation=totalKind==='confirmed_per_meal_product'?{kind:totalKind,tableCount:values.tableCount,mealCount:values.mealCount,tableMealCount:total}:{kind:totalKind,tableMealCount:total};return out;
  }
  if(!bound('tableCount')){ask('tableCount',`请确认${name}这项整桌报价实际适用的桌数。`);return fail('整桌数量尚未确认并关联该商家。');}
  if(scope==='package'){
    if(!quotedMealCount)return fail('供应方整桌套餐未明确覆盖几餐，不能由用户或模型补成全程套餐。');
    if(values.tableScope!=='package_tables'){ask('tableScope','整套套餐按独立桌套餐数量计费，请确认购买几桌套餐；累计桌次不能当作桌套餐数。');return fail('桌套餐数量口径待确认。');}
    if(!bound('mealCount')||values.mealCount!==quotedMealCount){ask('mealCount',`供应方这项桌套餐覆盖${quotedMealCount}餐，请确认在${name}采用同样餐数；不会再乘餐次数。`);return fail('套餐覆盖餐数与本方案未对应。');}
  }else if(!['event_total'].includes(values.tableScope)&&!(values.tableScope==='per_meal'&&bound('mealCount')&&values.mealCount===1)){
    if(scope==='unknown'&&values.tableScope==='per_meal'&&values.mealCount>1)return fail('供应方只写每桌价格，未明确能否在多餐重复适用，不能自行乘餐数。');
    ask('tableScope','这项整桌价格用于哪一次用餐？请明确本餐/本场桌数，或取得每桌每餐的报价；不能直接套全程多餐。');return fail('整桌报价的单场范围待确认。');
  }
  out.ready=true;out.confirmedQuantity={tableCount:values.tableCount};out.calculation={kind:scope==='package'?'table_package_once':'single_event_tables',tableCount:values.tableCount,...(scope==='package'?{coveredMealCount:quotedMealCount}:{})};return out;
}
function quantityQuestions(state,{kind,unit}={}){
  const q=state.costQuantities||{pending:{}},selectedKind=kind||UNIT_KIND[unit],out=[];
  for(const item of Object.values(q.pending||{}))if(!selectedKind||item.field.startsWith('costQuantities.'+selectedKind+'.'))out.push(clone(item));
  if(selectedKind){
    if(selectedKind==='dining'&&['per_table','per_table_meal'].includes(unit)){
      const table=tableQuantityFor(state,{name:selectedDining(state),unit,scope:unit==='per_table_meal'?'per_meal':'unknown'});
      for(const question of table.questions)if(!out.some(x=>x.field===question.field))out.push(question);
      return out.slice(0,2);
    }
    const values=confirmedQuantities(state,selectedKind);
    if(values.needed!==false)for(const field of UNIT_NEEDS[unit]||[])if(values[field]===undefined&&!out.some(x=>x.field==='costQuantities.'+key(selectedKind,field)))out.push({field:'costQuantities.'+key(selectedKind,field),kind:'quantity',type:'open',raw:'',question:`请明确本方案的${LABEL[field]}；不从人数、天数或模型报价推算数量。`});
  }
  return out.slice(0,2);
}
function applyQuantityTurn(state,message){
  if(typeof message!=='string')return {handled:false,changed:false,questions:quantityQuestions(state),confirmedQuantities:confirmedQuantities(state)};
  const before=JSON.stringify(state.costQuantities||null),q=ensure(state),candidates=[],raw=message.trim();invalidateHeadcount(state,q);
  const add=(kind,field,value,fragment,index,clause,extra={})=>{
    const before=clause.slice(0,Math.max(0,index)),negated=/(?:(?:不要|不用|不需要|取消|不再|别)(?:住|入住|订|订房|预订|安排|用|选|要|吃)?|不是)\s*$/.test(before);
    if(negated){if(COUNTS.has(field)&&q[kind][field]?.value===numberValue(value)){delete q[kind][field];pending(q,kind,field,fragment,`已撤回原${LABEL[field]}，请明确本次实际采用的数量。`);}return;}
    const proposed=/建议|推荐|考虑|暂按|先按|预计|默认|估计|推算|假设|大约|大概|如果|可能|备选/.test(clause)&&!/确认|确定采用|确定用/.test(clause);
    candidates.push({kind,field,value,raw:fragment,index:message.indexOf(clause)+index,status:proposed?'proposal':'confirmed',correction:/改|更正|调整|不是.{0,30}而是/.test(clause),increment:/追加|再加|增加/.test(before),...extra});
  };
  const collect=(clause,kind,field,pattern,group=1)=>{for(const m of clause.matchAll(pattern))add(kind,field,m[group],m[0],m.index,clause);};
  for(const clause of message.split(/[，,。；;\n]/).map(x=>x.trim()).filter(Boolean)){
    for(const[kind,pattern]of [['lodging',/取消住宿(?!晚数|房数|房间数|日期|数量)|不用住宿|不需要住宿|不住酒店|酒店不用了|取消酒店/],['dining',/取消团餐|不需要团餐|不用安排餐饮|团餐不用了/],['transport',/取消包车|不用车|不需要车辆|不包车/]])if(pattern.test(clause)&&!/不要取消|别取消|不取消/.test(clause)){
      q[kind]={};for(const k of Object.keys(q.pending))if(k.startsWith(kind+'.'))delete q.pending[k];record(state,kind,'needed',false,clause);
    }
    for(const[kind,field,pattern]of [['lodging','roomCount',/房间数|房数/],['lodging','nightCount',/晚数/],['lodging','roomType',/房型/],['lodging','checkIn',/入住日期|入住时间/],['lodging','checkOut',/退房日期|退房时间/],['dining','mealCount',/餐次数|餐次数量|餐数/],['dining','tableCount',/桌数/],['dining','tableMealCount',/桌次总数|桌餐总数/],['dining','personCount',/每餐人数/],['transport','vehicleCount',/车辆数|车数/],['transport','tripCount',/趟数/]])if(pattern.test(clause)&&/取消|清空|未定|没定|不确定|不知道/.test(clause)&&!/不要取消|别取消|不取消/.test(clause)){
      delete q[kind][field];pending(q,kind,field,clause,`${LABEL[field]}暂未明确，请补充实际值。`);
    }
    for(const[field,label]of [['checkIn','入住|住店'],['checkOut','退房|离店']]){
      for(const m of clause.matchAll(new RegExp(`(?:${label})(?:日期|时间)?\\s*(?:改为|改成|是|为|[:：])?\\s*(${DATE})`,'g')))add('lodging',field,m[1],m[0],m.index,clause,{date:true});
      for(const m of clause.matchAll(new RegExp(`(${DATE})\\s*(?:${label})`,'g')))add('lodging',field,m[1],m[0],m.index,clause,{date:true});
    }
    collect(clause,'lodging','roomCount',new RegExp(`(?:房间数|房数)\\s*(?:改为|改成|是|为|[:：])?\\s*${EXPR}(?:\\s*间)?`,'g'));
    if(!/包间|餐厅|饭店/.test(clause))collect(clause,'lodging','roomCount',new RegExp(`${EXPR}\\s*间(?:客房|房间|双床房|大床房|标准间|标间|单人间|双人间|三人间|家庭房)?`,'g'));
    collect(clause,'lodging','nightCount',new RegExp(`(?:住宿|共住|住店|住|晚数)\\s*(?:改为|改成|是|为|[:：])?\\s*${EXPR}\\s*晚`,'g'));
    if(/晚数/.test(clause))collect(clause,'lodging','nightCount',new RegExp(`晚数\\s*(?:改为|改成|是|为|[:：])?\\s*${EXPR}(?!\\s*元)`,'g'));
    for(const m of clause.matchAll(/双床房|大床房|标准间|标间|单人间|双人间|三人间|家庭房/g))add('lodging','roomType',m[0],m[0],m.index,clause);
    if(/每天|每日|每个研学日/.test(clause)&&new RegExp(`${EXPR}\\s*(?:餐|顿)`).test(clause))pending(q,'dining','mealCount',clause,'已记录每天的用餐频率，请明确全程实际安排几餐；不会乘研学天数补出餐数。','scope');
    else{
      collect(clause,'dining','mealCount',new RegExp(`(?:共|全程|一共|总共|安排|用餐|吃|餐次数|餐数)\\s*(?:改为|改成|是|为|[:：])?\\s*${EXPR}\\s*(?:餐|顿)(?:饭)?`,'g'));
      collect(clause,'dining','mealCount',new RegExp(`(?:餐次数|餐数)\\s*(?:改为|改成|是|为|[:：])?\\s*${EXPR}`,'g'));
    }
    collect(clause,'dining','tableCount',new RegExp(`(?:桌数\\s*(?:改为|改成|是|为|[:：])?\\s*)?${EXPR}\\s*桌(?!次|餐)`,'g'));
    if(/桌数/.test(clause))collect(clause,'dining','tableCount',new RegExp(`桌数\\s*(?:改为|改成|是|为|[:：])?\\s*${EXPR}`,'g'));
    collect(clause,'dining','tableMealCount',new RegExp(`${EXPR}\\s*(?:桌次|桌餐)`,'g'));
    collect(clause,'dining','tableMealCount',new RegExp(`(?:桌次总数|桌餐总数)\\s*(?:改为|改成|改|是|为|[:：])?\\s*${EXPR}`,'g'));
    collect(clause,'dining','personCount',new RegExp(`(?:每餐人数|每顿人数|每次用餐人数)\\s*(?:改为|改成|改|是|为|[:：])?\\s*${EXPR}\\s*(?:人|名)?`,'g'));
    collect(clause,'dining','personCount',new RegExp(`(?:每餐|每顿|每次用餐)\\s*(?:改为|改成|改|是|为|[:：])?\\s*${EXPR}\\s*(?:人|名)`,'g'));
    collect(clause,'transport','vehicleCount',new RegExp(`(?:车辆数|车数)\\s*(?:改为|改成|是|为|[:：])?\\s*${EXPR}(?:\\s*辆)?`,'g'));
    collect(clause,'transport','vehicleCount',new RegExp(`${EXPR}\\s*辆(?:大巴|巴士|车|汽车|客车)?`,'g'));
    collect(clause,'transport','tripCount',new RegExp(`(?:每辆(?:车)?(?:往返)?|每车(?:往返)?|往返|车辆|用车|车|计费|全程|总共|一共|共|趟数)\\s*(?:改为|改成|是|为|[:：])?\\s*${EXPR}\\s*趟`,'g'));
    if(/趟数/.test(clause))collect(clause,'transport','tripCount',new RegExp(`趟数\\s*(?:改为|改成|是|为|[:：])?\\s*${EXPR}`,'g'));
    if(/桌/.test(clause)){
      if(/桌次|桌餐/.test(clause)){const scope=/本餐|这餐|单餐|本场|这场/.test(clause)?'event_total':/全程|一共|总共|合计|总数/.test(clause)?'trip_total':null;if(scope)record(state,'dining','tableMealScope',scope,clause);}
      else{const scope=/桌套餐|套餐桌数/.test(clause)?'package_tables':/每餐|每顿/.test(clause)?'per_meal':/本餐|这餐|单餐|本场|这场/.test(clause)?'event_total':/全程|一共|总共|合计/.test(clause)?'trip_total':null;if(scope)record(state,'dining','tableScope',scope,clause);}
    }
    if(/趟/.test(clause)){const scope=/每辆|每车/.test(clause)?'per_vehicle':/全(?:部)?车辆|车队|总共|一共|合计|共/.test(clause)?'fleet_total':null;if(scope)record(state,'transport','tripCountScope',scope,clause);}
  }
  for(const kind of KINDS)for(const field of [...new Set(candidates.filter(c=>c.kind===kind).map(c=>c.field))]){
    let rows=candidates.filter(c=>c.kind===kind&&c.field===field).sort((a,b)=>a.index-b.index);const unique=[...new Set(rows.map(r=>String(r.value)))];
    if(unique.length>1&&!rows.some(r=>r.correction)){pending(q,kind,field,rows.map(r=>r.raw).join('；'),`${LABEL[field]}出现多个值，请明确本次采用哪一个。`,'conflict');continue;}
    const c=rows.at(-1);
    if(c.date){const value=dateValue(c.value);if(!value.valid){pending(q,kind,field,c.raw,`“${c.raw}”不是合法的${LABEL[field]}，请重新填写。`,'invalid');continue;}record(state,kind,field,c.value,c.raw,c.status,{exact:value.exact});if(!value.exact)pending(q,kind,field,c.raw,`已保留${LABEL[field]}“${c.value}”。请补充完整年月日，不借用出发日期的年份或当前年月。`,'date_partial');continue;}
    if(COUNTS.has(field)){
      if(/到|至|或者|或|—|~|～|(?<=\d)-(?=\d)/.test(c.value)){pending(q,kind,field,c.raw,`${LABEL[field]}仍是范围或备选值，请明确一个实际整数。`,'range');continue;}
      const n=numberValue(c.value);if(!int(n)){pending(q,kind,field,c.raw,`${LABEL[field]}须是0至10000之间的明确整数；不会取整或忽略负号。`,'invalid');continue;}
      if(c.increment){pending(q,kind,field,c.raw,`你提出增加${n}，请明确调整后的${LABEL[field]}总数，避免把增量误作总量。`,'scope');continue;}
      record(state,kind,field,n,c.raw,c.status);record(state,kind,'needed',true,c.raw);
    }else record(state,kind,field,c.value,c.raw,c.status);
  }
  confirmTurn(state,message,q);
  // Numeric short replies are scoped to one active quantity question only.
  const specs=state.awaiting?.questionSpecs||[],short=new RegExp(`^\\s*(${VALUE})\\s*[。！!]?\\s*$`).exec(raw);
  if(short&&specs.length===1&&/^costQuantities\./.test(specs[0].field||'')){
    const[kind,field]=specs[0].field.split('.').slice(1),n=numberValue(short[1]);if(KINDS.includes(kind)&&COUNTS.has(field)){if(int(n))record(state,kind,field,n,raw);else pending(q,kind,field,raw,`${LABEL[field]}需要明确非负整数，请重新填写。`,'invalid');}
  }
  if(specs.length===1&&['costQuantities.dining.tableScope','costQuantities.dining.tableMealScope'].includes(specs[0].field)&&/^(?:是|按|就按)?\s*(?:每餐|每顿|本餐|本场|单餐|全程累计桌次|全程合计|全程累计|桌套餐数量|套餐桌数)[。！!\s]*$/.test(raw)){
    const field=specs[0].field.split('.').at(-1),scope=/套餐/.test(raw)?'package_tables':/每餐|每顿/.test(raw)?'per_meal':/本餐|本场|单餐/.test(raw)?'event_total':'trip_total';record(state,'dining',field,scope,raw);
  }
  if(q.dining.personCount&&groupSize(state)!==null&&q.dining.personCount.value>groupSize(state))pending(q,'dining','personCount',q.dining.personCount.raw,'每餐实际人数超过已确认团队总人数，请说明是否包含额外用餐人员，或更正人数。','conflict');
  if(q.dining.tableCount&&!q.dining.tableScope)pending(q,'dining','tableScope',q.dining.tableCount.raw,'这些桌数是每餐使用，还是全程累计桌次？请明确计价口径。','scope');
  if(q.dining.tableMealCount&&!q.dining.tableMealScope)pending(q,'dining','tableMealScope',q.dining.tableMealCount.raw,'这些计费桌次属于本方案全程合计，还是明确的一次用餐？请说明范围。','scope');
  if(q.transport.tripCount&&!q.transport.tripCountScope&&q.transport.vehicleCount?.value!==1)pending(q,'transport','tripCountScope',q.transport.tripCount.raw,'趟数是每辆车的趟数，还是所有车辆合计？请明确，避免重复相乘。','scope');
  if(q.transport.tripCountScope?.value==='fleet_total'&&q.transport.vehicleCount?.value!==1)pending(q,'transport','tripCount',q.transport.tripCount.raw,'已记录全车合计趟数；按每车每趟报价核算还需要每辆车的计费趟数，不能再直接乘车辆数。','scope');
  validateDates(state,q);
  reconcileTableSelection(state,message);
  const changed=before!==JSON.stringify(q),handled=candidates.length>0||Object.values(q.pending).some(p=>p.raw&&message.includes(p.raw))||changed&&before!=='null';
  return {handled,changed,questions:quantityQuestions(state),confirmedQuantities:confirmedQuantities(state),verification:'user_quantity_intent_only'};
}
module.exports={applyQuantityTurn,quantityQuestions,questions:quantityQuestions,confirmedQuantities,reconcileTableSelection,tablePricing,tableQuantityFor};
