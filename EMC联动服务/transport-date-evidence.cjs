'use strict';
// Dates must come from this one provider service entry, never the requested
// query, receipt heading, server clock or a presumed next/same-day arrival.
const escape=x=>String(x).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const DATE='(\\d{4})[年/-](\\d{1,2})[月/-](\\d{1,2})(?:日|号)?';
function iso(y,m,d){const s=y+'-'+m.padStart(2,'0')+'-'+d.padStart(2,'0'),v=new Date(s+'T00:00:00Z');return /^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(v.getTime())&&v.toISOString().slice(0,10)===s?s:null;}
function exact(x){return typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&iso(...x.split('-'))===x;}
const clock=x=>typeof x==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x);
const minute=x=>Number(x.slice(0,2))*60+Number(x.slice(3));
const unique=x=>[...new Set(x.filter(Boolean))];
function literalServiceDateEvidence(quote,{depart,arrive,departureDateExact}={}){
 const out={valid:true,providerDepartureDateExact:null,arrivalDateExact:null,ambiguous:false,reason:null,dates:[]};
 const reject=(reason,ambiguous=false)=>({...out,valid:false,reason,ambiguous});
 if(typeof quote!=='string'||quote.length>20000)return reject('invalid_service_entry');
 if(departureDateExact!==undefined&&departureDateExact!==null&&!exact(departureDateExact))return reject('invalid_requested_date');
 const tokens=[];for(const m of quote.matchAll(new RegExp(DATE,'g'))){const date=iso(m[1],m[2],m[3]);if(!date)return reject('invalid_provider_date');const before=quote.slice(Math.max(0,m.index-16),m.index);if(/(?:查询|更新|发布|采集|检索|开售|预售|售票|报价有效|有效期|截止)(?:日期|时间|于|至|到|为|[：:\s]){0,5}$/.test(before))continue;tokens.push({date,start:m.index,end:m.index+m[0].length});}out.dates=unique(tokens.map(t=>t.date));
 if(!tokens.length)return out;
 const collect=(patterns)=>unique(patterns.flatMap(pattern=>[...quote.matchAll(new RegExp(pattern,'g'))].filter(m=>!/^(?:出发|发车|起飞|启程|发站|到达|抵达|落地|到站)/.test(m[0])||!/[0-2]\d:[0-5]\d\s*$/.test(quote.slice(Math.max(0,m.index-8),m.index))).map(m=>iso(m[1],m[2],m[3]))));
 const depWord='出发|发车|起飞|启程|发站',arrWord='到达|抵达|落地|到站';
 const dated=(time,word)=>[DATE+'\\s*'+escape(time)+'\\s*(?:'+word+')','(?:'+word+')(?:日期|时间)?\\s*[：:]?\\s*'+DATE+'(?:\\s*'+escape(time)+')?', '(?:'+word+')(?:日期|日)\\s*[：:]?\\s*'+DATE];
 const departures=clock(depart)?collect([...dated(depart,depWord),DATE+'\\s*'+escape(depart)+'(?=\\s*(?:[—–~～-]|至))']):collect(['(?:'+depWord+')(?:日期|日)\\s*[：:]?\\s*'+DATE]);
 const arrivals=clock(arrive)?collect(dated(arrive,arrWord)):collect(['(?:'+arrWord+')(?:日期|日)\\s*[：:]?\\s*'+DATE]);
 // Explicit date+clock ranges identify both endpoints without requiring a
 // guessed overnight offset. Bare end clocks alone remain dateless.
 if(clock(depart)&&clock(arrive))for(const m of quote.matchAll(new RegExp(DATE+'\\s*'+escape(depart)+'\\s*(?:[—–~～-]|至)\\s*'+DATE+'\\s*'+escape(arrive),'g'))){departures.push(iso(m[1],m[2],m[3]));arrivals.push(iso(m[4],m[5],m[6]));}
 let ds=unique(departures),as=unique(arrivals);
 if(ds.length>1||as.length>1)return reject('ambiguous_provider_dates',true);
 // A leading service date may be separated from its departure clock by the
 // service code, endpoints or seat. This is the provider's entry, not query.
 if(!ds.length){const leading=new RegExp('^\\s*(?:(?:出行|乘车|航班|服务)?日期\\s*[：:]?\\s*)?'+DATE+'(?=\\s|[，,；;：:|｜])').exec(quote);if(leading){const date=iso(leading[1],leading[2],leading[3]);if(tokens.some(t=>t.start===leading.index+leading[0].indexOf(leading[1]))&&!as.includes(date))ds=[date];}}
 // A unique otherwise-unlabelled date in this service card constrains the
 // service date, including conventional trailing date cards. A sole explicit
 // arrival date is never reused as a departure date.
 if(!ds.length&&!as.length&&out.dates.length===1)ds=[out.dates[0]];
 const assigned=new Set([...ds,...as]);if(out.dates.some(d=>!assigned.has(d)))return reject('ambiguous_provider_dates',true);
 out.providerDepartureDateExact=ds[0]||null;out.arrivalDateExact=as[0]||null;
 if(out.providerDepartureDateExact&&departureDateExact&&out.providerDepartureDateExact!==departureDateExact)return reject('departure_date_mismatch');
 const departure=out.providerDepartureDateExact||departureDateExact;
 if(out.arrivalDateExact&&departure&&(out.arrivalDateExact<departure||out.arrivalDateExact===departure&&clock(depart)&&clock(arrive)&&minute(arrive)<minute(depart)))return reject('arrival_before_departure');
 return out;
}
function serviceDateEvidence(quote,options={}){return require('./service-card-dates.cjs').cardDates(literalServiceDateEvidence(quote,options),quote,options);}
module.exports={serviceDateEvidence};
