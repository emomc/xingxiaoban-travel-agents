'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {prepareNativeExport}=require('./native-export.cjs');
const {renderItineraryCsv}=require('./itinerary-display.cjs');

// All itinerary values are synthetic. No test calls a plugin or creates a file.
function fixture(count=2){
  return {requirements:{departCity:'呼和浩特',destination:'包头',travelDate:'2026年11月20日',tripDays:count,travelTimeIncluded:true,groupSize:20,budget:'人均不超过500元',budgetBasis:'per_person',studyDirection:'实践研学'},
    selectedSpots:['合成实践馆'],artifacts:{
      '05':{result:{data:{days:Array.from({length:count},(_,index)=>({day:index+1,date:new Date(Date.UTC(2026,10,20+index)).toISOString().slice(0,10),note:'合成日期活动资料待核实',events:[{name:'合成第'+(index+1)+'日观察',start:'09:00',end:'10:00',kind:'activity',verification:'接待条件待核实'}]}))}}},
      '06':{result:{data:{items:[{name:'合成往返票价',category:'交通',amount:49,unit:'per_person_trip',includedInPlan:true},{name:'住宿',category:'住宿',amount:null,unit:'per_person_night'}],summary:{knownReferenceTotal:49},missing:['住宿报价待核实']}}},
      '07':{result:{data:{pendingChecks:['团体接待名额待核实']}}}
    }};
}
function freeze(value){if(value&&typeof value==='object'&&!Object.isFrozen(value)){Object.freeze(value);for(const child of Object.values(value))freeze(child);}return value;}

test('默认Word仅准备精确插件入参，不伪造附件或调用状态',()=>{
  const state=fixture(),out=prepareNativeExport(state);
  assert.equal(out.status,'prepared_only');assert.equal(out.pluginName,'Word导出（新版）');assert.equal(out.expectedFileType,'File<Doc>');
  assert.deepEqual(Object.keys(out.inputs).sort(),['content','richContent']);assert.equal(out.inputs.richContent,'');
  assert.match(out.inputs.content,/行小伴研学行程单/);assert.match(out.inputs.content,/出发城市：呼和浩特/);assert.match(out.inputs.content,/目的地：包头/);
  assert.match(out.inputs.content,/待报价/);assert.match(out.inputs.content,/尚非全程总价/);assert.match(out.inputs.content,/不代表已预约或出票/);
  assert.equal(out.fileGenerated,false);assert.equal(out.publicSharing,false);
  for(const key of ['data','file','filename','fileUrl','downloadUrl','url','statusCode'])assert.equal(out[key],undefined,key);
});

for(const format of ['xlsx','csv'])test('Excel '+format+'精确传csvContent/title/toFormat，沿用安全CSV投影',()=>{
  const state=fixture(),out=prepareNativeExport(state,format);
  assert.equal(out.status,'prepared_only');assert.equal(out.pluginName,'Excel导出');assert.equal(out.expectedFileType,'File<Excel>');
  assert.deepEqual(Object.keys(out.inputs).sort(),['csvContent','title','toFormat']);assert.equal(out.inputs.toFormat,format);
  assert.equal(out.inputs.title,'行小伴研学行程单');assert.doesNotMatch(out.inputs.title,/[\\/\u0000-\u001f]/);
  assert.equal(out.inputs.csvContent,renderItineraryCsv(state,{title:'行小伴研学行程单'}).replace(/^\uFEFF/,''));assert.notEqual(out.inputs.csvContent.charCodeAt(0),0xfeff);
  assert.equal(out.fileGenerated,false);assert.equal(out.data,undefined);assert.equal(out.downloadUrl,undefined);
});

