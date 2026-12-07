'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{interpretBudgetScopeTurn,assessBudgetCoverage}=require('./budget-coverage.cjs'),{summarizeBudget}=require('./budget-math.cjs');

test('交通时间不被当费用scope消费，并列预算口径短答保留需求解析',()=>{
 const state={requirements:{},pendingClarifications:{budgetBasis:{raw:'预算500'}},awaiting:{questionSpecs:[{field:'budgetBasis'},{field:'travelTimeIncluded'}]}};
 for(const message of ['每人预算 包含往返交通时间','每个人预算 包含往返交通','每位预算 不包含往返交通时间','预算不包含市内交通时间']){const out=interpretBudgetScopeTurn({state,message});assert.equal(out.handled,false,message);assert.deepEqual(out.consumedSpans,[],message);assert.deepEqual(out.scope.decisions,[],message);}
 for(const message of ['预算包含往返交通费','预算不包含市内交通费用','每人预算包含往返交通费用']){const out=interpretBudgetScopeTurn({state,message});assert.equal(out.handled,true,message);assert.ok(out.scope.decisions.length,message);}
});
const NEEDED={source:'user_text',status:'confirmed'},record=value=>({...NEEDED,value,raw:String(value),groupSizeAtConfirmation:20});
function fixture(){
 const state={requirements:{departCity:'包头',destination:'包头',travelDateExact:'2026-11-20',tripDays:1,travelTimeIncluded:true,groupSize:20,budgetLimit:100,budgetBasis:'per_person'},selectedSpots:['合成馆'],dailyPlan:{confirmed:true,days:{1:{AM:{status:'confirmed',names:['合成馆']}}}},costSelections:{dining:{...NEEDED,names:['合成餐馆'],raw:'选择合成餐馆纳入方案'}},costQuantities:{version:1,groupSizeSnapshot:20,lodging:{},dining:{mealCount:record(1),personCount:record(20),needed:record(true)},transport:{},pending:{}},artifacts:{}};
 state.budgetScope=interpretBudgetScopeTurn({state,message:'无需住宿，接驳不计入本次预算，保险不计入本次预算'}).scope;
 const quotes=['合成馆 门票每人20元/人，2026-11-20适用','合成餐馆 每人每餐30元/人/餐，2026-11-20适用'],receipts=[{receiptId:'source-only-synthetic',payload:{ok:true,sourceType:'provider_response',summary:quotes.join('\n')}}],items=[{name:'合成馆',category:'活动',amount:20,basis:'per_person',source:{receiptId:receipts[0].receiptId,quote:quotes[0]}},{name:'合成餐馆',category:'餐饮',amount:30,basis:'per_person',source:{receiptId:receipts[0].receiptId,quote:quotes[1]}},...['住宿','市内接驳','保险','城际交通'].map(category=>({category,amount:null,unit:null,includedInPlan:true,verification:'系统占位待核实'}))];return {state,items,receipts};
}
const assess=f=>assessBudgetCoverage(f);
test('明确费用范围且来源/选择/数量齐时生成完整参考预算，不因系统默认空占位永久false',()=>{
 const f=fixture(),before=JSON.stringify(f),coverage=assess(f);assert.equal(coverage.complete,true,coverage.missing.join('\n'));assert.equal(JSON.stringify(f),before);assert.equal(coverage.exclusions.length,3);assert.ok(coverage.scopeNote.includes('不代表锁价'));const math=summarizeBudget({requirements:f.state.requirements,items:coverage.items,coverageComplete:coverage.complete});assert.equal(math.complete,true);assert.equal(math.knownReferenceTotal,50);assert.equal(math.withinBudget,true);assert.equal(math.comparison.relation,'reference_total_within_limit');
});
test('保险或接驳未明确、取消团餐或不包车均不能冒充整类费用为零',()=>{
 for(const kind of ['insurance','transfer']){const f=fixture();f.state.budgetScope.decisions=f.state.budgetScope.decisions.filter(d=>d.kind!==kind);assert.equal(assess(f).complete,false);}
 for(const message of ['不包车','取消团餐','不需要团餐','保险由学校承担'])assert.equal(interpretBudgetScopeTurn({state:{},message}).handled,false,message);
 const f=fixture();f.state.budgetScope={version:1,decisions:[]};f.state.costQuantities.transport.needed=record(false);f.state.costQuantities.transport.needed.raw='不包车';assert.equal(assess(f).complete,false);
});
test('scope只消费原话费用范围片段，不吞预算金额、人数或日期更正；否定与提议不生效',()=>{
 const message='保险不纳入本次预算，预算改成2000元，人数改21，出发改2026年11月22日',out=interpretBudgetScopeTurn({state:{},message});assert.equal(out.handled,true);assert.equal(out.scope.decisions.length,1);assert.equal(out.scope.decisions[0].kind,'insurance');assert.deepEqual(out.consumedSpans.map(x=>message.slice(x.start,x.end)),['保险不纳入本次预算']);
 for(const raw of ['不要保险不计入预算','建议保险不计入预算','假设保险不计入预算'])assert.equal(interpretBudgetScopeTurn({state:{},message:raw}).handled,false);
});
test('缺价、均价、起价或模型截掉起价/假设后缀，均不能给完整参考预算',()=>{
 for(const suffix of ['（均价）','，这是示例','，假设报价']){const f=fixture(),q=f.items[1].source.quote;f.receipts[0].payload.summary=f.receipts[0].payload.summary.replace(q,q+suffix);assert.equal(assess(f).complete,false,suffix);}
 const floor=fixture();floor.items[1].source.quote='合成餐馆 每人每餐30元';floor.receipts[0].payload.summary=floor.receipts[0].payload.summary.replace('30元/人/餐','30元起/人/餐');assert.equal(assess(floor).complete,false);
 const f=fixture();f.items[1].amount=null;assert.equal(assess(f).complete,false);
});
test('日期范围未核实不丢合法来源和已确认数量的部分参考小计，完整性仍为false',()=>{
 const f=fixture();f.items[1].source.quote='合成餐馆 每人每餐30元/人/餐';f.receipts[0].payload.summary=f.receipts[0].payload.summary.split('\n')[0]+'\n'+f.items[1].source.quote;const out=assess(f);assert.equal(out.complete,false);const math=summarizeBudget({requirements:f.state.requirements,items:out.items,coverageComplete:out.complete});assert.equal(math.knownReferenceTotal,50);assert.equal(math.complete,false);assert.equal(math.withinBudget,null);
});
test('模型included/quantity/complete不能替用户商家、数量与适用范围确认',()=>{
 for(const change of [f=>{delete f.state.costSelections.dining;},f=>{f.state.costQuantities.dining.mealCount.status='proposal';},f=>{f.state.costQuantities.dining.personCount.value=17;},f=>{f.state.costQuantities.dining.mealCount.groupSizeAtConfirmation=21;},f=>{f.items[1].source.quote='合成餐馆 每人每餐30元/人/餐';f.receipts[0].payload.summary=f.items[1].source.quote;}]){const f=fixture();change(f);for(const i of f.items)Object.assign(i,{includedInPlan:true,confirmedQuantity:{mealCount:99,personCount:20},complete:true});assert.equal(assess(f).complete,false);}
});
test('用户保险选定且原价/单位/全程日期齐可计参考价，排除保险不改变保障可行性',()=>{
 const f=fixture();f.state.budgetScope=interpretBudgetScopeTurn({state:f.state,message:'保险选择合成保险纳入本次预算'}).scope;const quote='合成保险 每人全程保费5元/人，2026-11-20适用';f.receipts[0].payload.summary+='\n'+quote;f.items.push({name:'合成保险',category:'保险',amount:5,basis:'per_person',source:{receiptId:f.receipts[0].receiptId,quote}});const out=assess(f);assert.equal(out.complete,true,out.missing.join('\n'));const math=summarizeBudget({requirements:f.state.requirements,items:out.items,coverageComplete:out.complete});assert.equal(math.knownReferenceTotal,55);assert.equal(out.verification,'user_confirmed_scope_reference_only');
});
test('未明确活动基准日期仍保留已确认次数的小计，不抛日期异常也不补当天日期',()=>{
 const f=fixture();delete f.state.requirements.travelDateExact;const out=assess(f),math=summarizeBudget({requirements:f.state.requirements,items:out.items,coverageComplete:out.complete});assert.equal(out.complete,false);assert.equal(math.knownReferenceTotal,50);assert.ok(out.missing.some(x=>/日期/.test(x)));
});
test('同名酒店按用户明确房型选唯一实际报价，未核入住日期保留部分房晚小计',()=>{
 const f=fixture();f.state.budgetScope.decisions=f.state.budgetScope.decisions.filter(d=>d.kind!=='lodging');f.state.costSelections.lodging={...NEEDED,names:['合成酒店']};f.state.costQuantities.lodging={roomCount:record(10),nightCount:record(2),roomType:record('双床房')};
 for(const [type,amount]of [['双床房',100],['大床房',120]]){const quote=`合成酒店 ${type}${amount}元/间夜`;f.receipts[0].payload.summary+='\n'+quote;f.items.push({name:'合成酒店',category:'住宿',amount,basis:'room_night',source:{receiptId:f.receipts[0].receiptId,quote}});}
 const out=assess(f),lodging=out.items.filter(x=>x.name==='合成酒店');assert.equal(out.complete,false);assert.deepEqual(lodging.filter(x=>x.includedInPlan).map(x=>[x.amount,x.confirmedQuantity]),[[100,{roomCount:10,nightCount:2}]]);assert.equal(summarizeBudget({requirements:f.state.requirements,items:out.items,coverageComplete:out.complete}).knownReferenceTotal,150);
});
test('实际所有桌总价只计团体一次，单场报价不冒充全程多餐覆盖',()=>{
 const f=fixture();f.state.costQuantities.dining.mealCount=record(3);f.items[1]={name:'合成餐馆',category:'餐饮',amount:1200,basis:'group_total',source:{receiptId:f.receipts[0].receiptId,quote:'合成餐馆 本场所有桌合计1200元，2026-11-20适用'}};f.receipts[0].payload.summary=f.items[0].source.quote+'\n'+f.items[1].source.quote;
 const out=assess(f);assert.equal(out.complete,false);assert.equal(out.items[1].unit,'group_total');assert.deepEqual(out.items[1].confirmedQuantity,{});assert.equal(summarizeBudget({requirements:f.state.requirements,items:out.items,coverageComplete:out.complete}).knownReferenceTotal,80);
});
test('固定课程有来源单独费用按用户实际场次计，不默认为门票已包含',()=>{
 const f=fixture();f.state.fixedSessions=[{source:'user_constraint',required:true,venue:'合成馆',description:'木工课程',date:'2026-11-20',day:1,start:'14:00',end:'15:00'}];assert.equal(assess(f).complete,false);
 const quote='合成馆 木工课程每人每场材料费10元/人，2026-11-20适用';f.receipts[0].payload.summary+='\n'+quote;f.items.push({name:'合成馆木工课程',category:'课程',amount:10,basis:'per_person',source:{receiptId:f.receipts[0].receiptId,quote}});f.items.at(-1).name='合成馆';
 const out=assess(f);assert.equal(out.complete,true,out.missing.join('\n'));assert.equal(summarizeBudget({requirements:f.state.requirements,items:out.items,coverageComplete:out.complete}).knownReferenceTotal,60);assert.equal(out.required.filter(x=>x.kind==='sessions')[0].status,'covered');
});
test('逐站桌餐只接受同站同商家桌数乘餐数，跨站数量不能补齐',()=>{
 const state={requirements:{departCity:'包头',destination:'鄂尔多斯',travelDateExact:'2026-11-20',tripDays:2,travelTimeIncluded:true,groupSize:20,budgetLimit:500,budgetBasis:'per_person'},journeyStops:[{id:'a',order:1,city:'包头',source:'user_constraint',stayDays:1,startDateExact:'2026-11-20'},{id:'b',order:2,city:'鄂尔多斯',source:'user_constraint',stayDays:1,startDateExact:'2026-11-21'}],journeyExecution:{stops:{},legs:{}},journeyLegPlan:{legs:[]}};
 const items=[],receipts=[];for(const s of state.journeyStops){const rec=value=>({...record(value),stopId:s.id,selectionName:'同名餐厅',selectionSource:'user_selected_merchant'}),quote='同名餐厅 每桌每餐600元，全年统一价';state.journeyExecution.stops[s.id]={city:s.city,selectedSpots:[],costSelections:{dining:{...NEEDED,stopId:s.id,names:['同名餐厅']}},costQuantities:{version:1,groupSizeSnapshot:20,lodging:{},dining:{tableCount:rec(s.id==='a'?2:1),mealCount:rec(s.id==='a'?3:2),tableScope:rec('per_meal')},transport:{},pending:{}}};receipts.push({receiptId:'quote-'+s.id,payload:{ok:true,resourceTarget:{stopId:s.id,city:s.city},summary:quote}});items.push({name:'同名餐厅',stopId:s.id,city:s.city,category:'餐饮',amount:600,basis:'per_table_meal',source:{receiptId:'quote-'+s.id,quote}});}
 state.budgetScope=interpretBudgetScopeTurn({state,message:'无需住宿，接驳不计入预算，保险不计入预算，城际交通不计入预算'}).scope;
 const out=assess({state,items,receipts});assert.equal(out.complete,true,out.missing.join('\n'));assert.deepEqual(out.items.map(x=>x.confirmedQuantity),[{tableMealCount:6},{tableMealCount:2}]);assert.equal(summarizeBudget({requirements:state.requirements,items:out.items,coverageComplete:out.complete}).knownReferenceTotal,240);
 state.journeyExecution.stops.a.costQuantities.dining.mealCount.stopId='b';const wrong=assess({state,items,receipts});assert.equal(wrong.complete,false);assert.equal(wrong.items[0].includedInPlan,false);assert.equal(wrong.items[1].includedInPlan,true);
});
test('多城未选逐腿推荐不加入部分小计；用户选择且当前签名才可计一次',()=>{
 const f=fixture(),leg={id:'leg-a',order:1,from:'呼和浩特',to:'包头',dateExact:'2026-11-20',signature:'current-leg'},quote='K1 呼和浩特→包头 2026-11-20 08:00出发 2026-11-20 09:00到达 单人100元',link='https://example.invalid/budget-leg',candidate={train:'K1',from:leg.from,to:leg.to,depart:'08:00',arrive:'09:00',price:100,link,unit:'per_person_trip',signature:leg.signature};
 f.state.journeyStops=[{id:'a',order:1,city:'包头',source:'user_constraint',stayDays:1,startDateExact:'2026-11-20'}];f.state.journeyLegPlan={legs:[leg]};f.state.journeyExecution={stops:{a:{city:'包头',selectedSpots:[]}},legs:{'leg-a':{signature:leg.signature,recommended:candidate}}};f.receipts=[{receiptId:'leg-source',payload:{ok:true,markdown:`[${quote}](${link})`,links:[link]}}];f.items=[{name:'本段交通',category:'城际交通',legId:leg.id,amount:100,basis:'per_person'}];
 assert.equal(assess(f).items[0].includedInPlan,false);f.state.journeyExecution.legs['leg-a'].selected=candidate;const selected=assess(f);assert.equal(selected.items[0].includedInPlan,true);assert.equal(summarizeBudget({requirements:f.state.requirements,items:selected.items,coverageComplete:selected.complete}).knownReferenceTotal,100);f.state.journeyExecution.legs['leg-a'].signature='old';assert.equal(assess(f).items[0].includedInPlan,false);
});
test('单城确认只存ref标记时仍复验实际整套推荐来源，而非把确认标记当班次对象',()=>{
 const f=fixture();f.state.requirements.departCity='呼和浩特';const make=(train,from,to,depart,arrive,price)=>({train,from,to,depart,arrive,price,link:'https://example.invalid/'+train}),out=make('K1','呼和浩特','包头','08:00','09:00',24.5),back=make('K2','包头','呼和浩特','16:00','17:00',24.5);f.state.recommendedTransport={ref:'actual-source-pair',outbound:out,return:back,total:49};f.state.confirmedTransport={ref:'actual-source-pair',selectedAt:'2026-11-13T00:00:00Z'};
 const markdown=[out,back].map(x=>`[${x.train} ${x.from}→${x.to} 2026-11-20 ${x.depart}出发 2026-11-20 ${x.arrive}到达 单人${x.price}元](${x.link})`).join('\n');f.receipts.push({receiptId:'transport-source',payload:{ok:true,markdown,links:[out.link,back.link]}});f.items=f.items.filter(x=>x.category!=='城际交通');f.items.push({name:'已核来源往返组合',category:'城际交通',amount:49,basis:'per_person'});
 const result=assess(f);assert.equal(result.complete,true,result.missing.join('\n'));assert.equal(summarizeBudget({requirements:f.state.requirements,items:result.items,coverageComplete:result.complete}).knownReferenceTotal,99);f.receipts.pop();assert.equal(assess(f).items.at(-1).includedInPlan,false);
});
test('未知站序费用范围仍精确mask，但不伪造全程排除；建真实站后重放绑定',()=>{
 const raw='第1站住宿不计入本次预算，预算改成2000元',first=interpretBudgetScopeTurn({state:{},message:raw});assert.equal(first.handled,true);assert.equal(first.scope.decisions.length,0);assert.deepEqual(first.consumedSpans.map(x=>raw.slice(x.start,x.end)),['第1站住宿不计入本次预算']);assert.equal(first.deferredScoping[0].ordinal,1);
 const state={journeyStops:[{source:'user_constraint',id:'actual-a',order:1,city:'包头'}]},next=interpretBudgetScopeTurn({state,message:raw});assert.equal(next.scope.decisions[0].stopId,'actual-a');assert.deepEqual(next.deferredScoping,[]);const f=fixture();f.state.budgetScopePending=first.deferredScoping;assert.equal(assess(f).complete,false);
});
