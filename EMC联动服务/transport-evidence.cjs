'use strict';
// Pure lexical evidence, not a station-to-city database. A station/airport
// without the requested city's name is never mapped to that city here.
const escape=x=>String(x).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function cityPattern(value){
 if(typeof value!=='string')return null;const city=value.trim().replace(/市$/,'');
 if(city.length<2||city.length>60||!/^\p{L}[\p{L}\p{M} ·.\-]*\p{L}$/u.test(city))return null;
 const suffix='(?:(?:东南|东北|西南|西北|东|西|南|北|中)(?:站)?|·[\\p{L}\\p{N}]{1,12}|[\\p{L}\\p{N}·]{0,12}(?:国际机场|机场|火车站|高铁站|车站|客运站|站))?';
 return escape(city)+'(?:市)?'+suffix;
}
function orderedEndpointEvidence(quote,fromCity,toCity){
 const from=cityPattern(fromCity),to=cityPattern(toCity),no={matched:false};
 if(!from||!to||fromCity.trim().replace(/市$/,'')===toCity.trim().replace(/市$/,'')||typeof quote!=='string'||quote.length>20000)return no;
 const start='(?:^|[\\s，,。.;；:：\\(（\\[【]|从)',end='(?=$|[\\s，,。.;；:：\\)）\\]】]|\\d{1,2}:\\d{2})';
 const direct=new RegExp(start+'('+from+')\\s*(→|->|—|–|-|至|到)\\s*('+to+')'+end,'u').exec(quote);
 if(direct&&!/经停|途经|经过|途径|换乘|中转/.test(direct[1]+direct[3]))return {matched:true,fromText:direct[1],toText:direct[3],delimiter:direct[2],proof:'explicit_ordered_city_names'};
 // Labels are local to one excerpt and ordered. Stopover/transfer labels are
 // deliberately excluded, so merely mentioning both cities is insufficient.
 const labelled=new RegExp('(?:出发(?:城市|地|站|机场)?|始发(?:站|地)?|起点|起飞(?:机场)?)\\s*[：:]\\s*('+from+')'+end+'[\\s，,;；]{1,4}(?:到达(?:城市|地|站|机场)?|终点(?:站)?|目的地|落地(?:机场)?)\\s*[：:]\\s*('+to+')'+end,'u').exec(quote);
 if(labelled&&!/经停|途经|经过|途径|换乘|中转/.test(labelled[1]+labelled[2]))return {matched:true,fromText:labelled[1],toText:labelled[2],delimiter:'explicit_labels',proof:'explicit_ordered_city_names'};
 return no;
}
const hasOrderedEndpoints=(...args)=>orderedEndpointEvidence(...args).matched===true;
module.exports={hasOrderedEndpoints,orderedEndpointEvidence};
