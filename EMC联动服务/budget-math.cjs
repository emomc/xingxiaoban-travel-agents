'use strict';

// Call after the controller has overwritten includedInPlan, unit, and
// confirmedQuantity from its own state/evidence. Provider/model flags such as
// quantity, confirmed, isVerified, complete, and withinBudget are never read.
// coverageComplete is a controller argument, not a property of a model item.
const MAX=BigInt(Number.MAX_SAFE_INTEGER);
const UNITS={per_person_trip:[],per_person_visit:['visitCount'],per_person_meal:['mealCount'],per_person_night:['nightCount'],per_table:['tableCount'],per_table_meal:['tableMealCount'],group_total:[],room_night:['roomCount','nightCount'],vehicle_trip:['vehicleCount','tripCount']};
const LABEL={visitCount:'参观次数',mealCount:'用餐次数',tableCount:'适用整桌数量',tableMealCount:'已确认计费桌餐总数',nightCount:'晚数',roomCount:'房间数',vehicleCount:'车辆数',tripCount:'车辆计费趟数',personCount:'适用人数'};
function cents(value){
  if(typeof value!=='string'&&typeof value!=='number')return null;
  if(typeof value==='number'&&!Number.isFinite(value))return null;
  const raw=String(value).trim(),m=/^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(raw);if(!m)return null;
  return BigInt(m[1])*100n+BigInt((m[2]||'').padEnd(2,'0')||'0');
}
function integer(value){return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?BigInt(value):null;}
function safe(value){return value===null||value>MAX||value<0n?null:Number(value);}
function money(value){const n=safe(value);return n===null?null:Number((value/100n).toString()+'.'+(value%100n).toString().padStart(2,'0'));}
function publicMoney(value){return {cents:safe(value),amount:money(value),...(value!==null&&value>MAX?{centsExact:value.toString()}: {})};}
function label(item,index){const raw=typeof item.name==='string'?item.name:typeof item.category==='string'?item.category:'费用项目'+(index+1);return raw.trim().slice(0,120)||'费用项目'+(index+1);}
function summarizeBudget({requirements={},items=[],coverageComplete=false}={}){
  const people=integer(requirements.groupSize),groupSize=people!==null&&people>0n?people:null;
  const selected=[],alternatives=[],missing=[];let perPerson=0n,group=0n,hasPerson=false,hasGroup=false;
  const miss=value=>{if(!missing.includes(value))missing.push(value);};
  for(const [index,value]of (Array.isArray(items)?items:[]).entries()){
    if(!value||typeof value!=='object'||Array.isArray(value))continue;
    const name=label(value,index),amount=cents(value.amount),unit=typeof value.unit==='string'?value.unit:null;
    if(value.includedInPlan!==true){alternatives.push({index,name,unit,unitAmount:money(amount),includedInPlan:false,status:'alternative_reference',verification:'reference_only'});continue;}
    const row={index,name,category:typeof value.category==='string'?value.category.slice(0,80):null,unit,unitAmount:money(amount),unitAmountCents:safe(amount),includedInPlan:true,verification:'reference_only',quantityUsed:{},status:'known_reference'};
    const reasons=[];
    if(amount===null)reasons.push('价格缺失或不是非负且最多两位小数的明确金额');
    if(!Object.hasOwn(UNITS,unit))reasons.push('计价单位未明确，不能当作全程费用');
    const qty=value.confirmedQuantity&&typeof value.confirmedQuantity==='object'&&!Array.isArray(value.confirmedQuantity)?value.confirmedQuantity:{};
    let factor=1n;
    for(const key of UNITS[unit]||[]){
      const n=integer(qty[key]);if(n===null)reasons.push('缺少明确'+LABEL[key]);else{factor*=n;row.quantityUsed[key]=Number(n);}
    }
    // A controller may explicitly price a subgroup (e.g. student vs teacher
    // tickets). Never read a subgroup size out of the item name or by subtracting.
    const hasSubgroup=Object.hasOwn(qty,'personCount'),subgroup=hasSubgroup?integer(qty.personCount):null;
    if(hasSubgroup){
      if(!unit?.startsWith('per_person_'))reasons.push('该单位不接受适用人数乘数');
      else if(subgroup===null)reasons.push('适用人数不是明确非负整数');
      else if(groupSize!==null&&subgroup>groupSize)reasons.push('适用人数超过已确认团体人数');
      else{factor*=subgroup;row.quantityUsed.personCount=Number(subgroup);}
    }
    if(reasons.length){row.status='missing';row.reasons=reasons;row.totalAmount=null;row.totalCents=null;for(const reason of reasons)miss(name+'：'+reason);selected.push(row);continue;}
    const sum=amount*factor,basis=unit.startsWith('per_person_')&&!hasSubgroup?'per_person_trip':'group_total';
    row.calculatedBasis=basis;row.totalAmount=money(sum);row.totalCents=safe(sum);if(sum>MAX)row.totalCentsExact=sum.toString();
    if(basis==='per_person_trip'){perPerson+=sum;hasPerson=true;}else{group+=sum;hasGroup=true;}
    selected.push(row);
  }
  let perPersonTotal=null,groupTotal=null,rounded=false;
  if(groupSize!==null){
    if(hasPerson||hasGroup){groupTotal=group+perPerson*groupSize;perPersonTotal=(groupTotal+groupSize-1n)/groupSize;rounded=groupTotal%groupSize!==0n;}
  }else{
    if(hasPerson&&!hasGroup)perPersonTotal=perPerson;
    if(hasGroup&&!hasPerson)groupTotal=group;
    if(hasPerson&&hasGroup)miss('缺少明确团体人数，不能把团体项目与人均项目合并；两种单位分别保留。');
  }
  if(!selected.length)miss('没有由总控明确纳入本方案的费用项目。');
  if(coverageComplete!==true)miss('尚未确认全程所需费用已覆盖，已知小计不能当作完整总价。');
  const complete=coverageComplete===true&&selected.length>0&&selected.every(x=>x.status==='known_reference')&&!(hasPerson&&hasGroup&&groupSize===null);
  const basis=['per_person','group_total'].includes(requirements.budgetBasis)?requirements.budgetBasis:null,limit=cents(requirements.budgetLimit),comparable=basis==='per_person'?perPersonTotal:basis==='group_total'?groupTotal:null;
  let withinBudget=null,relation='not_comparable';
  if(limit!==null&&comparable!==null){
    if(comparable>limit)relation='known_subtotal_above_limit';
    else if(complete)relation='reference_total_within_limit';
    else relation='incomplete_reference_subtotal';
    if(complete)withinBudget=comparable<=limit;
  }
  const perPersonView=publicMoney(perPersonTotal),groupView=publicMoney(groupTotal);
  return {
    verification:'reference_only',comparisonKind:'reference_only',complete,withinBudget,
    knownReferenceTotal:perPersonView.amount,knownReferenceTotalCents:perPersonView.cents,
    knownGroupReferenceTotal:groupView.amount,knownGroupReferenceTotalCents:groupView.cents,
    perPersonReference:{...perPersonView,roundedUpToCent:rounded,...(groupSize!==null&&groupTotal!==null?{division:{groupCentsExact:groupTotal.toString(),personCount:Number(groupSize)}}:{})},
    groupReference:groupView,
    nativeUnitSubtotals:{perPerson:hasPerson?publicMoney(perPerson):null,group:hasGroup?publicMoney(group):null},
    budgetBasis:basis,budgetLimit:money(limit),budgetLimitCents:safe(limit),
    comparison:{kind:'reference_only',basis,relation,knownSubtotalCents:safe(comparable),limitCents:safe(limit),withinBudget},
    items:selected,alternatives,missing,
    note:'供应方参考金额的单位核算，价格、适用政策、余量和可订性未锁定；缺项不按0计算。'+(rounded?'团体费用分摊人均向上取整到分，原始分数已保留。':'')
  };
}
module.exports={summarizeBudget};
