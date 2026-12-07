'use strict';
// Three independent layers: HTTP/CLI availability, returned business content,
// and eligibility for later same-entry price validation. None confirms stock.
// This pure helper never changes or truncates the original provider receipt.
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const texts=x=>[x?.markdown,x?.summary,typeof x?.data==='string'?x.data:null].filter(v=>typeof v==='string'&&v.trim());
const plain=x=>String(x||'').replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/[*_`>#|]/g,'').trim();
const transportKind=k=>/^(?:rail|air|road|local_transport|transport_comparison|transport_leg)$/.test(k||'');
function navigationLink(link){try{const u=new URL(link);return /(?:^|\.)(?:amap\.com|map\.baidu\.com|maps\.baidu\.com|map\.qq\.com|maps\.google\.[a-z.]+)$/.test(u.hostname)||/\/maps\/(?:dir|place)\b|\/direction(?:\/|\?)/.test(u.pathname);}catch{return false;}}
function bodyData(value){if(Array.isArray(value))return value.length>0;if(!object(value))return false;return Object.keys(value).some(k=>!['statusCode','status','code','msg','message','success','ok'].includes(k)&&value[k]!==null&&value[k]!==''&&(!Array.isArray(value[k])||value[k].length));}
function assessResourceBusiness(raw,{httpStatus=raw?.upstreamHttpStatus??null,queryKind=raw?.queryKind||null}={}){
 const status=Number.isInteger(httpStatus)?httpStatus:null;
 const base={semanticsVersion:1,upstreamHttpStatus:status,httpAvailable:status===null?null:status>=200&&status<300,providerReportedSuccess:raw?.ok===true||raw?.status==='success'||raw?.statusCode===0,businessStatus:'error',usableEvidence:false,businessReason:'invalid_payload',priceEvidenceStatus:'not_eligible',verification:'business_content_only_not_quote_inventory_or_booking'};
 if(!object(raw))return base;
 if(status!==null&&!base.httpAvailable)return {...base,businessReason:'http_unsuccessful'};
 if(raw.ok===false||raw.status==='error'||typeof raw.statusCode==='number'&&raw.statusCode!==0)return {...base,businessReason:'provider_unsuccessful'};
 const body=texts(raw).map(plain).join('\n'),message=plain(raw.message||raw.msg||''),text=[body,message].filter(Boolean).join('\n');
 const unsupported=/(?:这些|该|此|本项|本类|相关)(?:服务|业务|功能)[^。！!\n]{0,30}(?:不在|未在)[^。！!\n]{0,15}(?:服务|支持)范围|(?:这些|该|此|本项|本类|相关)(?:服务|业务|功能)[^。！!\n]{0,12}(?:尚不|暂不|不再|目前不)(?:支持|提供)|(?:超出|不属于)[^。！!\n]{0,15}(?:当前|目前|本平台)?(?:服务|业务)范围/;
 if(unsupported.test(text))return {...base,businessStatus:'unsupported',businessReason:'explicit_business_unsupported'};
 if(!body&&!bodyData(raw.data))return {...base,businessStatus:'empty',businessReason:'no_business_body_or_data'};
 if(/^(?:很抱歉[，,。!！\s]*)?(?:暂未|没有|未能|尚未|未|暂无)(?:为您)?(?:查询到|查到|找到|获取到|获得)?(?:任何|符合条件的|相关的?|可用的?)?(?:结果|业务数据|相关数据|有效数据|内容|数据)[。！!\s]*(?:请[^\n。]*[。！!\s]*)?$/.test(body))return {...base,businessStatus:'empty',businessReason:'explicit_no_results'};
 const links=[...(Array.isArray(raw.links)?raw.links:[]),...[...texts(raw).join('\n').matchAll(/https?:\/\/[^\s)<>]+/g)].map(m=>typeof m==='string'?m:m[0])],nav=links.some(navigationLink),nonNav=links.some(x=>typeof x==='string'&&/^https?:\/\//.test(x)&&!navigationLink(x));
 if(transportKind(queryKind)){
  const estimate=/导航|打车估算|估算|预估|起价|起步价|[\d.]\s*元起/.test(body),unit=/每人|单人|每车每趟|每辆每趟|元\s*[／/]\s*(?:人|张|车|辆)/.test(body),product=/\b(?:[GDKTZCYLS]\d{1,5}|[A-Z0-9]{2}\d{3,4})\b|商家[：:]|车型[：:]|产品[：:]/.test(body),price=/(?:\d+(?:\.\d+)?\s*元|[¥￥]\s*\d)/.test(body);
  if((nav&&!nonNav)||(estimate&&!(nonNav&&unit&&product&&price)))return {...base,businessStatus:'information_only',businessReason:nav?'navigation_is_not_a_transport_quote':'estimate_or_floor_is_not_a_quote'};
 }
 const amountPresent=/(?:\d+(?:\.\d+)?\s*(?:元|块|CNY)|[¥￥]\s*\d|免费|免票)/i.test(body);
 return {...base,businessStatus:'returned',usableEvidence:true,businessReason:'business_content_returned_not_independently_verified',priceEvidenceStatus:amountPresent?'requires_entry_verification':'not_present'};
}
function annotateResourceReceipt(raw,context){return {...raw,...assessResourceBusiness(raw,context)};}
function isUsableResourceReceipt(receipt,context={}){const p=receipt?.payload||receipt;if(p?.usableEvidence===false)return false;return assessResourceBusiness(p,{httpStatus:p?.upstreamHttpStatus??context.httpStatus??null,queryKind:context.queryKind||p?.queryKind}).usableEvidence;}
module.exports={assessResourceBusiness,annotateResourceReceipt,isUsableResourceReceipt};
