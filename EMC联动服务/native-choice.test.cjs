'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {normalizeNativeChoiceMessage}=require('./native-choice.cjs');
const event=value=>({stepId:235705,index:1,choiceMessageId:'e7c8fa87e91c49cea65a91d7151f3a5c',value,key:value});
test('原生单选事件只提取点击标签，序号和任务号不成为行程信息',()=>{
 for(const value of ['先提问或聊聊','自己修改','不包含','包头'])assert.equal(normalizeNativeChoiceMessage(JSON.stringify(event(value))),value);
});
test('普通文字、普通JSON、不一致或不完整事件不被重写',()=>{
 for(const value of ['你好','1、3','{"destination":"西安"}',JSON.stringify({...event('包头'),key:'大同'}),JSON.stringify({...event('包头'),extra:'未知'}),JSON.stringify({...event('包头'),index:'1'}),'[]','{}'])assert.equal(normalizeNativeChoiceMessage(value),value);
});
