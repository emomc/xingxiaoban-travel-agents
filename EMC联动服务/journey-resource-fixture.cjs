'use strict';
// Synthetic test-only data. No provider call, purchase, real user or API key.
const {buildJourneyLegs}=require('./journey-legs.cjs');
const orchestrator=require('./journey-orchestrator.cjs');
function seedJourney(store,identity,{draft=false,venuesComplete=true}={}){
 const opened=store.open(identity);
 store.patch(opened.scope,{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',travelDateExact:'2026-11-20',returnDate:'2026年11月26日',returnDateExact:'2026-11-26',tripDays:7,travelTimeIncluded:true,groupSize:20,transportMode:'高铁或飞机或包车',studyDirection:'实践研学',budget:'人均不超过500元',budgetLimit:500,budgetBasis:'per_person',planningMode:draft?'draft':'guided'},0);
 const row=store.load(opened.scope),s=row.state;
 s.journeyStops=[['a','包头',2,'20','21'],['b','大同',2,'22','23'],['c','北京',3,'24','26']].map(([id,city,stayDays,from,to],i)=>({id:'synthetic-stop-'+id,order:i+1,city,stayDays,travelTimeIncluded:true,startDateExact:'2026-11-'+from,endDateExact:'2026-11-'+to,source:'user_constraint',raw:`合成用户明确第${i+1}站${city}${stayDays}天，2026年11月${from}日至${to}日`}));
 s.journeyReturnIntent={city:'天津',source:'user_constraint',raw:'合成用户明确最后回天津'};s.requirements.returnDestination='天津';
 s.journeyLegPlan=buildJourneyLegs(s);
 s.journeyLegIntents=s.journeyLegPlan.legs.slice(1,-1).map((l,i)=>({legId:l.id,from:l.from,to:l.to,dateRaw:'2026年11月'+['22','24'][i]+'日',dateExact:'2026-11-'+['22','24'][i],mode:'高铁或飞机或包车',source:'user_constraint',raw:'合成用户明确分段出发日'}));
 s.journeyLegPlan=buildJourneyLegs(s);s.run={id:'synthetic-journey-run',requestId:'synthetic-seed',message:'合成多城市验收数据',cursor:2,started:1};s.confirmedDestination=true;
 const e=orchestrator.ensure(s);
 if(venuesComplete)for(const stop of s.journeyStops){const entry=e.stops[stop.id];entry.venue={taskId:'synthetic-venues-'+stop.id,signature:orchestrator.entitySignature(s,'city_venues',stop.id),complete:true,stale:false,result:{role:'03',status:'draft',data:{candidates:[]}},resourceReceipts:[]};entry.selectedSpots=[];entry.explicitBlank=true;entry.selectionConfirmed=true;entry.selectionSource='user_input';}
 // This fixture represents an already user-confirmed empty daily plan. Build
 // it through the same pure controller used by Store, never by inventing a
 // dailyPlan.confirmed flag. The HTTP acceptance exercises all three turns.
 if(venuesComplete&&!draft){const daily=require('./journey-daily-planning.cjs');for(const stop of s.journeyStops){daily.gate(s,stop.id);for(const message of ['使用这份作息','每天上午0、下午0、晚上0','确认每日景点'])daily.handleTurn(s,message);if(!daily.complete(s,stop.id))throw Error('Synthetic confirmed daily fixture did not complete');}}
 store.save(opened.scope,s,row.revision);return {...opened,identity};
}
function syntheticProvider(query){
 const match=/查询(\d{4}-\d{2}-\d{2})(.+?)至(.+?)的/.exec(query);
 if(!match)return {ok:true,status:'success',providerFixture:'synthetic_only',markdown:'合成资源发现：无已核实班次或价格。',links:[]};
 const [,date,from,to]=match,link='https://example.org/synthetic-ticket/'+encodeURIComponent(from+'-'+to)+'?date='+date;
 const option={name:'G123合成参考',train:'G123',from,to,depart:'09:00',arrive:'11:00',price:80,link};
 return {ok:true,status:'success',providerFixture:'synthetic_only',markdown:`[合成协议验收 G123 ${from}→${to} ${date} 09:00出发 ${date} 11:00到达 单人80元](${link})`,links:[link],fixtureOption:option};
}
function legOption(jt){return syntheticProvider(`查询${jt.leg.dateExact}${jt.leg.from}至${jt.leg.to}的高铁`).fixtureOption;}
module.exports={seedJourney,syntheticProvider,legOption};
