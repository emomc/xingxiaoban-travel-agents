'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{modeEvidence,requestedTransportModes,matchTransportPreference}=require('./transport-mode-evidence.cjs'),{Store}=require('./core.cjs');
const source=(serviceCode,text)=>({serviceCode,quote:text||`${serviceCode} 合成铁路参考`});
test('模式只由已匹配source entry与serviceCode识别，模型name和伪mode不参与',()=>{
 assert.deepEqual(modeEvidence('G123','G123 呼和浩特→包头 单人80元').mode,'rail');assert.equal(modeEvidence('G123','G123 呼和浩特→包头 单人80元').railType,'highspeed');assert.equal(modeEvidence('K1','K1 呼和浩特→包头 单人49元').railType,'conventional');assert.equal(modeEvidence('MU1234','MU1234 呼和浩特→北京 参考机票').mode,'air');assert.equal(modeEvidence('合成大巴','合成大巴 呼和浩特→包头 包车整车800元').mode,'road');assert.equal(modeEvidence('G123','只有K1合成票价').known,false);
});
test('只写包车不能接受真实铁路或航空，普速不能接受G/D/C，不能只检出发程',()=>{
 assert.equal(matchTransportPreference('包车',[source('K1')]).matches,false);assert.equal(matchTransportPreference('包车',[source('MU1234','MU1234 真实航班参考')]).matches,false);
 for(const code of ['G1','D2','C3'])assert.equal(matchTransportPreference('普速',[source(code)]).matches,false);
 assert.equal(matchTransportPreference('普速',[source('K1'),source('T2')]).matches,true);assert.equal(matchTransportPreference('高铁',[source('G1'),source('K2')]).matches,false);
});
test('明确铁路或飞机等备选每腿可符合任一种，不把单一要求猜成混合交通',()=>{
 assert.equal(matchTransportPreference('铁路或者飞机',[source('K1'),source('MU1234','MU1234 航班参考')]).matches,true);assert.equal(matchTransportPreference('高铁或者包车',[source('G1'),source('合成大巴','合成大巴 包车整车参考')]).matches,true);assert.equal(matchTransportPreference('高铁或者飞机',[source('K1'),source('MU1234','MU1234 航班参考')]).matches,false);
 assert.equal(matchTransportPreference('铁路',[source('K1'),source('MU1234','MU1234 航班参考')]).matches,false);
});
test('要求与供应方模式不明确均保留未知，不把名称或火车站地址猜成交通方式',()=>{
 for(const pref of ['',null,'暂时没有想好','怎么方便怎么来']){const x=matchTransportPreference(pref,[source('G1')]);assert.equal(x.preferenceKnown,false);assert.equal(x.matches,false);}
 assert.equal(matchTransportPreference('包车',[source('合成方案','合成方案 参考49元')]).matches,false);assert.equal(modeEvidence('合成方案','合成方案 火车站接送 参考49元').known,false);
 assert.equal(modeEvidence('G1234','G1234 航班号参考').known,false);assert.equal(modeEvidence('合成交通','合成交通 铁路或包车').known,false);
 assert.deepEqual(requestedTransportModes('不要飞机，坐高铁或者包车'),[{mode:'rail',railType:'highspeed'},{mode:'road',railType:null}]);
});
test('真实chooseTransport不能因模型方案名或伪sourceDates把K1/K2铁路选成包车',()=>{
 const store=new Store(':memory:','synthetic-legacy-mode-store-key-000000000000');try{
  const links=['https://example.invalid/mode-out','https://example.invalid/mode-back'],receipts=[{receiptId:'synthetic-mode',payload:{ok:true,links,markdown:`[K1 呼和浩特→包头 2026-11-20 09:00出发 2026-11-20 11:00到达 单人49元](${links[0]})\n[K2 包头→呼和浩特 2026-11-20 16:00出发 2026-11-20 17:00到达 单人49元](${links[1]})`}}],state={requirements:{departCity:'呼和浩特',destination:'包头',travelDateExact:'2026-11-20',travelDate:'2026年11月20日',returnDateExact:'2026-11-20',tripDays:1,travelTimeIncluded:true,transportMode:'包车'},artifacts:{}},leg=(train,from,to,depart,arrive,link)=>({train,from,to,depart,arrive,price:49,link,sourceDates:{quote:'合成包车已确认',mode:'road'}});
  store.chooseTransport(state,{data:{options:[{name:'合成包车方案',mode:'road',outbound:leg('K1','呼和浩特','包头','09:00','11:00',links[0]),return:leg('K2','包头','呼和浩特','16:00','17:00',links[1])}]}},receipts);assert.equal(state.transportOptions.length,0);assert.equal(state.recommendedTransport,null);
 }finally{store.db.close();}
});