test('Excel插件文本入口的首格解析为记录类型，移除文件BOM但不改CSV文件本体或其余字符',()=>{
  const state=fixture(),downloadCsv=renderItineraryCsv(state,{title:'行小伴研学行程单'});
  // A text consumer recognizes a quoted field only when its first character
  // is the quote. Unlike a UTF-8 file reader, it does not consume a BOM.
  const firstCell=text=>text[0]==='"'?/^"((?:""|[^"])*)"(?:,|\r?\n|$)/.exec(text)?.[1].replace(/""/g,'"'):text.split(',')[0];
  assert.equal(downloadCsv.charCodeAt(0),0xfeff);assert.equal(firstCell(downloadCsv),'\uFEFF"记录类型"');
  for(const format of ['xlsx','csv']){const content=prepareNativeExport(state,format).inputs.csvContent;assert.equal(firstCell(content),'记录类型');assert.equal(content[0],'"');assert.equal('\uFEFF'+content,downloadCsv);}
  assert.equal(renderItineraryCsv(state,{title:'行小伴研学行程单'}),downloadCsv);assert.match(prepareNativeExport(state,'word').inputs.content,/出发城市：呼和浩特/);
});

test('快照revision可传回主控但完整state、凭据、内部消息和原始场次历史不会成为插件入参',()=>{
  const state=fixture();state.fixedSessions=[{venue:'合成实践馆',day:2,start:'14:00',end:'15:30',description:'木工课程',source:'user_constraint',raw:'固定场次原文不应导出',rawHistory:['原始用户消息不应导出'],bookingClaim:'用户说已预约，未核实'}];
  state.run={message:'INTERNAL-RAW-RUN-MESSAGE',id:'INTERNAL-RUN-ID'};state.messages=['INTERNAL-HISTORY-TEXT'];
  state.artifacts['08']={result:{reply:'INTERNAL-MODEL-REPLY',data:{summary:'INTERNAL-SUMMARY'}}};
  const wrapped={revision:17,tripId:'INTERNAL-TRIP-ID',scopeToken:'SYNTHETIC_SCOPE_ONLY',taskContext:'SYNTHETIC_TASK_ONLY',identity:{tenantId:'SYNTHETIC_TENANT',actorId:'SYNTHETIC_ACTOR',conversationId:'SYNTHETIC_CONVERSATION'},configuration:{apiKey:'SYNTHETIC_SERVICE_KEY'},state};
  state.artifacts['05'].result.data.days[0].note='请核对 scopeToken='+wrapped.scopeToken+'；'+wrapped.configuration.apiKey;
  const before=JSON.stringify(wrapped);freeze(wrapped);
  for(const format of ['word','xlsx','csv']){
    const out=prepareNativeExport(wrapped,format),shown=JSON.stringify(out);
    assert.equal(out.revision,17);for(const secret of ['SYNTHETIC_SCOPE_ONLY','SYNTHETIC_TASK_ONLY','SYNTHETIC_TENANT','SYNTHETIC_ACTOR','SYNTHETIC_CONVERSATION','SYNTHETIC_SERVICE_KEY','INTERNAL-TRIP-ID','INTERNAL-RAW-RUN-MESSAGE','INTERNAL-RUN-ID','INTERNAL-HISTORY-TEXT','INTERNAL-MODEL-REPLY','INTERNAL-SUMMARY','固定场次原文不应导出','原始用户消息不应导出'])assert.ok(!shown.includes(secret),format+': '+secret);
    assert.equal(out.state,undefined);assert.equal(out.inputs.state,undefined);assert.match(shown,/木工课程/);
  }
  assert.equal(JSON.stringify(wrapped),before);
});

test('Word正确解码CSV引号、逗号和单元格换行，公式仍是中和后的字面文本',()=>{
  const state=fixture(),name='=HYPERLINK("https://example.invalid/reference","合成，观察")\n第二行含"引号"';
  state.artifacts['05'].result.data.days[0].events[0].name=name;
  state.artifacts['05'].result.data.days[0].note='观察记录，保留双引号"甲"\n第二段';
  const word=prepareNativeExport(state,'word').inputs.content,csv=prepareNativeExport(state,'csv').inputs.csvContent;
  assert.ok(word.includes("'"+name));assert.ok(word.includes('观察记录，保留双引号"甲"\n第二段'));
  assert.ok(csv.includes("\"'=HYPERLINK(\"\"https://example.invalid/reference\"\""));
  assert.doesNotMatch(word,/""https:\/\/example/);
});

