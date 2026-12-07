'use strict';
// Literal user choices only. This does not establish venue existence, opening,
// booking, location or capacity and never expands a city into guessed venues.
const VENUE=/图书馆|博物馆|科技馆|科学技术馆|纪念馆|展览馆|美术馆|艺术馆|文化馆|兵器城|公园|景区|动物园|植物园|遗址|故居|长城|古城|湿地|实践基地|研学基地|研学营地|体验中心|实践中心|科技中心|寺|庙/;
const NEG=/(?:不要|不再|不想|别|不|未|没)(?:再)?\s*$/;
function preservesSpotChoices(message){return /(?:已选|原选|场馆|景点)[^。；;！!]{0,250}(?:保持不变|维持不变|都不变|照旧|不更换)/.test(message||'')&&!/(?:取消|新增|追加|更换为|换成|改选|删除|移除)/.test(message||'');}
function explicitSpotChoices(message,{awaiting=null}={}){
 if(typeof message!=='string')return [];
 if(preservesSpotChoices(message))return [];
 const options=new Set((awaiting?.kind==='spots'?awaiting.options||[]:[]).map(x=>x?.name).filter(x=>typeof x==='string')),chosen=[];
 const add=raw=>{
  for(const part of raw.split(/、|，|,|\n|和|及|与|还有|以及/)){
   let name=part.trim().replace(/^的\s*/,'').replace(/^(?:参观|游览|去|必选|场馆|景点)\s*[:：]?\s*/,'').replace(/(?:都)?(?:吧|即可|就好|作为景点|作为必选)[。！!\s]*$/,'').trim();
   if(!name||name.length>100||/不要|不去|不选|取消|不再|未定|没定|或者|还是|待选|推荐|候选|暂定|可能|考虑|[<>]/.test(name))continue;
   if((options.has(name)||VENUE.test(name))&&!/\d{1,2}[:：]\d{2}|第.{0,4}天|上午|下午|晚上|明天|后天|周[一二三四五六日末]|建议/.test(name))chosen.push(name);
  }
 };
 for(const clause of message.split(/[。；;！!]/)){
  const match=/(?:已经|已)(?:经)?(?:选择|选定|选好|选了|选)|(?:确定|决定)(?:要)?参观|必选(?:场馆|景点)?[:：]?/.exec(clause);
  if(match&&!NEG.test(clause.slice(0,match.index))&&!/可能|也许|是否|如果|假设|听说|据说|还没/.test(clause.slice(0,match.index).split(/[，,]/).at(-1))){const raw=clause.slice(match.index+match[0].length).split(/但|不过|不再|不要|其他|其余|请|，(?:预算|日期|天数|人数|人均)/)[0];add(raw);}
 }
 if(!chosen.length&&awaiting?.kind==='spots'&&!/选择|推荐|取消|不去|不选|不要|调整|预算|人数|天数|出发|返校|自己填写|手动填写|手填/.test(message))add(message.replace(/[。！!]+$/,''));
 return [...new Set(chosen)].slice(0,20);
}
module.exports={explicitSpotChoices,preservesSpotChoices};
