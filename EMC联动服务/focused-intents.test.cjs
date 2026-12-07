'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {detectFocusedIntent}=require('./focused-intents.cjs');
test('独立找餐馆只提明确城市、师生人数和素食条件，不默认整套旅行',()=>{
 const out=detectFocusedIntent('帮我找包头能接待20名师生的餐馆，素食');assert.equal(out.intent,'dining_search');assert.equal(out.conditions.city,'包头');assert.equal(out.conditions.groupSize,20);assert.deepEqual(out.conditions.dietaryNeeds,['素食']);assert.equal(out.sources.city.kind,'user_text');assert.equal(out.conditions.travelDate,undefined);
});
test('酒店日期保留缺年缺月原话，不从当前时钟或另一日期补全',()=>{
 const out=detectFocusedIntent('比较包头酒店，11月20入住21退房');assert.equal(out.intent,'lodging_search');assert.equal(out.conditions.city,'包头');assert.equal(out.conditions.checkInDate,'11月20');assert.equal(out.conditions.checkOutDate,'21');assert.equal(out.conditions.nightCount,undefined);assert.ok(!JSON.stringify(out).includes('2026'));
});
test('日期在入住退房标签前后和混合紧凑写法均不串用另一个日期',()=>{
 for(const [message,start,end]of [['找包头酒店，入住11月20退房11月21','11月20','11月21'],['找包头酒店，11月20入住，退房11月21','11月20','11月21'],['找包头酒店，入住11月20，11月21退房','11月20','11月21']]){const out=detectFocusedIntent(message);assert.equal(out.conditions.checkInDate,start,message);assert.equal(out.conditions.checkOutDate,end,message);}
 const alternatives=detectFocusedIntent('找包头酒店，11月20入住或21入住');assert.equal(alternatives.conditions.checkInDate,undefined);assert.deepEqual(alternatives.conditions.checkInDateAlternatives,['11月20','21']);
});
test('明确改行程餐费属于修改，不抢成餐馆检索或全程预算',()=>{
 const out=detectFocusedIntent('行程的餐费改为50元/人');assert.equal(out.intent,'trip_update');assert.equal(out.conditions.mealCostConstraint,'餐费改为50元/人');assert.equal(out.conditions.budget,undefined);
});
test('完整研学组织和行程设计优先，即便提到餐馆或酒店',()=>{
 for(const message of ['想组织研学，要住酒店，还要找餐馆','帮我们规划两天研学行程，要住宿酒店','继续研学规划，顺便找酒店','制定师生研学方案，需要酒店'])assert.equal(detectFocusedIntent(message).intent,'trip_planning',message);
 assert.equal(detectFocusedIntent('把这次行程里的酒店换掉').intent,'trip_update');
});
test('查看行程保持只读路由，指定日范围可提取，不能变成资源查询',()=>{
 const out=detectFocusedIntent('查看第2至3天行程，包括酒店和餐馆');assert.equal(out.intent,'trip_view');assert.equal(out.conditions.fromDay,2);assert.equal(out.conditions.toDay,3);
});
test('默认忽略注入的旧测试行程，开启继承也不污染新研学规划',()=>{
 const previous={destination:'旧测试城市',groupSize:17,dietaryNeeds:['过敏食材：花生'],schoolNameOrAddress:'旧学校具体地址',actorId:'旧身份'};let out=detectFocusedIntent('帮我找包头餐馆',{previousRequirements:previous});assert.equal(out.conditions.city,'包头');assert.equal(out.conditions.groupSize,undefined);assert.equal(out.conditions.dietaryNeeds,undefined);
 out=detectFocusedIntent('想组织研学，要住酒店',{previousRequirements:previous,allowPrevious:true});assert.equal(out.intent,'trip_planning');assert.deepEqual(out.conditions,{});assert.ok(!JSON.stringify(out).includes('旧测试城市'));assert.ok(!JSON.stringify(out).includes('旧身份'));
});
test('core允许当前行程继承时标明来源，仅白名单且用户新值优先，不修改previous',()=>{
 const previous={destination:'包头',groupSize:20,dietaryNeeds:['清真餐'],travelDateExact:'2026-11-20',tripDays:2,schoolNameOrAddress:'学校精确地址',cardNumber:'不得带出',phone:'不得带出'};const snapshot=JSON.stringify(previous);const out=detectFocusedIntent('帮我找酒店，10间双床房，住2晚',{previousRequirements:previous,allowPrevious:true});assert.equal(out.conditions.city,'包头');assert.equal(out.conditions.groupSize,20);assert.equal(out.conditions.roomCount,10);assert.equal(out.conditions.nightCount,2);assert.equal(out.conditions.roomType,'双床房');assert.equal(out.sources.city.kind,'previous_confirmed');assert.deepEqual(out.sources.city.previousFields,['destination']);assert.equal(out.conditions.checkInDate,undefined);assert.ok(!JSON.stringify(out).includes('精确地址'));assert.ok(!JSON.stringify(out).includes('不得带出'));assert.equal(JSON.stringify(previous),snapshot);
 const changed=detectFocusedIntent('帮我找成都能接待18名师生的餐馆',{previousRequirements:previous,allowPrevious:true});assert.equal(changed.conditions.city,'成都');assert.equal(changed.conditions.groupSize,18);assert.equal(changed.sources.groupSize.kind,'user_text');
});
test('用户明确不沿用时即使core允许也不继承；只取消单项保留同次其他筛选',()=>{
 const previous={destination:'包头',groupSize:20,dietaryNeeds:['清真餐','过敏食材：牛奶']};let out=detectFocusedIntent('不沿用旧条件，找成都餐馆',{previousRequirements:previous,allowPrevious:true});assert.equal(out.conditions.city,'成都');assert.equal(out.conditions.groupSize,undefined);assert.equal(out.conditions.dietaryNeeds,undefined);
 out=detectFocusedIntent('找包头餐馆，不需要清真餐',{previousRequirements:previous,allowPrevious:true});assert.deepEqual(out.conditions.dietaryNeeds,['过敏食材：牛奶']);assert.equal(out.sources.dietaryNeeds.kind,'mixed');assert.equal(previous.dietaryNeeds.length,2);
});
test('餐馆附近酒店和酒店附近餐馆按真正查询目标分，不静默选错资源类型',()=>{
 assert.equal(detectFocusedIntent('找包头酒店附近能接待20人的餐馆').intent,'dining_search');assert.equal(detectFocusedIntent('找包头餐馆附近的酒店').intent,'lodging_search');assert.equal(detectFocusedIntent('推荐包头有餐厅的酒店').intent,'lodging_search');assert.equal(detectFocusedIntent('帮我比较包头的酒店和餐馆').intent,'dining_and_lodging_search');
});
test('多个城市和人数范围保留比较范围，不取其中一座或上限充当确认',()=>{
 const out=detectFocusedIntent('比较包头和呼和浩特的酒店，20到30人');assert.equal(out.intent,'lodging_search');assert.deepEqual(out.conditions.cities,['包头','呼和浩特']);assert.equal(out.conditions.city,undefined);assert.equal(out.conditions.groupSizeRange,'20到30人');assert.equal(out.conditions.groupSize,undefined);
});
test('识别手填县级城市与目的地，不把出发城市或泛化形容词当住宿城市',()=>{
 assert.equal(detectFocusedIntent('帮我找霍林郭勒能接待20人的餐馆').conditions.city,'霍林郭勒');assert.equal(detectFocusedIntent('在伊金霍洛旗找酒店').conditions.city,'伊金霍洛旗');assert.equal(detectFocusedIntent('从呼和浩特去包头，帮我找酒店').conditions.city,'包头');assert.equal(detectFocusedIntent('帮我找符合条件的餐馆').conditions.city,undefined);
});
test('原文中的身份卡号和联系人不成为筛选字段，不回传完整消息',()=>{
 const out=detectFocusedIntent('帮我找包头酒店，联系人张三，手机号13800138000，身份证110101200001011234，银行卡6222021234567890123');assert.equal(out.intent,'lodging_search');assert.equal(out.conditions.city,'包头');for(const secret of ['张三','13800138000','110101200001011234','6222021234567890123'])assert.ok(!JSON.stringify(out).includes(secret));assert.equal(out.conditions.groupSize,undefined);
});
test('泛化条件不是查看行程，人物推荐不是城市，局部餐费修改仍不查餐馆',()=>{
 assert.equal(detectFocusedIntent('看看符合条件的包头酒店').intent,'lodging_search');assert.equal(detectFocusedIntent('查看当前条件').intent,'trip_view');assert.equal(detectFocusedIntent('帮我找张三推荐的酒店').conditions.city,undefined);assert.equal(detectFocusedIntent('餐费改为50元/人').intent,'trip_update');
});
test('金额条件不吞入后面的联系人信息，非任务闲聊不采集人群资料',()=>{
 const out=detectFocusedIntent('行程餐费改为50元/人付给张三13800138000');assert.equal(out.conditions.mealCostConstraint,'餐费改为50元/人');assert.ok(!JSON.stringify(out).includes('张三'));assert.ok(!JSON.stringify(out).includes('13800138000'));
 assert.deepEqual(detectFocusedIntent('你好，我是高中生，联系人张三'),{intent:'other',conditions:{},sources:{}});
});
test('无人数标签的明确改人数与半天时长修改优先主行程，不能只查餐馆酒店',()=>{
 for(const message of ['这次改成21人，顺便找包头餐馆','增加到21人，帮我找包头餐馆','改为十八名师生，找包头酒店','把研学改成半天，顺便找包头酒店','这次改成半天，找包头酒店'])assert.equal(detectFocusedIntent(message).intent,'trip_update',message);
});
test('纯查询人数、房型与酒店入住时长不是修改主行程',()=>{
 for(const message of ['找能接待21人的包头餐馆','帮我找21名师生适用的包头酒店','找包头酒店，房型改成三人间','找包头酒店，入住改成半天'])assert.ok(['dining_search','lodging_search'].includes(detectFocusedIntent(message).intent),message);
});
