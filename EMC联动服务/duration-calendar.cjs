'use strict';

// Calendar rows count touched dates, not full activity days. Keep the user's
// actual duration separately; in particular a half-day is never a full day.
function dayCount(requirements={}){
  const value=requirements?.tripDays;
  return typeof value==='number'&&Number.isFinite(value)&&value>0&&value<=10000&&Number.isSafeInteger(value*2)?Math.ceil(value):0;
}
function matchingSpec(state){
  const requirements=state?.requirements||{},spec=state?.durationSpec;
  return dayCount(requirements)&&spec&&typeof spec==='object'&&spec.value===requirements.tripDays?spec:null;
}
function periodsFor(state,day){
  const requirements=state?.requirements||{},count=dayCount(requirements);
  if(!Number.isSafeInteger(day)||day<1||day>count)return [];
  const supplied=state?.durationSpec,spec=matchingSpec(state);
  if(!supplied&&Number.isInteger(requirements.tripDays))return ['AM','PM','EVENING'];
  if(!spec||!Array.isArray(spec.days))return [];
  const rows=spec.days.filter(row=>row?.day===day);
  if(rows.length!==1)return [];
  switch(rows[0].portion){
    case 'FULL':return ['AM','PM','EVENING'];
    case 'AM':return ['AM'];
    case 'PM':return ['PM'];
    default:return [];
  }
}
function durationText(state){
  const requirements=state?.requirements||{},count=dayCount(requirements);
  if(!count)return '时长待确认';
  const value=requirements.tripDays,label=value===0.5?'半天':`${value}天`,spec=matchingSpec(state);
  if(!spec||Number.isInteger(value))return label;
  const portion=spec.partialPortion==='AM'?'上午':spec.partialPortion==='PM'?'下午':null;
  if(!portion)return label;
  if(value===0.5)return `${label}（${portion}）`;
  const index=spec.partialDayIndex;
  return Number.isSafeInteger(index)&&index>=1&&index<=count?`${label}（第${index}天${portion}为半天）`:`${label}（半天在${portion}，日期待确认）`;
}
module.exports={dayCount,periodsFor,durationText};
