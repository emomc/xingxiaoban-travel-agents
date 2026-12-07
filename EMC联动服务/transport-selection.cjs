'use strict';

// Only choices already accepted by the controller may be confirmed here. This
// module does not call a model/provider, invent legs, choose the cheapest pair,
// mutate a trip, or treat a confirmation as a booking.
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const ticketPlan=require('./ticket-plan.cjs');
const clean=(value,max=100)=>typeof value==='string'?value.replace(/[\r\n\u0000-\u001f<>]/g,' ').trim().slice(0,max):'';
const money=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
const clock=value=>typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)?value:'时刻待核实';
const sourcedLeg=leg=>object(leg)&&Boolean(clean(leg.train||leg.name))&&money(leg.price)&&typeof leg.link==='string'&&/^https?:\/\/[^\s]+$/i.test(leg.link);
function choices(state){
  const rows=(Array.isArray(state?.transportOptions)?state.transportOptions:[]).filter(o=>object(o)&&typeof o.ref==='string'&&Boolean(o.ref.trim())&&Boolean(clean(o.name))&&sourcedLeg(o.outbound)&&sourcedLeg(o.return));
  return ticketPlan.required(state)?rows.flatMap(o=>{const proof=ticketPlan.evidence(state,o);return proof?[{...o,outbound:{...o.outbound,train:proof.outbound.serviceCode||o.outbound.train,sourceDates:proof.outbound},return:{...o.return,train:proof.return.serviceCode||o.return.train,sourceDates:proof.return}}]:[];}):rows;
}
function legLine(label,leg){
  return `${label}：${clean(leg.train||leg.name)}｜${clean(leg.from)||'起点待核实'} → ${clean(leg.to)||'终点待核实'}\n${leg.sourceDates?.providerDepartureDateExact||'出发日期待核实'} ${clock(leg.depart)} → ${leg.sourceDates?.arrivalDateExact||'到达日期待核实'} ${clock(leg.arrive)}；单人参考${leg.price}元${leg.sourceDates?.arrivalDateBasis?'（到达日期按该班次明示历时核算）':''}\n查询与购票入口：${leg.link}`;
}
function prompt(state){
  const list=choices(state);if(!list.length)return '';
  const lines=['选择整套往返交通','以下是有供应方来源的参考组合，尚未替你选定；价格和时刻仍需以实际出行日期核实。',require('./rail-presale.cjs').explanation(state)];
  for(const [i,option]of list.entries()){
    const total=option.outbound.price+option.return.price;
    lines.push(`\n${i+1}．${clean(option.name)}`,legLine('去程',option.outbound),legLine('返程',option.return),`往返单人票价参考合计：${Number(total.toFixed(2))}元`);
  }
  lines.push('\n请回复一套方案的序号或完整方案名。团体余量、校门接驳、行李及预约仍待核实；确认方案不会购票。','暂时不确定交通时，可明确回复“交通待核实先出草案”，具体班次保留未知。');
  return lines.join('\n');
}
const YES=/^(?:好|好的|行|可以|确认|确定|同意|是的|就这个|就这套|按这个|按推荐|按推荐方案|采用推荐方案|确认方案|确认这套方案|用这个方案|就用这个方案)[。！!\s]*$/;
function handle(state,message){
  if(state?.awaiting?.kind!=='transport')return {handled:false,reply:''};
  const list=choices(state),raw=typeof message==='string'?message.trim():'';
  if(/^(?:重新查询往返交通|重新比选往返交通|重查往返交通)[。！!\s]*$/.test(raw))return {handled:true,retry:true};
  const ask='请回复具体方案序号或完整方案名；不能用未列出的班次替换已核对的往返组合。';
  const reject=reply=>({handled:true,reply});
  // Negation is checked before numbers: “不要选1” is never approval of 1.
  if(/不要|别(?:选|用|坐|乘)|不(?:想|选|用|坐|乘|采用|确认|是)|取消|拒绝|暂不选/.test(raw))return reject('未确认或更换交通。'+ask);
  if(/^(?:交通待核实[，,\s]*先出草案|先出草案[，,\s]*交通待核实)[。！!\s]*$/.test(raw)){
    return {handled:true,skipWithPending:true,reply:'已按你的要求先出讨论草案。交通仍待核实，不带入任何未确认班次，也不能据此保证返校。'};
  }
  if(!list.length)return reject(ticketPlan.required(state)?ticketPlan.gapPrompt(state):'目前没有可确认的完整往返组合。可补充条件重新查询，或明确回复“交通待核实先出草案”。');
  const digits={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10};
  const text=raw.replace(/[。！!]+$/,'').trim();
  const ordinal=/^(?:(?:我|我们)?(?:想|要)?(?:选择|选|采用|确认采用|确认|就用|就选|使用)\s*)?(?:方案\s*)?(?:第\s*)?([0-9]+|[一二两三四五六七八九十])\s*(?:号|个|套|项)?(?:方案)?$/.exec(text);
  let selected;
  if(ordinal){
    const index=/^\d+$/.test(ordinal[1])?Number(ordinal[1]):digits[ordinal[1]];
    if(!Number.isSafeInteger(index)||index<1||index>list.length)return reject(`当前只有${list.length}套方案，刚才的序号无效。${ask}`);
    selected=list[index-1];
  }else if(YES.test(raw)){
    if(list.length!==1)return reject(`当前有${list.length}套方案，请明确确认哪一套。${ask}`);
    selected=list[0];
  }else{
    const name=text.replace(/^(?:我|我们)?(?:想|要)?(?:选择|选|采用|确认采用|确认|就用|就选|使用)\s*/,'').replace(/^[“「"']|[”」"']$/g,'').trim();
    const matches=list.filter(o=>clean(o.name)===name);
    if(matches.length===1)selected=matches[0];
    else if(matches.length>1)return reject('有多套方案名称相同，请用序号明确选择。');
    else return reject('尚未确认交通。'+ask);
  }
  return {handled:true,selected,reply:`已确认采用“${clean(selected.name)}”这套往返交通意向。票价、团体余量和到校接驳仍待核实，尚未购票。`};
}
module.exports={prompt,handle,choices};
