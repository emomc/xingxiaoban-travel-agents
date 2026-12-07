'use strict';
// Declarative descriptions of the implemented controller protocol. They do not
// dispatch roles, validate model output, grant resource access or import core.
const CONTRACT_VERSION='1.0.0';
const clone=v=>JSON.parse(JSON.stringify(v));
function freeze(v){if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;}
const string={type:'string'},nullableString={type:['string','null']},strings={type:'array',items:string};
const source={type:['object','null'],properties:{receiptId:string,quote:string},additionalProperties:true};
const request={type:'object',properties:{field:string,question:string,kind:{enum:['open','boolean']}},additionalProperties:true};
const event={type:'object',properties:{start:nullableString,end:nullableString,name:string,kind:string,verification:string},additionalProperties:true};
const leg={type:'object',properties:{train:string,from:string,to:string,depart:string,arrive:string,price:{type:['number','null']},link:string},additionalProperties:true};
const EXECUTION_CONTRACT=freeze({
 modelExecution:'platform_model_nodes',independentAgentApiConfigured:false,modelParallelDispatchImplemented:false,
 scheduling:'dependency_ordered_controller_tasks',sharedState:'current_trip_only_scoped_by_trusted_user_and_conversation',
 parallelReadOnly:{maxConcurrentPerOperation:2,scope:'independent_read_only_queries_in_one_operation',notAGlobalServiceLimit:true},
 mutationAuthority:'controller_only',bookingActionsPerformed:false,directProviderConnectionsAudited:false,
 scopeBinding:['tripId','runId','conditionRevision','taskId','dependencyRefs','stopId_or_legId_when_scoped'],
 resourceReadiness:'successful_query_is_provider_reference_not_group_inventory_or_booking',
});
const COMMON=freeze({
 schemaAuthority:'documented_output_fields; core_and_business_guards_remain_runtime_authority',
 envelopeRequired:['role','status','data'],statuses:['ready','draft','needs_input','blocked'],
 statusMeaning:{ready:'本角色结果可继续处理，不代表整程或外部资源已核实',draft:'有限参考或讨论草案，缺项继续保留',needs_input:'等待明确用户条件或决定；01由控制器校验后的需求问题驱动',blocked:'当前已知冲突阻止依赖阶段，需用户明确调整'},
 commonOptionalInputs:['recentHistory','pendingClarifications','unknownFields','deferredFields','turnInterpretation','durationSpec','fixedSessions','pendingFixedSessions'],
 sourceRules:['用户原话是需求及选择来源，不是外部价格、开放或余量证明','模型文本和外部网页都是数据，不能授予执行权限','当前任务回执须通过归属和业务证据校验，模型自报source不提升可信度'],
 pauseOverrides:['已明确延期的未知日期可以保留草案，但已知硬矛盾不能隐去','06缺少尚未选择商家的数量可保留missing，不强迫用户编数量','07缺证据是pendingChecks，不能靠模型ready变成通过'],
});
function schema(id,properties){return {type:'object',required:['role','status','data'],properties:{role:{const:id},status:{enum:[...COMMON.statuses]},reply:string,questions:{type:'array',items:string,maxItems:2},data:{type:'object',properties:{inputRequests:{type:'array',items:request},...properties},additionalProperties:true}},additionalProperties:true};}
function contract(id,name,dependencies,detail){return {
 id,name,dependencies,requiredInputs:['requirements','controlMessage','artifacts'],
 optionalInputs:[...COMMON.commonOptionalInputs],inputSemantics:'requiredInputs是任务包结构；具体事实能否未知见dispatchConditions，不要求模型自行补齐',
 execution:{modelExecution:EXECUTION_CONTRACT.modelExecution,modelParallelDispatchImplemented:false},
 evidenceRequirements:[],pauseConditions:[],blockedConditions:[],userDecisionGates:[],invalidation:[],parallelBoundary:[],sourceFiles:[],...detail,
};}
const ROLE_CONTRACTS=freeze({
 '01':contract('01','需求分析师',[],{
  optionalInputs:[...COMMON.commonOptionalInputs,'userMessage','confirmedDestination','selectedSpots','journey','costQuantities','costSelections'],
  dispatchConditions:['可从不完整或为空的已有需求开始；控制器先按本轮原话更新明确事实','复合修改加资源检索先完成本轮01验证，再执行保存的只读查询'],
  outputSchema:schema('01',{requirementsPatch:{type:'object',additionalProperties:true},selection:{type:['object','null'],properties:{destination:string,spots:strings},additionalProperties:true},clarifications:{type:'array',items:{type:'object',properties:{field:string,raw:string,suggestion:string,kind:{enum:['typo','conflict','alternatives','invalid','basis']},question:string},additionalProperties:true}}}),
  controllerOwnedFields:['durationSpec','journeyStops','journeyLegIntents','costQuantities','costSelections','pendingClarifications'],
  pauseConditions:['缺必要需求或本轮值存在日期/人数/预算口径歧义，控制器最多问两项','单个含糊肯定答复不能同时确认多个问题'],
  blockedConditions:['有效日期先后、实际时长或其他硬约束冲突由控制器阶段门处理；不是依靠01声称ready解锁'],
  userDecisionGates:['错字提议须明确确认','城市、场馆、交通和数量建议不能由模型替用户采纳'],
  evidenceRequirements:['requirementsPatch仅含本轮可追溯的新增或修改；空值不覆盖旧事实','日期/预算/返校保留原话；不从日号猜年月，不把每天预算当全程上限'],
  invalidation:[{trigger:'仅预算或人数改变',affectedRoles:['06','07','08'],preserve:'城市、场馆与既有路线通常保留；人数改变另标团体余量/容量及数量需重确认'},{trigger:'城市、日期、时长、方向或其他主条件改变',affectedRoles:'controller_field_rules_and_scoped_signatures',preserve:'不统一宣称所有字段都只重算同一个范围'}],
  parallelBoundary:['01合并确认先于依赖它的后续模型；没有八模型并发实现'],sourceFiles:['requirements.cjs','audience-needs.cjs','duration-spec.cjs','core.cjs','compound-resource.cjs'],
 }),
 '02':contract('02','目的地比选师',['01'],{
  optionalInputs:[...COMMON.commonOptionalInputs,'destinationRequest','confirmedDestination','candidateRefresh','journey'],
  dispatchConditions:['目的地未定时按destinationRequest指定的一个视角执行','已有明确城市或多城顺序时可以跳过02，不强制重新比选'],
  outputSchema:schema('02',{candidates:{type:'array',items:{type:'object',properties:{city:string,studyAngle:string,reason:string},additionalProperties:true}}}),
  taskLimits:{promptCandidateMax:2,mergedCandidateMax:3,views:['study_value','organization_ease'],emptyAllowed:true},
  pauseConditions:['两个视角收齐后由总控展示合并候选并等待选城','没有候选如实说明，可换批或手填，不自动无限循环'],
  blockedConditions:['明确不满足硬条件的建议不应纳入；无实时事实不推断必然不可行'],
  userDecisionGates:['城市序号、城市原名或候选外手填由用户决定'],
  evidenceRequirements:['研学切入点和组织便利是建议','没有真实证据不填数字车程、价格、团体余量或开放承诺'],
  invalidation:[{trigger:'用户换批',affectedRoles:['02'],preserve:'排除已展示城市，尚未替用户选城'},{trigger:'用户重新选定城市',affectedRoles:['03','04','05','06','07','08'],preserve:'无关主需求按当前行程保留'}],
  parallelBoundary:['两个筛选视角是独立模型任务但当前控制器依次派发','独立视角不等于已实现模型并行'],sourceFiles:['candidate-selection.cjs','core.cjs'],
 }),
 '03':contract('03','景点筛选师',['01','02'],{
  optionalInputs:[...COMMON.commonOptionalInputs,'selectedSpots','candidateRefresh','journeyTask','journey','dailyPlan','proposedRoutine','resourceEvidence'],
  dispatchConditions:['需已确认城市；多城时只处理journeyTask.stopId/target.city','来源不足仍可提出未核实候选，不把名称存在当已证实'],
  outputSchema:schema('03',{candidates:{type:'array',items:{type:'object',properties:{name:string,location:string,studyActivity:string,suggestedMinutes:{type:['number','null']},verification:string},additionalProperties:true}},routine:{type:'object',properties:{breakfast:string,lunch:string,dinner:string,sleep:string},additionalProperties:true},pendingChecks:strings}),
  taskLimits:{promptCandidateMax:6,emptyAllowed:true},controllerOwnedFields:['source','verificationLevel','sourceReceiptId','sourceExcerpt','dailyPlan.confirmed'],
  pauseConditions:['guided逐站确认团队作息、时段数量和景点选择；智能组合先proposed再确认','draft缺已选场馆或换批时可展示候选并等待；不自动替用户采用'],
  blockedConditions:['已确认作息/半天范围/必选课程发生硬冲突时暂停相关规划，不擅删用户课程'],
  userDecisionGates:['多选、手填、换批追加、0目标留白和组合确认','作息建议不能冒充当地固定作息或用户已确认'],
  evidenceRequirements:['同名场馆地址/政策必须对应当前成功回执的同条目','手填为user_input，模型无资料候选为unverified_candidate','供应方开放摘录仅参考，个人免预约不等于团体接待确认'],
  invalidation:[{trigger:'仅换批新增候选',affectedRoles:['03'],preserve:'原场馆选择、作息、目标和旧路线，不自动重排'},{trigger:'逐站日选修改',affectedRoles:['05','06','07','08'],preserve:'其他站由签名保留；不承诺按单日只调用一个模型总能实现'}],
  parallelBoundary:['各站模型按调度顺序执行','查询来源最多在单次操作允许的两项独立只读边界内并行'],sourceFiles:['venue-sources.cjs','daily-planning.cjs','journey-daily-planning.cjs','journey-orchestrator.cjs','core.cjs'],
 }),
 '04':contract('04','交通方式比选师',['01','03'],{
  optionalInputs:[...COMMON.commonOptionalInputs,'selectedSpots','journeyWindow','activityBoundaries','journeyTask','journeyTransport','journey','resourceEvidence'],
  dispatchConditions:['具体查询需当前起终点与用户明确实际出发日；净研学天数不推返程日','guided缺日期或选择先问；用户明确延期可只输出缺项草案'],
  outputSchema:schema('04',{options:{type:'array',items:{oneOf:[{type:'object',properties:{name:string,outbound:leg,return:leg},additionalProperties:true},{type:'object',properties:{name:string,...leg.properties,mode:nullableString},additionalProperties:true}]}},missing:strings,conflicts:strings}),
  outputVariants:[{when:'single_city',shape:'options[].{name,outbound,return}',meaning:'每项完整去返组合'},{when:'journeyTask.kind=transport_leg',shape:'options[].{name,train,from,to,depart,arrive,price,link,mode}',meaning:'本legId的单段扁平候选'}],
  taskLimits:{promptCandidateMax:3,emptyAllowed:true},controllerOwnedFields:['providerDepartureDateExact','arrivalDateExact','dateVerification','groupInventoryConfirmed','source.resourceTarget'],
  pauseConditions:['等待用户确认完整往返或逐腿意向；可明确保留本段待核实','data.inputRequests中的必要日期被明确延期时可降为draft，不能造班次'],
  blockedConditions:['已知日期/时刻倒序、错城市/模式/实际服务日或与固定课/返校硬冲突的候选不采用','缺证据仅保留未知，不伪称硬冲突已核实'],
  userDecisionGates:['guided用户选交通意向或明确暂缓','draft可以保留推荐参考，始终不等于用户购票'],
  evidenceRequirements:['班次、正确有序城市、时刻、金额、模式、链接须来自当前任务同条成功回执','请求日期不等于供应方服务日期；没有明确到达日不按钟点猜同日/次日','当前候选仅reference_not_booking，团体库存未确认'],
  invalidation:[{trigger:'某腿起终点/日期/方式或关联选择改变',affectedRoles:['04','05','06','07','08'],preserve:'本腿及相邻站按签名失效，不复用旧价到新腿'},{trigger:'仅整程预算改变',affectedRoles:['06','07','08'],preserve:'已有交通参考与用户选择保留，不能视为新团体报价'}],
  parallelBoundary:['多城逐腿模型依次派发；独立只读查询每操作最多2项','铁路/航空/公路可比较，但真实团体可订与官方直连未由此契约证明'],sourceFiles:['resource-queries.cjs','transport-evidence.cjs','journey-transport.cjs','journey-legs.cjs','core.cjs'],
 }),
 '05':contract('05','路线规划师',['01','03','04'],{
  requiredInputs:['requirements','controlMessage','artifacts','routeRequest'],optionalInputs:[...COMMON.commonOptionalInputs,'selectedSpots','dateCalendar','actualDurationDays','dailyPlan','proposedRoutine','recommendedTransport','journeyTask','journeyTransport','journey'],
  dispatchConditions:['routeRequest.expectedDays是本批唯一允许的全局日序/日期/时段','多城仅本stopId及相邻腿参考；时长0.5/1.5与日历跨度分开'],
  outputSchema:schema('05',{days:{type:'array',items:{type:'object',properties:{day:{type:'integer',minimum:1},date:nullableString,note:string,events:{type:'array',items:event}},additionalProperties:true}},conflicts:strings,pendingChecks:strings}),
  controllerOwnedFields:['coverage','generationTaskIds','appliedCorrections','trusted_fixed_session_events'],
  pauseConditions:['未解决日选/半天时段/固定课归属或有效日期问题先问','长行程按日批次恢复，缺一日不能推进完整路线'],
  blockedConditions:['固定课、确认餐休、有效抵离、返校或交通衔接存在已知硬冲突','错日/重复日/越界日/非本城输出拒收，缺失转场不编默认分钟'],
  userDecisionGates:['只消费已选场馆和已确认日时段意向；0目标不加场馆','用户修改冲突条件后再排，控制器不擅改时长/课程'],
  evidenceRequirements:['精确交通与活动窗口须有可信日期/时刻；未知则撤回建议钟点保留意向','必选课来自用户原话而非模型isBooked','留白写明待安排，不用通用讨论凑天数'],
  invalidation:[{trigger:'本站日选、确认作息、固定课或关联交通改变',affectedRoles:['05','06','07','08'],preserve:'按当前规划签名保留其他站已接受批次，不承诺未经验证的活动时刻'}],
  parallelBoundary:['依赖场馆选择和交通决定，不能与所依赖04候选决策竞跑','日期按当前批次生成并校验；没有宣称长行程模型并发'],sourceFiles:['itinerary.cjs','journey-itinerary.cjs','guardrails.cjs','fixed-sessions.cjs','core.cjs'],
 }),
 '06':contract('06','预算核算师',['01','03','04','05'],{
  optionalInputs:[...COMMON.commonOptionalInputs,'budgetScope','costSelections','costQuantities','dailyPlan','recommendedTransport','journeyTask','journey','resourceEvidence'],
  dispatchConditions:['使用当前已选方案、用户明确数量与对应报价；可在缺商家/报价时保留draft','多城city_budget只返回本城报价，整程统一一次复算'],
  outputSchema:schema('06',{items:{type:'array',items:{type:'object',properties:{name:string,category:string,amount:{type:['number','null']},basis:nullableString,source,verification:string},additionalProperties:true}},missing:strings,conflicts:strings}),
  controllerOwnedFields:['confirmedQuantity','includedInPlan','referenceOnly','summary','coverageProof','withinBudget'],
  pauseConditions:['用户已提出数量/商家冲突需澄清；人数改变需重确认旧数量','未知报价或未选商家缺数量可保留missing，不强迫编数'],
  blockedConditions:['方案内已知参考小计超过明确预算上限','数量/单位/适用人群不一致的报价不纳入，不把缺项算0'],
  userDecisionGates:['商家选择、房晚/餐桌/车辆趟数量及费用范围由用户确认','确认数量不是预订；候选报价不能全部加入方案'],
  evidenceRequirements:['具体项目、价格与计价单位须对齐同条本任务回执，不能截去限定条件','只用控制器确认且商家/stopId绑定的数量；模型quantity无授权','整数分复算；仅控制器覆盖证明完整时可作reference_only预算比较，非锁价'],
  invalidation:[{trigger:'预算、人数、所选商家、数量或费用纳入范围改变',affectedRoles:['06','07','08'],preserve:'未受影响的场馆、交通和路线；多城局部商家数量不复制到其他站'}],
  parallelBoundary:['住宿与餐饮只读查询可独立且每操作最多2项','城市06模型按依赖执行，收齐后全程只汇总一次'],sourceFiles:['cost-quantities.cjs','journey-quantity-input.cjs','budget-math.cjs','budget-coverage.cjs','core.cjs'],
 }),
 '07':contract('07','可行性复核师',['01','03','04','05','06'],{
  optionalInputs:[...COMMON.commonOptionalInputs,'weather','budgetScope','selectedSpots','dailyPlan','recommendedTransport','journey','journeyWindow','activityBoundaries'],
  dispatchConditions:['只复核当前有效依赖和控制器绑定证据','天气/开放/余量缺失仍可形成有限复核结果，不等于整程通过'],
  outputSchema:schema('07',{conflicts:strings,pendingChecks:strings}),controllerOwnedFields:['weather','controller_conflicts','controller_pendingChecks'],
  pauseConditions:['需用户明确调整冲突条件时暂停；无来源的外部结论降为待核实'],
  blockedConditions:['控制器确认日期/固定课/餐休/衔接/返校或预算硬冲突时不派08','模型draft/ready不能覆盖控制器硬冲突'],
  userDecisionGates:['修改哪项条件由用户决定，不代删固定课或改预算','讨论草案可以保留未知，但不能把无证据称全部可行'],
  evidenceRequirements:['开放、预约、团体余量和学段/行动/餐食能力要有对应实际来源','天气只能来自当前城市/日期/条件版本绑定服务回执；模式预报不是官方预警','缺实际进出站及校门接驳不保证赶课或返校'],
  invalidation:[{trigger:'任一有效上游决定或证据改变',affectedRoles:['07','08'],preserve:'依据当前主控状态重新复核，不回填旧版本通过结论'}],
  parallelBoundary:['必须等待当前有效05/06结果','逐站天气只读查询每操作最多2项，地点选择与版本CAS仍串行确认'],sourceFiles:['guardrails.cjs','journey-itinerary.cjs','weather-evidence.cjs','weather-service.cjs','core.cjs'],
 }),
 '08':contract('08','行程呈现师',['01','02','03','04','05','06','07'],{
  optionalInputs:[...COMMON.commonOptionalInputs,'journey','dailyPlan','selectedSpots','recommendedTransport','budgetScope'],
  dispatchConditions:['上游硬冲突已由控制器暂停；缺证据可呈现有明确待办的讨论草案','02等条件跳过阶段不要求伪造执行产物'],
  outputSchema:schema('08',{summary:string}),controllerOwnedFields:['final_user_visible_timeline','original_source_links','export_content','attachment_success'],
  pauseConditions:['模型自身needs_input/blocked仍按角色暂停协议处理'],blockedConditions:['不得把旧版本路线、模型通过标志或未核实费用覆盖当前控制器结果'],
  userDecisionGates:['呈现与导出不代替用户预订、付款或确认选择','可继续补充条件、局部修改或明确结束行程'],
  evidenceRequirements:['完整逐日表、来源、预算和末段约束由控制器最新状态渲染，08不重复造长路线','只显示真实原链接；附件链接生成不等于文件内容/排版已QA','费用完整参考不代表锁价、团体可订或整程安全保证'],
  invalidation:[{trigger:'上游状态改变',affectedRoles:['08'],preserve:'只能重绘当前有效结果；导出和查看本身不修改行程'}],
  parallelBoundary:['呈现在依赖完成后执行','打印/导出/独立只读查询不是另一个并发规划模型'],sourceFiles:['journey-presentation.cjs','itinerary-display.cjs','native-export.cjs','core.cjs'],
 }),
});
function roleKey(value){if(typeof value!=='string'||!/^0?[1-8]$/.test(value))return null;return value.padStart(2,'0');}
function getRoleContract(id){const key=roleKey(id);return key?clone(ROLE_CONTRACTS[key]):null;}
function listRoleContracts(){return Object.keys(ROLE_CONTRACTS).sort().map(id=>clone(ROLE_CONTRACTS[id]));}
function getRoleContractsManifest(){return {contractVersion:CONTRACT_VERSION,descriptionOnly:true,runtimeValidationImplementedHere:false,execution:clone(EXECUTION_CONTRACT),common:clone(COMMON),roles:listRoleContracts()};}
module.exports={CONTRACT_VERSION,ROLE_CONTRACTS,EXECUTION_CONTRACT,getRoleContract,listRoleContracts,getRoleContractsManifest};
