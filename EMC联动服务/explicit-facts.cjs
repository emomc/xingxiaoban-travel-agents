'use strict';

// Direct edits are grounded in the original human turn, never in the model's
// rewritten sentence. Ambiguous corrections use visible proposal/approval.
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const compact=s=>String(s||'').replace(/[\s，,。；;：:！!]/g,'');
const FREE_TEXT=new Set(['studyDirection','preference','accessibilityNeeds','dietaryNeeds','pacePreference','studentStage','schoolNameOrAddress']);
const TOPICS={studyDirection:/研学方向|方向|主题|注重|侧重|偏重|探究|学习|锻炼|培养|动手|实践|文化|历史|科技|生态|工业|综合比较/,preference:/偏好|喜欢|倾向|希望|尽量|避免/,accessibilityNeeds:/轮椅|无障碍|行动不便|台阶|坡道|电梯/,dietaryNeeds:/饮食|忌口|过敏|餐食|素食|清真|不吃/,pacePreference:/节奏|轻松|紧凑|均衡|步行|走路|步数/,studentStage:/幼儿|小学|初中|高中|大学|本科|专科|中职|高职|年级/,schoolNameOrAddress:/学校|学院|大学|校区|校门|地址|路|街|号/};
const cityName=s=>String(s||'').replace(/^(?:还是|依旧|仍然|就从|从)/,'').replace(/(?:大后天|后天|明天|今天|后台|周末)$/,'').replace(/市$/,'');
function cityPolarity(message,value){
  if(typeof value!=='string'||!value)return 'absent';
  const aliases={'呼和浩特':['呼市'],'包头':['包市']},variants=[value,cityName(value),...(aliases[cityName(value)]||[])];
  let last=-1,polarity='absent';
  for(const name of new Set(variants.filter(Boolean))){
    let index=message.indexOf(name);
    while(index>=0){
      const before=message.slice(0,index).split(/[，,。；;\n]|而是|但是|改为|改成/).at(-1).replace(/\s/g,''),after=message.slice(index+name.length).split(/[，,。；;\n]/)[0].replace(/^市/,'').replace(/\s/g,'');
      const suggestion=/(?:要不|不如|何不)(?:就)?(?:去|到|选|选择|从)?$/.test(before);
      const neg=!suggestion&&/(?:不要|不想|不能|不打算|不准备|不考虑|不再|不|别|避免|取消)(?:(?:再|继续|选择|选|安排|考虑|计划|打算|前往|出发地|目的地|去|到|从|以|在|往|是|为))*$/.test(before)||/^(?:(?:我们|就|也|都|先))?(?:不要|别|不)(?:再|安排|考虑)?(?:去|选|作为|出发|前往)/.test(after);
      if(index>=last){last=index;polarity=neg?'negative':'positive';}
      index=message.indexOf(name,index+name.length);
    }
  }
  return polarity;
}
function citySource(key,value,message){
  if(typeof value!=='string'||!/^[\u4e00-\u9fff]{2,16}$/.test(value)||!cityName(value)||cityPolarity(message,value)!=='positive')return false;
  const escaped=value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const pattern=key==='departCity'?new RegExp(`(?:从|出发地(?:是|为|改为|改成)?[：:\\s]*)${escaped}|${escaped}\\s*(?:出发|启程)`):new RegExp(`(?:去|目的地(?:是|为|改为|改成|选)?[：:\\s]*)${escaped}`);
  return pattern.test(message);
}
function literalAffirmation(message,value){
  const needle=compact(value),source=compact(message);
  if(!needle)return false;
  let index=source.indexOf(needle);
  while(index>=0){
    if(!/(?:不是|不要|不想|不去|不选|取消|不再|不考虑|不需要)$/.test(source.slice(Math.max(0,index-8),index)))return true;
    index=source.indexOf(needle,index+needle.length);
  }
  return false;
}
function explicitTripRestart(message){
  const raw=String(message||'').trim();
  if(/[?？]|是否|能不能|怎么|如何/.test(raw))return false;
  return /^(?:(?:请|帮我|现在|我们想|我想|我要|我们要)\s*)?(?:新行程[：:]|新建(?:一[次份个])?(?:研学|行程)|(?:开始|开启|另起|另开)(?:一[次份个])?(?:新的?|另一[次份个])?(?:研学|行程)|重新开始(?:一[次份个])?(?:研学|行程)?|从头(?:开始|规划))/.test(raw);
}
function groundExplicitFacts(facts,clearFields,{message,turn,awaiting}){
  const accepted={},discarded=[],replaced=[],parsed=turn.facts||{};
  for(const[key,value]of Object.entries(facts||{})){
    if(['departCity','destination'].includes(key)&&cityPolarity(message,value)==='negative'){discarded.push(key);continue;}
    if(turn.pending?.[key]){discarded.push(key);continue;}
    if(Object.hasOwn(parsed,key)){
      const literalText=FREE_TEXT.has(key)&&typeof value==='string'&&typeof parsed[key]==='string'&&compact(parsed[key]).includes(compact(value))&&literalAffirmation(message,value);
      accepted[key]=literalText||['departCity','destination'].includes(key)&&cityName(value)===cityName(parsed[key])?value:parsed[key];
      if(!same(value,parsed[key]))replaced.push(key);
      continue;
    }
    if(['departCity','destination'].includes(key)&&citySource(key,value,message)){accepted[key]=value;continue;}
    // Free text stays open to arbitrary interests and needs. Calendar,
    // numeric, boolean and enum fields require typed source parsing.
    const asked=(awaiting?.questionSpecs||[]).some(q=>q.field===key);
    if(FREE_TEXT.has(key)&&(asked||TOPICS[key].test(message))&&!/[?？]/.test(message)&&!(turn.clearFields||[]).includes(key)){
      if(Array.isArray(value)){
        const values=value.filter(x=>literalAffirmation(message,x));
        if(values.length){accepted[key]=values;if(!same(value,values))replaced.push(key);continue;}
      }else if(typeof value==='string'&&literalAffirmation(message,value)){
        if(key!=='schoolNameOrAddress'||/学校|学院|大学|校区|校门|地址|路|街|号/.test(message)){accepted[key]=value;continue;}
      }
    }
    discarded.push(key);
  }
  const clears=(clearFields||[]).filter(key=>{
    if((turn.clearFields||[]).includes(key)&&!Object.hasOwn(accepted,key))return true;
    discarded.push('clear:'+key);return false;
  });
  return {facts:accepted,clearFields:clears,discarded,replaced};
}

module.exports={groundExplicitFacts,explicitTripRestart,cityPolarity};
