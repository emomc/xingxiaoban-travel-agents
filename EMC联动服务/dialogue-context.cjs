'use strict';

// A short answer belongs to the most recent real assistant question in this
// trip. Starting collection adds no trip facts and never approves a proposal.
function shortAssent(message){
  const raw=String(message||'').trim().replace(/[\s，,]/g,'').replace(/[。！!～~]+$/u,'');
  return /^(?:是|是的|是啊|对|对的|对啊|对呀|没错|嗯|嗯嗯|嗯是的|嗯嗯是的|好|好的|好呀|好啊|可以|可以的|行|行的|行啊|没问题|当然|开始吧|那就开始|安排吧|就是想规划研学)$/.test(raw);
}
function planningInvitation(message){
  const raw=String(message||'');
  if(/例如|比如|示例|引用|原话|不提供.{0,8}规划/.test(raw))return false;
  return raw.split(/[？?\n]/).some(part=>/研学/.test(part)&&/规划|安排|组织|开始/.test(part)&&/吗|么|是否|是不是|要不要|需不需要|想不想|准备好|还是/.test(part)&&! /解释|讲解|介绍|了解|已经|完成|收费|费用|预算|票价|预售期|开放|预约/.test(part));
}
function planningOfferContext(history){
  const rows=Array.isArray(history)?history:[];
  let lastAssistant='';
  for(let i=rows.length-1;i>=0;i--){
    const row=rows[i],text=String(row.content||'');
    if(row.author==='user'){
      if(!shortAssent(text))break;
      continue;
    }
    if(row.author!=='assistant')continue;
    if(!lastAssistant)lastAssistant=text;
    if(planningInvitation(text))return {lastAssistantMessage:lastAssistant,offeredAction:'start_planning',offerMessage:text};
    // Recover the old "是的 -> 好的，随时告诉我" exchange, but do not
    // reuse an older offer across a different question or substantive topic.
    if(/[?？]|吗|么|是否/.test(text)||!/好的|我在这里|随时|继续规划/.test(text))break;
  }
  return {lastAssistantMessage:lastAssistant,offeredAction:null,offerMessage:''};
}
function acceptsPlanningOffer(input){
  const empty=Object.keys(input.confirmedRequirements||{}).length===0;
  if(input.pending||input.awaiting&&!(empty&&input.awaiting.kind==='requirements'))return false;
  const context=planningOfferContext(input.recentHistory);
  return shortAssent(input.originalMessage)&&context.offeredAction==='start_planning';
}

module.exports={shortAssent,planningInvitation,planningOfferContext,acceptsPlanningOffer};
