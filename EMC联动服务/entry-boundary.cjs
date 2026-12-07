'use strict';

// A top-level workflow invocation is distinct from a bound answer inside its
// loop. Only explicit references to an existing plan may reuse its state.
const RESUME_CONTROLS=new Set(['打开多角色研学规划','使用这份作息','确认作息','按推荐作息','确认数量','确认本时段','确认每日景点','确认调整数量','按原数量重新选','按目标帮我选','后面都帮我选','景点换一批','自己填写','自己修改','先提问或聊聊','保留原选择','继续原方案']);
function keepsExistingTrip(message){
  const text=String(message||'').trim().replace(/[。！!\s]+$/u,'');
  if(/重新开始|从头(?:开始|规划)|另(?:开|起).{0,6}(?:行程|研学)|新建.{0,6}(?:行程|研学)/.test(text))return false;
  if(['查看进度','当前进度','查看待办','继续当前步骤','重试失败步骤','核实转场','核实场馆日期','补查住宿餐饮报价','返回当前步骤'].includes(text))return true;
  if(RESUME_CONTROLS.has(text))return true;
  if(/^(?:继续|接着|恢复)(?:吧|一下)?$/.test(text))return true;
  if(/(?:继续|接着|恢复|沿用).{0,12}(?:上次|刚才|之前|本次|原来|行程|规划|研学|条件|方案|安排)/.test(text))return true;
  if(/^(?:请|帮我)?(?:查看|显示|打开|看一下|导出|下载).{0,18}(?:行程|条件|需求|方案|Word|Excel|CSV)/i.test(text))return true;
  if(/选项.{0,10}(?:失效|重发|重新发|点不了)|(?:重新|再)发.{0,10}选项/.test(text))return true;
  return /(?:人数|预算|日期|天数|目的地|出发地|返校|午餐|作息).{0,10}(?:改|修改|调整|换)|其他(?:条件)?(?:照旧|不变)/.test(text);
}

module.exports={keepsExistingTrip};
