'use strict';
// Call only with a revalidated, single-service provider entry. Bare amounts,
// package totals and promotional lower bounds never establish a unit fare.
function singleFareBasis(proof,amount){
 const quote=typeof proof?.quote==='string'?proof.quote:'';
 if(!proof?.serviceCode||typeof amount!=='number'||!Number.isFinite(amount)||amount<0)return null;
 if(/(?:[¥￥]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*元)\s*起/.test(quote))return null;
 if(/往返(?:总价|票价|价格)|起价|起步|均价|平均|示例|假设|预估|估算|起(?:\s|$)|限(?:学生|儿童|会员)|学生价|儿童价|优惠券|包车|整车|元\s*[／/]\s*(?:团|车)|全团|每团/.test(quote))return null;
 if(/(?:每人|单人|元\s*[／/]\s*人)/.test(quote))return {basis:'explicit_single_person',note:'供应方明确单人单程参考价'};
 const seat=/(?:二等座|一等座|商务座|硬座|软座|硬卧|软卧|无座|经济舱|公务舱|头等舱)\s*(?:票价|参考价|价格|[：:]|\s)*[¥￥]\s*(\d+(?:\.\d+)?)(?![\d.])/.exec(quote);
 const prices=[...quote.matchAll(/[¥￥]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*元/g)];
 return seat&&prices.length===1&&Math.round(Number(seat[1])*100)===Math.round(amount*100)?{basis:'provider_single_seat_card',note:'按供应方单班次坐席/舱位单票参考价，每人每程一票测算；未锁价，师生优惠及全团同价余量待核实'}:null;
}
module.exports={singleFareBasis};