test('Word不启用富文本，恶意标签保持可见文字且不能成为HTML，未知状态不编内容',()=>{
  const state=fixture();state.artifacts['05'].result.data.days[0].events[0].name='<img src=x onerror="bad()"><script>synthetic()</script>';
  const out=prepareNativeExport(state,'word');assert.equal(out.inputs.richContent,'');assert.doesNotMatch(out.inputs.content,/<[a-z!/]/i);assert.match(out.inputs.content,/＜img/);
  const empty=prepareNativeExport({},'word');assert.match(empty.inputs.content,/待明确|待选择/);assert.match(empty.inputs.content,/报价待核实|缺报价/);assert.doesNotMatch(empty.inputs.content,/\.docx|\.xlsx|https?:\/\//);
});

test('用户固定场次和半天范围都保留，不将意向写成供应方已预约或全天安排',()=>{
  const state=fixture(1);state.requirements.tripDays=0.5;
  state.durationSpec={value:0.5,partialPortion:'PM',partialDayIndex:1,days:[{day:1,portion:'PM'}]};
  state.artifacts['05'].result.data.days[0].events=[{name:'合成手工实践',start:'14:00',end:'15:30',kind:'activity'}];
  state.fixedSessions=[{id:'INTERNAL-SESSION-ID',venue:'合成实践馆',date:'2026-11-20',day:1,start:'14:00',end:'15:30',description:'木工课程',required:true,source:'user_constraint',providerConfirmation:'unknown',bookingClaim:'已预约17人'}];
  for(const format of ['word','xlsx','csv']){
    const out=prepareNativeExport(state,format),content=out.inputs.content||out.inputs.csvContent;
    assert.match(content,/半天/);assert.match(content,/下午/);assert.match(content,/固定场次/);assert.match(content,/木工课程/);
    assert.match(content,/14:00/);assert.match(content,/15:30/);assert.match(content,/供应方确认未知/);assert.match(content,/用户预约声称（未核实）/);
    assert.doesNotMatch(content,/INTERNAL-SESSION-ID|已经出票|已确认预约|上午半天/);
  }
});

test('28个日期全量发送Word和Excel插件，不截成摘要或14天，不重复生成日期',()=>{
  const state=fixture(28),word=prepareNativeExport(state,'word').inputs.content;
  for(let i=1;i<=28;i++)assert.ok(word.includes('第'+i+'天｜'),String(i));
  assert.equal((word.match(/^第[0-9]+天｜/gm)||[]).length,28);assert.match(word,/第28天｜2026-12-17/);assert.match(word,/合成第28日观察/);
  for(const format of ['xlsx','csv']){
    const csv=prepareNativeExport(state,format).inputs.csvContent;
    assert.equal((csv.match(/^"日期",/gm)||[]).length,28);assert.match(csv,/"日期","28","2026-12-17"/);
  }
});

test('只保留已有安全业务来源链接，不产生假文件URL或导出完成宣称',()=>{
  const state=fixture();state.artifacts['03']={result:{data:{candidates:[{name:'合成馆',sourceLinks:['https://example.invalid/original','https://example.invalid/?scopeToken=PRIVATE','javascript:bad()']}]}}};
  for(const format of ['word','xlsx','csv']){
    const out=prepareNativeExport(state,format),content=out.inputs.content||out.inputs.csvContent;
    assert.match(content,/https:\/\/example.invalid\/original/);assert.doesNotMatch(content,/scopeToken=PRIVATE|javascript:bad|导出成功|已生成文件|\.docx|\.xlsx/);
    assert.equal(out.fileGenerated,false);assert.equal(out.publicSharing,false);assert.equal(out.url,undefined);
  }
});

test('不支持格式和非对象状态明确报错，非法revision不冒充已确认版本',()=>{
  for(const format of ['docx','excel','pdf','HTML','',null])assert.throws(()=>prepareNativeExport({},format),error=>error.code==='NATIVE_EXPORT_FORMAT_INVALID');
  for(const state of [null,undefined,'{}',[]])assert.throws(()=>prepareNativeExport(state),error=>error.code==='NATIVE_EXPORT_STATE_REQUIRED');
  for(const revision of [-1,'17',Infinity])assert.equal(prepareNativeExport({revision,state:fixture()}).revision,undefined);
  assert.equal(prepareNativeExport({revision:0,state:fixture()}).revision,0);
});
