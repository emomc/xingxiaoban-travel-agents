'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {workflowInteractionOptions} = require('./workflow-interaction.cjs');
const packet = awaiting => ({done: true, status: 'needs_input', tripStateJson: JSON.stringify({awaiting, requirements: {privateUnrelatedField: 'do-not-project'}})});
test('抵离时间手填沿用平台已支持的自己填写标签，不能自造导致下一轮重复按钮值的入口',()=>{
 assert.deepEqual(workflowInteractionOptions(packet({kind:'daily_travel_timing'})).map(x=>x.text),['重新比选往返交通','自己填写','先提问或聊聊']);
});

test('平台不携带完整状态时仍可投影往返时间选项，且不附带其他条件', () => {
  assert.deepEqual(workflowInteractionOptions(packet({kind: 'requirements', questionSpecs: [{field: 'travelTimeIncluded'}, {field: 'studyDirection'}]})), [{text: '包含'}, {text: '不包含'}, {text: '自己填写'}, {text:'先提问或聊聊'}]);
});
test('作息和每日确认使用明确命令，并保留手动修改入口', () => {
  for (const [kind, command] of [['daily_routine', '使用这份作息'], ['daily_targets_confirm', '确认数量'], ['daily_review', '确认每日景点']]) {
    assert.deepEqual(workflowInteractionOptions(packet({kind})), [{text: command}, {text: '自己修改'}, {text:'先提问或聊聊'}]);
  }
});
test('候选城市选项来自本轮状态，去重并保留手动填写', () => {
  assert.deepEqual(workflowInteractionOptions(packet({kind: 'destination', options: [{city: '包头'}, {city: '包头'}, {city: '乌兰察布'}, {}, null]})), [{text: '包头'}, {text: '乌兰察布'}, {text: '自己填写'}, {text:'先提问或聊聊'}]);
});
test('闲聊、模型执行和结束状态不会重放先前的确认按钮', () => {
  for (const override of [{status: 'conversation_reply'}, {done: false}, {finished: true}, {exportKind: 'word'}, {exportKind: 'excel'}]) {
    assert.deepEqual(workflowInteractionOptions({...packet({kind: 'daily_routine'}), ...override}), []);
  }
});
test('自由问题及损坏或缺失的状态不生成虚构选项', () => {
  for (const p of [packet({kind: 'requirements', questionSpecs: [{field: 'studyDirection'}]}), packet({kind: 'daily_targets'}), {done: true, status: 'needs_input'}, {done: true, status: 'needs_input', tripStateJson: '{'}, null]) assert.deepEqual(workflowInteractionOptions(p), []);
});
