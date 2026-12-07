'use strict';
const {ApiError}=require('./core.cjs');
const {prepareNativeExport}=require('./native-export.cjs');
function exportIntent(message){
 if(typeof message!=='string')return null;
 const raw=message.trim();if(!raw||raw.length>80||/[，,；;\n]/.test(raw)||/改为|改成|修改|人数|预算|日期|取消|发送|发给|邮件|邮箱/.test(raw))return null;
 if(!/导出|下载|生成.{0,6}(?:Word|Excel|CSV|文档|表格)/i.test(raw))return null;
 const leftover=raw.replace(/导出|下载|生成|请|帮我|把|将|一下|一份|一个|当前|本次|这份|这次|的|研学|旅行|出游|行程单|行程|路线|计划|方案|需求单|文档|表格|为|成|版|格式|文件|Word|Excel|CSV|xlsx|docx|[。！!\s]/gi,'');
 if(leftover)return null;
 const word=/Word|docx|文档/i.test(raw),excel=/Excel|xlsx|表格/i.test(raw),csv=/CSV/i.test(raw);
 if(Number(word)+Number(excel)+Number(csv)>1)return {format:null};
 return {format:word?'word':csv?'csv':excel?'xlsx':null};
}
function runNativeExport({store,identity,message,entryMode='start',tripId}){
 const intent=exportIntent(message);if(!intent)return null;
 if(!['start','continue','auto'].includes(entryMode))throw new ApiError('ENTRY_MODE_INVALID','入口模式无效。');
 const scope=store.scope(identity);let row;
 try{row=store.load(scope);}catch(error){if(error.code!=='TRIP_NOT_FOUND')throw error;}
 if(!row){store.open(identity);row=store.load(scope);return store.envelope(scope,{done:true,finished:false,status:'needs_input',awaitingUser:true,replyText:'还没有当前研学行程。请先开始规划，生成逐日草案后再导出。',exportKind:'none'});}
 if(entryMode==='continue'&&(!tripId||tripId!==row.trip_id))throw new ApiError('STALE_TRIP','这条导出请求所属行程已更新，请从当前行程重新导出。',409);
 const reply=replyText=>store.envelope(scope,{done:true,finished:false,status:'needs_input',awaitingUser:true,replyText,exportKind:'none'});
 if(!intent.format)return reply('想导出哪种格式？回复“导出Word”、“导出Excel”或“导出CSV”。');
 const route=row.state.artifacts?.['05'];
 const consent=require('./draft-handoff.cjs').accepted(row.state);
 if(!consent&&(!route||route.stale||!Array.isArray(route.result?.data?.days)||!route.result.data.days.length))return reply('当前条件还没有有效的逐日草案。可继续规划，或选择“保留待核实项，进入下一步”后导出当前已记录条件和待补清单。');
 const tickets=require('./ticket-plan.cjs');if(!consent&&tickets.required(row.state)&&!tickets.review(row.state).ready)return reply(tickets.gapPrompt(row.state)+'\n\n若希望直接导出讨论草案，可先选择“保留待核实项，进入下一步”；缺项会保留在文档。');
 const prepared=prepareNativeExport({revision:row.revision,state:row.state},intent.format),inputs=prepared.inputs;
 return store.envelope(scope,{done:true,finished:false,status:'export_prepared',awaitingUser:true,replyText:'导出处理后仍可直接补充或修改本次行程。',exportKind:intent.format==='word'?'word':'excel',exportFormat:intent.format,exportRevision:row.revision,exportWordContent:inputs.content||'',exportCsvContent:inputs.csvContent||'',exportTitle:inputs.title||'行小伴研学行程单',exportToFormat:inputs.toFormat||'',fileGenerated:false,publicSharing:false});
}
module.exports={exportIntent,runNativeExport};
