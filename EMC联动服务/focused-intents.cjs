'use strict';

// A pure router, not a trip state updater. Previous requirements are ignored
// unless the controller explicitly enables their use for this current trip.
// No raw message, name, contact, identity or payment field is returned.
const {analyzeAudience}=require('./audience-needs.cjs');
const CITIES='呼和浩特 包头 乌兰察布 鄂尔多斯 赤峰 通辽 霍林郭勒 根河 阿尔山 额尔古纳 呼伦贝尔 巴彦淖尔 乌海 锡林浩特 二连浩特 北京 天津 上海 重庆 大连 青岛 大同 张家口 太原 西安 银川 榆林 沈阳 哈尔滨 长春 成都 杭州 南京 广州 深圳 武汉 长沙 洛阳'.split(' ').sort((a,b)=>b.length-a.length);
const DATE='(?<![0-9])(?:[0-9]{4}[年/-][0-9]{1,2}[月/-][0-9]{1,2}(?:日|号)?|[0-9]{1,2}月[0-9]{1,2}(?:日|号)?|[0-9]{1,2}(?:日|号)?|明天|后天|(?:本|这|下)?(?:周|星期)[一二三四五六日天末])(?![0-9])';
const clean=v=>typeof v==='string'?v.trim().slice(0,150):'';
const arr=v=>Array.isArray(v)?v.filter(x=>typeof x==='string'&&x.trim()).map(x=>clean(x)).slice(0,20):[];
const quote=(kind,quotes=[],previousFields=[])=>({kind,...(quotes.length?{quotes:[...new Set(quotes.map(clean).filter(Boolean))]}:{}),...(previousFields.length?{previousFields}: {})});
function cityConditions(message){
  const found=[];
  for(const city of CITIES){const i=message.indexOf(city);if(i<0||/(?:不在|不要去|不去|不是)\s*$/.test(message.slice(0,i)))continue;const suffix=message.slice(i+city.length).startsWith('市')?'市':'';found.push({value:city+suffix,index:i,origin:/(?:从|出发地(?:是|为)?)[：:\s]*$/.test(message.slice(0,i)),target:/(?:去|到|在|目的地(?:是|为)?)[：:\s]*$/.test(message.slice(0,i))});}
  if(found.some(x=>x.target))return [...new Set(found.filter(x=>x.target&&!x.origin).map(x=>x.value))];
  if(found.length)return [...new Set(found.filter(x=>!x.origin).sort((a,b)=>a.index-b.index).map(x=>x.value))];
  const label=/(?:在|去|到)\s*([\u4e00-\u9fff]{2,12}?)\s*(?=找|搜索|查询|推荐|比较|挑选|看看|住宿|吃饭|[，,。；;])/.exec(message);
  const search=/(?:找|推荐|比较|查询|搜索|看看|筛选)\s*(?:一下)?\s*([\u4e00-\u9fff]{2,12}?)(?=能|可接待|适合|餐馆|餐厅|酒店|宾馆|旅馆|客栈|民宿)/.exec(message);
  const raw=label?.[1]||(search&&/(?:市|县|旗|盟|自治州)$/.test(search[1])?search[1]:null);return raw&&!/附近|周边|条件|符合|需要|我们|师生|学生|团体|便宜|经济|合适|几家|一些|一家|几个|最好|联系人|先生|女士|老师|同学|朋友|推荐|家里|学校|大学|学院/.test(raw)?[raw]:[];
}
function classified(message){
  const viewAction=/^(?:请|帮我|我想)?\s*(?:查看|显示|打开|看看|看一下|发我|给我看)/.test(message);
  const view=viewAction&&(/行程|路线|需求单|条件单|当前需求|当前条件|本次需求|本次条件/.test(message)||/^(?:请|帮我|我想)?\s*(?:查看|显示|打开|看看|看一下|发我|给我看)(?:当前|本次)?(?:需求|条件)(?:单)?[。！!\s]*$/.test(message))&&!/改为|改成|修改|调整|重新规划/.test(message);
  if(view)return 'trip_view';
  const existing=/(?:这次|本次|这份|当前|已有|之前|原来|上次|刚才|现有|行程|路线|研学方案)/.test(message);
  const update=/改为|改成|改到|改成人均|修改|调整|更正|取消|去掉|重新规划|增加|减少|换掉/.test(message);
  const tripField=/行程|路线|预算|总费用|餐费|住宿费|人数|天数|目的地|出发地|出发日期|研学方向|返校|往返口径/.test(message);
  // An explicit edit of the current party may omit the word “人数”. Keep it
  // with the main controller; a plain “找21人餐馆” remains a read-only filter.
  // Do not mistake room occupancy (三人间) or per-person prices for party size.
  const peopleUpdate=/(?:改为|改成|改到|调整为|调整到|更正为|增加到|减少到)\s*(?:总共|一共|共)?\s*(?:[0-9]+|[零〇一二两三四五六七八九十百千万]+)\s*(?:人(?!均|间|民币)|(?:名|位)(?:师生|学生|教师|老师)?)/.test(message);
  const durationUpdate=/(?:研学|出游|旅行|游玩|行程|这次|本次)(?:的)?(?:时长|时间|天数)?\s*(?:改为|改成|改到|调整为|调整到|更正为|缩短为|缩短到|延长为|延长到)\s*(?:半[天日]|(?:[0-9]+(?:\.[0-9]+)?|[零〇一二两三四五六七八九十百]+)\s*(?:天|日|小时))/.test(message);
  if(peopleUpdate||durationUpdate||update&&tripField&&(existing||/预算|人数|天数|目的地|出发地|返校|餐费|住宿费/.test(message)))return 'trip_update';
  if(/(?:组织|开展|安排|计划|筹备|进行|参加).{0,12}(?:师生)?研学|(?:研学|旅行|出游).{0,8}(?:计划|方案|路线规划)|(?:规划|设计|制定|排|整理).{0,10}(?:行程|研学路线|研学方案|出游路线)|继续.{0,8}(?:规划|研学)/.test(message))return 'trip_planning';
  let dining=/餐馆|餐厅|餐饮|食堂|用餐|吃饭|饭店/.test(message),lodging=/酒店|宾馆|旅馆|旅店|民宿|客栈|住宿|入住|退房/.test(message);
  if(lodging&&/酒店(?:附近|周边|旁边|的)(?:.{0,18})(?:餐馆|餐厅)/.test(message)&&!/也找酒店|和酒店|与酒店|以及酒店|入住|住宿/.test(message))lodging=false;
  if(dining&&/(?:餐馆|餐厅|饭店)(?:附近|周边|旁边)(?:.{0,18})(?:酒店|宾馆|住宿)/.test(message)&&!/也找餐馆|和餐馆|与餐馆|以及餐馆|用餐|吃饭/.test(message))dining=false;
  if(lodging&&/(?:带|有|含)(?:餐厅|餐饮|早餐)|提供早餐/.test(message)&&!/(?:找|推荐|比较).{0,12}(?:餐馆|餐厅)(?:和|与|以及)/.test(message))dining=false;
  if(dining&&lodging)return 'dining_and_lodging_search';
  if(dining)return 'dining_search';if(lodging)return 'lodging_search';return 'other';
}
function detectFocusedIntent(message,{previousRequirements={},allowPrevious=false}={}){
  if(typeof message!=='string'||!message.trim())return {intent:'other',conditions:{},sources:{}};
  const intent=classified(message.trim()),conditions={},sources={},focused=['dining_search','lodging_search','dining_and_lodging_search'].includes(intent);
  if(intent==='other')return {intent,conditions,sources};
  const inherit=focused&&allowPrevious===true&&!/不沿用|不要沿用|不参考之前|不参考旧|重新开始查询|新建查询|新的查询|清空旧条件/.test(message);
  const previous=inherit&&previousRequirements&&typeof previousRequirements==='object'&&!Array.isArray(previousRequirements)?previousRequirements:{};
  const set=(field,value,evidence)=>{if(value===undefined||value===null||value==='')return;conditions[field]=value;sources[field]=quote('user_text',Array.isArray(evidence)?evidence:[evidence]);};
  if(focused){
    const cities=cityConditions(message);if(cities.length===1)set('city',cities[0],cities[0]);else if(cities.length>1)set('cities',cities,cities);
    else if(typeof previous.destination==='string'&&previous.destination.trim()){conditions.city=clean(previous.destination);sources.city=quote('previous_confirmed',[],['destination']);}
  }
  const range=/([0-9]+)\s*(?:到|至|—|~|～|-)\s*([0-9]+)\s*(?:名(?:师生)?|人|位)/.exec(message);
  const total=/(?:总共|共计|总人数|一共|共|合计)(?:是|为)?\s*([0-9]+)\s*(?:名师生|位师生|人)|(?<![0-9])([0-9]+)\s*(?:名|位)?师生/.exec(message);
  const generic=/(?<![0-9])([0-9]+)\s*人(?!均)/.exec(message);
  const audience=analyzeAudience(message,previous),currentPeople=total||generic;
  if(range)set('groupSizeRange',range[0],range[0]);
  else if(currentPeople){const n=Number(total?total[1]||total[2]:generic[1]);if(Number.isSafeInteger(n)&&n>0&&n<=10000)set('groupSize',n,currentPeople[0]);}
  else if(Number.isSafeInteger(audience.facts.studentCount)&&Number.isSafeInteger(audience.facts.teacherCount)&&!audience.questions.some(q=>q.field==='groupSize'))set('groupSize',audience.facts.studentCount+audience.facts.teacherCount,[...(audience.evidence.studentCount||[]),...(audience.evidence.teacherCount||[])]);
  else if(focused&&Number.isSafeInteger(previous.groupSize)&&previous.groupSize>0&&previous.groupSize<=10000){conditions.groupSize=previous.groupSize;sources.groupSize=quote('previous_confirmed',[],['groupSize']);}
  for(const field of ['dietaryNeeds','accessibilityNeeds','studentStage','pacePreference']){
    if(audience.facts[field]!==undefined){
      const value=audience.facts[field],hadPrevious=Array.isArray(value)?value.some(v=>arr(previous[field]).includes(v)):false;
      conditions[field]=value;sources[field]=quote(hadPrevious?'mixed':'user_text',audience.evidence[field]||[],hadPrevious?[field]:[]);
    }else if(focused&&previous[field]!==undefined&&!audience.clearFields.includes(field)){
      const value=['dietaryNeeds','accessibilityNeeds'].includes(field)?arr(previous[field]):clean(previous[field]);
      if(Array.isArray(value)?value.length:value){conditions[field]=value;sources[field]=quote('previous_confirmed',[],[field]);}
    }
  }
  if(focused&&/素食|清真/.test(message)&&conditions.dietaryNeeds===undefined){
    const matches=[...message.matchAll(/素食|清真(?:餐)?/g)].filter(m=>!/(?:不要|不需要|不用|取消|不吃)\s*$/.test(message.slice(0,m.index)));
    if(matches.length)set('dietaryPreferences',[...new Set(matches.map(m=>m[0]))],matches.map(m=>m[0]));
  }
  if(intent==='lodging_search'||intent==='dining_and_lodging_search'){
    const datedBefore=[],datedAfter=[],acceptedBefore=new Map();
    for(const[field,label]of [['checkInDate','入住|住店'],['checkOutDate','退房|离店']]){
      const before=new RegExp(`(${DATE})\\s*(?:${label})`,'g'),after=new RegExp(`(?:${label})(?:日期|时间)?\\s*(?:为|是|：|:)?\\s*(${DATE})`,'g');
      for(const m of message.matchAll(before))datedBefore.push({field,raw:m[0],date:m[1],index:m.index,labelIndex:m.index+m[0].search(new RegExp(label))});
      for(const m of message.matchAll(after))datedAfter.push({field,raw:m[0],date:m[1],index:m.index,labelIndex:m.index});
    }
    for(const row of datedBefore.sort((a,b)=>a.labelIndex-b.labelIndex)){
      if(/(?:不是|不要|取消)\s*$/.test(message.slice(0,row.index)))continue;
      const previousLabel=/(?:入住|住店|退房|离店)\s*$/.exec(message.slice(0,row.index));
      if(previousLabel&&!acceptedBefore.has(previousLabel.index))continue; // This date belongs to that prefix label.
      acceptedBefore.set(row.labelIndex,row);
    }
    const dates=[...acceptedBefore.values(),...datedAfter.filter(row=>!acceptedBefore.has(row.labelIndex)&&!/(?:不是|不要|取消)\s*$/.test(message.slice(0,row.index)))].sort((a,b)=>a.labelIndex-b.labelIndex);
    for(const field of ['checkInDate','checkOutDate']){
      const rows=dates.filter(row=>row.field===field),values=[...new Set(rows.map(row=>row.date))];
      if(values.length>1&&/或者|还是|或/.test(message)&&!/改为|改成|不是.{0,30}(?:而是|是)/.test(message))set(field+'Alternatives',values,rows.map(row=>row.raw));
      else if(rows.length)set(field,rows.at(-1).date,rows.at(-1).raw);
    }
    for(const[field,pattern]of [['roomCount',/(?<![0-9])([0-9]+)\s*间(?:房|客房)?/],['nightCount',/(?<![0-9])(?:住|入住)?\s*([0-9]+)\s*晚/]]){const m=pattern.exec(message);if(m&&Number(m[1])>0&&Number(m[1])<=10000)set(field,Number(m[1]),m[0]);}
    const roomType=/双床房|大床房|三人间|多人间|单人间|标准间|亲子房|无障碍客房/.exec(message);if(roomType)set('roomType',roomType[0],roomType[0]);
  }
  if(intent==='dining_search'||intent==='dining_and_lodging_search'){
    const dated=new RegExp(`(${DATE})\\s*(?:用餐|吃饭|午餐|晚餐|早餐)`).exec(message)||new RegExp(`(?:用餐|吃饭|午餐|晚餐|早餐)(?:日期)?\\s*(?:为|是|：|:)?\\s*(${DATE})`).exec(message);if(dated)set('mealDate',dated[1],dated[0]);
    const meal=/早餐|午餐|晚餐/.exec(message);if(meal)set('mealType',meal[0],meal[0]);
    const privateRoom=/(?:需要|要|必须有|有)?包间/.exec(message);if(privateRoom&&!/(?:不需要|不用|不要)\s*$/.test(message.slice(0,privateRoom.index)))set('privateRoom',true,privateRoom[0]);
  }
  if(focused){const price=/(?:人均|每人|每间每晚|每人每晚|每晚|全团)(?:预算|价格|费用)?\s*(?:不超过|不高于|最多|上限|约|大约)?\s*[0-9]+(?:\.[0-9]{1,2})?\s*(?:元|块)?(?:以内|以下|左右)?/.exec(message);if(price)set('priceConstraint',price[0],price[0]);}
  if(intent==='trip_update')for(const[field,label]of [['mealCostConstraint','餐费'],['lodgingCostConstraint','住宿费']]){const m=new RegExp(`${label}(?:预算|上限)?\\s*(?:改为|改成|调整为|是|为|不超过|最多)?\\s*(?:人均|每人)?\\s*[0-9]+(?:\\.[0-9]{1,2})?\\s*(?:元|块)?(?:/人|每人|每餐)?`).exec(message);if(m)set(field,m[0],m[0]);}
  if(intent==='trip_view'){const day=/(?:第)?\s*([0-9]+)\s*(?:(?:至|到|-)第?\s*([0-9]+)\s*)?天/.exec(message);if(day){set('fromDay',Number(day[1]),day[0]);set('toDay',Number(day[2]||day[1]),day[0]);}}
  return {intent,conditions,sources};
}
module.exports={detectFocusedIntent};
