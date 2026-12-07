'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {matchingVenueNames}=require('./venue-identity.cjs');
test('场馆完整名称优先，目录简称不额外成为另一已选场馆',()=>{
 assert.deepEqual(matchingVenueNames('长安云·西安科技馆',['西安科技馆','长安云·西安科技馆']),['长安云·西安科技馆']);
 assert.deepEqual(matchingVenueNames('参观长安云·西安科技馆并完成观察记录',['西安科技馆','长安云·西安科技馆']),['长安云·西安科技馆']);
});
test('同名主馆与分馆不能通过模糊匹配互相替代',()=>{
 const names=['陕西历史博物馆','陕西历史博物馆秦汉馆'];
 assert.deepEqual(matchingVenueNames('陕西历史博物馆',names),['陕西历史博物馆']);
 assert.deepEqual(matchingVenueNames('陕西历史博物馆秦汉馆参观',names),['陕西历史博物馆秦汉馆']);
});
test('两个独立场馆的组合描述仍保留两个匹配，不全局只取最长名称',()=>{
 assert.deepEqual(matchingVenueNames('西安博物院、陕西自然博物馆',['西安博物院','陕西自然博物馆']),['西安博物院','陕西自然博物馆']);
});
