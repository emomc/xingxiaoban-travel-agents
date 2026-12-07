'use strict';

// Literal audience/participation requirements only. No inferred age, medical
// diagnosis, teacher ratio, treatment, or promise of safe access is produced.
const N='[0-9零〇一二两三四五六七八九十百千万]+';
const NEG=/(?:不需要|无需|不用|不要求|不要(?:安排|提供)?|不必|取消|去掉|撤回|不是|并非|非|不再需要|不再要求)\s*$/;
const SOFT=/喜欢|爱吃|偏爱|最好|希望|尽量|倾向|感兴趣/;
const HARD=/必须|务必|需要|要求|要有|需有|只能|不能|不可|禁止|避免|忌口|不吃|不要吃|不许/;
const array=v=>Array.isArray(v)?v.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim()):[];
const cut=v=>String(v||'').trim().slice(0,100);
function number(raw){
  if(/^\d+$/.test(raw))return Number(raw);
  if(!raw||!new RegExp('^'+N+'$').test(raw)||/[百千万][一二两三四五六七八九]$/.test(raw))return null;
  const digit={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
  if(!/[十百千万]/.test(raw))return raw.length===1?digit[raw]:null;
  let total=0,part=0,last=0;for(const c of raw){if(c in digit)last=digit[c];else{const u={十:10,百:100,千:1000,万:10000}[c];if(u===10000){total+=(part+last)*u;part=0;}else part+=(last||1)*u;last=0;}}return total+part+last;
}
function negativeBefore(clause,index){return NEG.test(clause.slice(0,index));}
function personalHistory(clause){return /去年|上次|以前|曾经|过去/.test(clause)&&!/本次|这次|现在|仍然|继续/.test(clause);}
function meaningfulClause(raw){return raw.trim().replace(/^[那我但则所以然后且及和]+(?=需要|必须|取消|不要)/,'');}
function addUnique(target,value){if(value&&!target.includes(value))target.push(value);}
function ingredientParts(raw){return raw.replace(/^(?:对|食用|吃|接触)\s*/,'').replace(/(?:严重|轻微|有点|有些|曾经)$/,'').split(/[、和及与/]/).map(x=>x.trim()).filter(x=>x.length>0&&x.length<=18&&!/喜欢|日期|预算|人数|出发|老师|学生|可能|也许|好像|疑似/.test(x));}
function dietIngredient(value){return value.replace(/^(?:过敏食材|忌口食材)[：:]/,'').replace(/^(?:不能吃|不可吃|忌口|不吃|禁食|避免食用|避免|对)/,'').replace(/(?:过敏|忌口|要求|限制|食材|过敏要求|过敏限制)$/,'').trim();}
function paceParts(value){return typeof value==='string'?value.split(/[；;]/).map(x=>x.trim()).filter(Boolean):[];}
function isWalkPace(x){return /步行|走路|走\s*\d|步数|公里|千米|分钟|小时/.test(x);}

function analyzeAudience(message,previous={}){
  if(typeof message!=='string')return {facts:{},pendingFacts:{},clearFields:[],questions:[],evidence:{}};
  const clauses=message.split(/[，,。；;！!\n]/).map(meaningfulClause).filter(Boolean),facts={},pendingFacts={},clear=new Set(),questions=[],evidence={};
  const note=(field,raw)=>{evidence[field]||=[];addUnique(evidence[field],cut(raw));};
  const ask=(field,question)=>{if(!questions.some(x=>x.field===field))questions.push({field,question});};
  const resultArray=(field,next,changed)=>{if(changed)facts[field]=[...new Set(next)];};

  // A school visit, a teacher being present, or a number of students is not a
  // statement of their stage/age. Preserve explicitly mixed stages as mixed.
  let stages=[],stageRemoved=false;
  const stageRegex=/(?:小学(?:[一二三四五六1-6]年级)?(?:学生|生)?|初中(?:[一二三1-3]年级)?(?:学生|生)?|高中(?:[一二三1-3]年级)?(?:学生|生)?|初[一二三1-3]|高[一二三1-3]|大学(?:学生|生)?|本科生|专科生|中职(?:学生|生)?|高职(?:学生|生)?|研究生|硕士生|博士生|幼儿园(?:[小中大]班)?)/g;
  for(const clause of clauses){
    if(personalHistory(clause))continue;
    if(/(?:学段|年级|学生阶段).{0,8}(?:未定|没定|不确定|待定)|(?:取消|清空|不再限定).{0,8}(?:学段|年级)/.test(clause)){stageRemoved=true;continue;}
    const matches=[...clause.matchAll(stageRegex)];if(!matches.length)continue;
    const stageParty=matches.some(m=>/^师生/.test(clause.slice(m.index+m[0].length))&&(new RegExp(`${N}\\s*(?:名|位|人)?\\s*$`).test(clause.slice(0,m.index))||/(?:我们|本次|这次|同行|团队)(?:有|是|为|都是|均为)?\s*$/.test(clause.slice(0,m.index))||!clause.slice(0,m.index).trim()));
    const participant=stageParty||/(?:学段|年级|学生|小学生|中学生|高中生|大学生|本科生|专科生|研究生|硕士生|博士生|幼儿园[小中大]班)/.test(clause)||/^(?:我们|全是|都是|是|为)?\s*(?:小学|初中|高中|初[一二三]|高[一二三]|大学|中职|高职|幼儿园)/.test(clause);
    if(!participant||/参观|探访|考察|拜访|走访/.test(clause)&&!/学生(?:都是|是|为)|学段|年级/.test(clause))continue;
    if(/还是|或者|小学或|初中或|高中或|未定|没定|不确定|吗|是否/.test(clause)){ask('studentStage','本次学生的实际学段或年级是什么？多个学段同行可以分别说明。');continue;}
    for(const m of matches){
      if(negativeBefore(clause,m.index)){if(typeof previous.studentStage==='string'&&previous.studentStage.includes(m[0]))stageRemoved=true;continue;}
      addUnique(stages,m[0]);note('studentStage',m[0]);
    }
  }
  if(stages.length)facts.studentStage=stages.join('；');else if(stageRemoved){clear.add('studentStage');note('studentStage','撤回或未定的学段');}

  let access=array(previous.accessibilityNeeds),accessChanged=false;
  const accessTerms=/轮椅通道|轮椅通行|无障碍卫生间|无障碍通道|无障碍设施|无障碍|轮椅|无台阶|少台阶|避开楼梯|全程电梯|电梯|不能长时间站立|不能久站|行动不便|行走困难/g;
  for(const clause of clauses){
    if(personalHistory(clause))continue;
    if(/(?:取消|清空|去掉|不需要|无需)(?:所有|全部|原先|原来|之前|的)?(?:的)?(?:无障碍|行动|通行)(?:要求|需求|限制)(?:了)?$/.test(clause)){access=[];accessChanged=true;note('accessibilityNeeds',clause.match(/(?:取消|清空|去掉|不需要|无需).{0,30}/)[0]);continue;}
    for(const m of clause.matchAll(accessTerms)){
      const before=clause.slice(0,m.index),after=clause.slice(m.index+m[0].length),remove=NEG.test(before)||/^(?:要求|需求)?(?:取消|不用|不需要)/.test(after);
      if(remove){const kept=access.filter(x=>!x.includes(m[0])&&!(m[0]==='轮椅'&&x.includes('轮椅')));if(kept.length!==access.length){access=kept;accessChanged=true;}note('accessibilityNeeds',(before.slice(-8)+m[0]).trim());continue;}
      const bare=clause===m[0],limitation=/不能长时间站立|不能久站|行动不便|行走困难/.test(m[0]),explicit=HARD.test(before)||/使用|乘坐|坐$/.test(before)||/使用者|通行|出入/.test(after);
      if(!bare&&!limitation&&!explicit||SOFT.test(before)&&!HARD.test(before)||/吗|是否|有没有/.test(clause))continue;
      const value=m[0];if(!access.some(x=>x===value)){access.push(value);accessChanged=true;}note('accessibilityNeeds',value);
    }
  }
  resultArray('accessibilityNeeds',access,accessChanged);

  let dietary=array(previous.dietaryNeeds),dietChanged=false;
  const removeDiet=(predicate,raw)=>{const next=dietary.filter(x=>!predicate(x));if(next.length!==dietary.length){dietary=next;dietChanged=true;}note('dietaryNeeds',raw);};
  const addDiet=(value,raw)=>{if(!dietary.includes(value)){dietary.push(value);dietChanged=true;}note('dietaryNeeds',raw);};
  for(const clause of clauses){
    if(personalHistory(clause))continue;
    if(/(?:取消|清空|去掉|不需要|无需)(?:所有|全部|原先|原来|之前|的)?(?:的)?(?:忌口|饮食要求|餐食要求|饮食限制)(?:了)?$/.test(clause)){dietary=[];dietChanged=true;note('dietaryNeeds',clause.match(/(?:取消|清空|去掉|不需要|无需).{0,30}/)[0]);continue;}
    for(const m of clause.matchAll(/清真(?:餐|饮食)?|严格素食|纯素(?:食)?|素食|吃素/g)){
      const before=clause.slice(0,m.index),after=clause.slice(m.index+m[0].length),family=/清真/.test(m[0])?'清真':'素食';
      if(NEG.test(before)||/(?:不|不吃|不要吃|不选)\s*$/.test(before)||/^(?:要求|需求)?(?:取消|不用|不需要)/.test(after)){removeDiet(x=>family==='清真'?x.includes('清真'):/素食|纯素|吃素/.test(x),(before.slice(-8)+m[0]).trim());continue;}
      if(/吗|是否|喜欢|爱吃|偏爱|展览|研学主题|文化主题|回族/.test(clause)&&!HARD.test(before))continue;
      if(clause!==m[0]&&!HARD.test(before)&&!/坚持|一直|全程|只吃/.test(before)&&!/(?:餐食|饮食)(?:要求|需求)?[:：]/.test(before))continue;
      addDiet(m[0],m[0]);
    }
    const allergy=/对?\s*([^，,。；;]{1,42}?)\s*(?:严重|轻微)?过敏/g;
    for(const m of clause.matchAll(allergy)){
      let rawFood=m[1].trim(),remove=/不再|并不|不是|取消|去掉|撤回/.test(rawFood)||/^(?:要求|限制)?(?:取消|不用|不需要)/.test(clause.slice(m.index+m[0].length));
      if(/(?:不|没有|并不|不过)$/.test(rawFood))continue;
      const cancellation=/^(?:取消|去掉|撤回)(?:对)?(.+?)(?:的)?$/.exec(rawFood);if(cancellation)rawFood=cancellation[1];
      rawFood=rawFood.replace(/^.*?(?:对|食材是|食材为|过敏食材[：:])/, '').replace(/^(?:有(?:人|学生|师生)|需要注意|注意|保留|仍然|仍对|不再对|不是对)/,'');
      const foods=ingredientParts(rawFood);if(!foods.length||/可能|也许|好像|疑似|吗|是否/.test(clause))continue;
      const minimalQuote=/对[^，,。；;]{1,42}过敏/.exec(m[0])?.[0]||m[0];
      for(const food of foods){const key=food.replace(/(?:的)?要求$/,'');if(!key)continue;if(remove)removeDiet(x=>x.includes('过敏')&&dietIngredient(x)===key,cut(minimalQuote));else addDiet('过敏食材：'+key,cut(minimalQuote));}
    }
    // Explicitly saying an ingredient is not an allergy removes that allergy
    // entry only; a separately stated dietary restriction is preserved.
    for(const m of clause.matchAll(/对?\s*([^，,。；;]{1,30}?)\s*(?:并不|不|没有)过敏/g)){
      for(const food of ingredientParts(m[1]))removeDiet(x=>x.includes('过敏')&&dietIngredient(x)===food,cut(m[0]));
    }
    for(const m of clause.matchAll(/(?:不能吃|不可吃|忌口(?:食材)?[：:]?|禁食|不吃|不要吃|避免食用)\s*([^，,。；;]{1,35})/g)){
      if(SOFT.test(clause.slice(0,m.index))&&!HARD.test(clause.slice(0,m.index))||/不喜欢|不爱吃|吗|是否/.test(clause))continue;
      const foods=ingredientParts(m[1].replace(/(?:的)?(?:要求|限制|了)$/,''));for(const food of foods){if(NEG.test(clause.slice(0,m.index)))removeDiet(x=>x.startsWith('忌口食材：')&&dietIngredient(x)===food,cut(m[0]));else if(!/清真|素食|纯素|吃素/.test(food))addDiet('忌口食材：'+food,cut(m[0]));}
    }
    for(const m of clause.matchAll(/(?:取消|去掉|撤回|不再需要|不需要|无需)(?:对)?\s*([^，,。；;]{1,25}?)(过敏要求|忌口要求|忌口|禁食要求|饮食限制|要求|限制)/g)){
      for(const food of ingredientParts(m[1]))removeDiet(x=>dietIngredient(x)===food&&(!m[2].startsWith('过敏')||x.includes('过敏')),cut(m[0]));
    }
  }
  resultArray('dietaryNeeds',dietary,dietChanged);

  let pace=paceParts(previous.pacePreference),paceChanged=false;
  for(const clause of clauses){
    if(personalHistory(clause))continue;
    if(/(?:取消|清空|不再要求)(?:所有|全部|原来|之前|的)?(?:的)?节奏和步行限制(?:了)?$/.test(clause)){pace=[];paceChanged=true;note('pacePreference',clause);continue;}
    if(/(?:取消|清空|不再要求)(?:所有|全部|原来|之前|的)?(?:的)?(?:节奏要求|节奏偏好)(?:了)?$/.test(clause)){pace=pace.filter(isWalkPace);paceChanged=true;note('pacePreference',clause);continue;}
    if(/(?:不限制|取消|去掉|不再限制).{0,10}(?:步行|走路|步数)|(?:步行|走路|步数).{0,10}(?:不限|不限制|取消)/.test(clause)){pace=pace.filter(x=>!isWalkPace(x));paceChanged=true;note('pacePreference',clause);continue;}
    const style=[...clause.matchAll(/轻松|慢节奏|休闲|适中|均衡|紧凑|快节奏/g)];
    const positive=style.filter(m=>!NEG.test(clause.slice(0,m.index))&&!/^(?:要求|节奏)?(?:取消|不用|不需要)/.test(clause.slice(m.index+m[0].length)));
    if(positive.length){
      if(/还是|或者|或|没定|未定|不确定|吗|是否/.test(clause)){ask('pacePreference','行程节奏最终偏向哪一种？可以保留明确的步行上限。');}
      else{const last=positive.at(-1)[0];pace=pace.filter(isWalkPace);pace.unshift(last);paceChanged=true;note('pacePreference',last);}
    }else if(style.length&&/(?:取消|去掉|不再要求|不需要)/.test(clause)){pace=pace.filter(isWalkPace);paceChanged=true;note('pacePreference',clause);}
    const walking=/(?:每(?:天|日|次)|一天|单次)?\s*(?:步行|走路|步数|走)(?:时间|距离|上限)?\s*(?:不超过|不能超过|最多|上限(?:为|是)?|控制在|改为|改成)\s*([0-9一二两三四五六七八九十百千万.]+)\s*(公里|千米|米|步|分钟|小时)|(?:每(?:天|日|次)|一天|单次)\s*(?:最多|不超过|不能超过)\s*(?:步行|走路|走)?\s*([0-9一二两三四五六七八九十百千万.]+)\s*(公里|千米|米|步|分钟|小时)(?:步行|走路)?/.exec(clause);
    if(walking){
      if(/到|至|或者|还是|或/.test(clause.slice(walking.index+walking[0].length))){ask('pacePreference','步行上限出现了范围或备选值，请确认实际采用哪个上限。');continue;}
      const n=/^\d+(?:\.\d+)?$/.test(walking[1]||walking[3])?Number(walking[1]||walking[3]):number(walking[1]||walking[3]);
      if(!Number.isFinite(n)||n<0){ask('pacePreference','请填写明确的步行上限和单位。');continue;}
      const raw=walking[0].trim();pace=pace.filter(x=>!isWalkPace(x));pace.push(raw);paceChanged=true;note('pacePreference',raw);
    }else if(/少走路|少步行|不能久走|不能长时间行走/.test(clause)&&!/喜欢|吗|是否/.test(clause)){pace=pace.filter(x=>!isWalkPace(x));const raw=clause.match(/少走路|少步行|不能久走|不能长时间行走/)[0];pace.push(raw);paceChanged=true;note('pacePreference',raw);}
  }
  if(paceChanged){if(pace.length)facts.pacePreference=pace.join('；');else clear.add('pacePreference');}

  // This module never writes groupSize or fills one subgroup by subtraction.
  const counts={studentCount:[],teacherCount:[]};
  const roleField=role=>/学生|同学/.test(role)?'studentCount':'teacherCount';
  for(const clause of clauses){
    if(personalHistory(clause))continue;
    for(const field of ['studentCount','teacherCount']){
      const role=field==='studentCount'?'学生|同学':'老师|教师';
      if(new RegExp(`(?:${role})(?:人数)?.{0,8}(?:未定|没定|不确定|待定)|(?:取消|清空).{0,8}(?:${role})(?:人数)?`).test(clause)){clear.add(field);note(field,clause);}
      if(new RegExp(`(?:没有|无|不带)(?:${role})`).test(clause))counts[field].push({value:0,raw:clause,negated:false});
    }
    const patterns=[new RegExp(`(${N})\\s*(?:名|位|人|个)(?:带队)?(学生|同学|老师|教师)`,'g'),new RegExp(`(学生|同学|老师|教师)(?:人数)?\\s*(?:为|是|有|共|改为|改成|调整为|：|:)?\\s*(${N})\\s*(?:名|位|人|个)?`,'g')];
    for(let i=0;i<patterns.length;i++)for(const m of clause.matchAll(patterns[i])){
      const role=i===0?m[2]:m[1],rawNumber=i===0?m[1]:m[2],value=number(rawNumber),field=roleField(role),prefix=clause.slice(0,m.index);
      const approximate=/约|大概|大约|左右|几名|几位|可能|至少|最多|不超过/.test(clause)||new RegExp(`${N}\\s*(?:到|至|—|~|～|-)\\s*${N}`).test(clause)||/\d+\.\d+/.test(clause);
      counts[field].push({value,raw:cut(m[0]),negated:NEG.test(prefix),approximate,clause});
    }
  }
  const proposed={};
  for(const[field,rows]of Object.entries(counts)){
    if(!rows.length)continue;
    const usable=rows.filter(x=>!x.negated),values=[...new Set(usable.map(x=>x.value))];
    if(!usable.length){if(rows.some(x=>x.value===previous[field]))clear.add(field);continue;}
    if(usable.some(x=>!Number.isSafeInteger(x.value)||x.value<0||x.value>10000||x.approximate)){ask(field,'请确认本次'+(field==='studentCount'?'学生':'教师')+'人数的明确整数；范围或约数暂不当作确定人数。');continue;}
    const corrected=/改为|改成|调整为|更正|不是.{0,20}(?:而是|是)/.test(usable.at(-1).clause||message);
    if(values.length>1&&!corrected){ask(field,'本轮出现了不同的'+(field==='studentCount'?'学生':'教师')+'人数，请确认实际人数。');continue;}
    proposed[field]=usable.at(-1).value;note(field,usable.at(-1).raw);
  }
  const countOf=field=>proposed[field]??(clear.has(field)?undefined:previous[field]);
  const students=countOf('studentCount'),teachers=countOf('teacherCount');
  const totalPattern=new RegExp(`(?:总人数|一共|共计|合计|总共|总计|师生(?:共|一共|总共|合计)|(?<!学生|同学|老师|教师)人数)(?:为|是|改为|改成|调整为|：|:)?\\s*(${N})\\s*(?:名|位|人)?|(${N})\\s*(?:名|位)?师生`,'g');
  const totalMatches=[...message.matchAll(totalPattern)].filter(m=>!NEG.test(message.slice(0,m.index)));
  const totalMatch=totalMatches.at(-1),total=totalMatch?number(totalMatch[1]||totalMatch[2]):previous.groupSize;
  evidence.explicitGroupTotal=Boolean(totalMatch);
  if(new Set(totalMatches.map(m=>number(m[1]||m[2]))).size>1&&!/改为|改成|调整为|更正|不是.{0,20}(?:而是|是)/.test(message))ask('groupSize','本轮有多个师生总人数，请确认本次总人数和学生、教师分项。');
  if(Number.isSafeInteger(students)&&Number.isSafeInteger(teachers)&&Number.isSafeInteger(total)&&students+teachers!==total){
    // Keep only this turn's explicit subgroup candidates, without approving
    // them. The controller may restore them after a later total confirmation.
    Object.assign(pendingFacts,proposed);
    ask('groupSize',`学生${students}人加教师${teachers}人合计${students+teachers}人，与总人数${total}人不一致；请确认总数和分项。`);
  }else Object.assign(facts,proposed);
  for(const key of Object.keys(facts))clear.delete(key);
  return {facts,pendingFacts,clearFields:[...clear],questions,evidence};
}
module.exports={analyzeAudience};
