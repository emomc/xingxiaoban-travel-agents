'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {normalizeCandidates}=require('./venue-sources.cjs');
const markdown='推荐这两处作研学候选：**合成博物馆**与**合成科技馆**。\n\n[**合成博物馆**](https://example.invalid/museum) 全天09:00-17:00；免费景点。\n**详细地址**：合成市甲路25号。\n**开放时间**：周二至周日09:00-17:00，周一闭馆。\n**预约政策**：供应方页面显示个人免预约。\n\n[**合成科技馆**](https://example.invalid/science) 门票20元起。\n**详细地址**：合成市乙路88号。\n**开放时间**：周三至周日10:00-16:00。\n**预约政策**：需预约，团体名额另查。';
const receipt={receiptId:'synthetic-receipt-only',payload:{ok:true,markdown,summary:'合成博物馆与合成科技馆的资料，仅测试解析。',links:['https://example.invalid/museum','https://example.invalid/science']}};
const row=(name,extra={})=>({name,location:'合成市甲路25号',studyActivity:'观察展品并制作记录卡',suggestedMinutes:90,verification:'已核实免费且无需团体预约',...extra});
test('dpurl或其他链接不能证明虚构名称和其开放政策，纯模型候选保留为建议',()=>{
 const [out]=normalizeCandidates([row('不存在合成基地')],[receipt]);assert.equal(out.source,'unverified_candidate');assert.equal(out.location,'位置待核实');assert.match(out.verification,/存在性.*待核实/);assert.doesNotMatch(out.verification,/已核实免费|无需团体预约/);assert.equal(out.studyActivity,'建议开展：观察展品并制作记录卡');assert.equal(out.suggestedMinutes,90);assert.equal(out.sourceReceiptId,null);assert.deepEqual(out.sourceLinks,[]);
});
test('名称、地址、政策都对应同条目；短摘录逐字来自成功回执，团体状态仍未知',()=>{
 const [out]=normalizeCandidates([row('合成博物馆')],[receipt]);assert.equal(out.source,'provider_response');assert.equal(out.verificationLevel,'provider_entry_reference');assert.equal(out.location,'合成市甲路25号');assert.equal(out.sourceReceiptId,receipt.receiptId);assert.ok(markdown.includes(out.sourceExcerpt));assert.ok(out.sourceExcerpt.length<=100);assert.match(out.verification,/供应方参考原文/);assert.match(out.verification,/团体预约.*待核实/);assert.deepEqual(out.sourceLinks,['https://example.invalid/museum']);assert.doesNotMatch(out.verification,/已核实|无需团体预约/);
});
test('界面政策文本移除Markdown链接和星号，原始证据摘录及独立链接仍保留',()=>{
 const [out]=normalizeCandidates([row('合成博物馆')],[receipt]);assert.ok(markdown.includes(out.sourceExcerpt));assert.match(out.verification,/合成博物馆.*09:00-17:00/);assert.doesNotMatch(out.verification,/https?:|\*\*|\]\(/);assert.deepEqual(out.sourceLinks,['https://example.invalid/museum']);
});
test('地址和免费政策在另一场馆条目内，不得拼给当前场馆',()=>{
 const [out]=normalizeCandidates([row('合成科技馆',{location:'合成市甲路25号'})],[receipt]);assert.equal(out.location,'位置待核实');assert.doesNotMatch(out.verification,/免费/);assert.match(out.verification,/20元/);assert.deepEqual(out.sourceLinks,['https://example.invalid/science']);
});
test('未列入模型候选的另一个粗体场馆也会终止原条目，不能捐赠地址',()=>{
 const raw='**合成博物馆**\n**开放时间**：09:00-17:00。\n\n**其他未知馆**：\n**详细地址**：合成市错误路99号。\n**预约政策**：免费免预约。';
 const [out]=normalizeCandidates([row('合成博物馆',{location:'合成市错误路99号'})],[{receiptId:'other-entry',ok:true,markdown:raw,links:['https://example.invalid/any']}]);assert.equal(out.location,'位置待核实');assert.doesNotMatch(out.verification,/免费免预约/);assert.match(out.verification,/09:00-17:00/);
});
test('仅在总述中出现名称不表示其开放资料已对齐，失败回包不能作为成功来源',()=>{
 const name='合成博物馆';let [out]=normalizeCandidates([row(name)],[{receiptId:'mention-only',ok:true,summary:'推荐合成博物馆与另一座馆。另一座馆位于合成市甲路25号，全天免费。',links:['https://example.invalid/any']}]);assert.equal(out.verificationLevel,'name_mention_only');assert.equal(out.location,'位置待核实');assert.equal(out.sourceExcerpt,null);assert.doesNotMatch(out.verification,/全天免费/);
 [out]=normalizeCandidates([row(name)],[{...receipt,payload:{...receipt.payload,ok:false}}]);assert.equal(out.source,'unverified_candidate');assert.equal(out.sourceReceiptId,null);
});
test('用户手填名单保留输入来源，既不冒充供应方已核实，也不被候选替换',()=>{
 const out=normalizeCandidates([row('合成博物馆')],[receipt],{userSelected:['合成博物馆','用户自填实践中心']});assert.equal(out.length,2);for(const item of out){assert.equal(item.source,'user_input');assert.equal(item.location,'位置待核实');assert.equal(item.sourceReceiptId,null);assert.match(item.verification,/用户填写.*待核实/);}
 assert.equal(out[1].name,'用户自填实践中心');
});
test('Markdown表格逐行对齐地址，不使用其他行或错误列补地址',()=>{
 const raw='| 名称 | 地址 | 开放 |\n| --- | --- | --- |\n| 合成博物馆 | 合成市甲路25号 | 09:00-17:00开放 |\n| 合成科技馆 | 合成市乙路88号 | 需预约 |';
 const receipt={receiptId:'table-only',ok:true,markdown:raw};let [out]=normalizeCandidates([row('合成博物馆')],[receipt]);assert.equal(out.location,'合成市甲路25号');assert.ok(raw.includes(out.sourceExcerpt));
 [out]=normalizeCandidates([row('合成博物馆',{location:'合成市乙路88号'})],[receipt]);assert.equal(out.location,'位置待核实');
});
test('不同回执的事实分别保留对应来源，失败或缺回执编号的资料不填事实',()=>{
 const out=normalizeCandidates([row('合成博物馆')],[{receiptId:'failed',ok:false,markdown:'合成博物馆\n地址：合成市甲路25号\n免费免预约'}, {ok:true,markdown:'合成博物馆\n地址：合成市甲路25号\n免费免预约'}]);assert.equal(out[0].source,'unverified_candidate');assert.equal(out[0].location,'位置待核实');
});
test('同条目末尾泛化小贴士或别馆政策不能变成当前场馆的免费开放证据',()=>{
 const raw='**合成博物馆**\n师生可以观察展品。\n合成科技馆免费免预约。\n周边餐馆地址：合成市甲路25号。';
 const out=normalizeCandidates([row('合成博物馆'),row('合成科技馆')],[{receiptId:'footnote-only',ok:true,markdown:raw}]);assert.equal(out[0].location,'位置待核实');assert.equal(out[0].sourceExcerpt,null);assert.doesNotMatch(out[0].verification,/免费免预约/);
});
