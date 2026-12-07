'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{hasOrderedEndpoints,orderedEndpointEvidence}=require('./transport-evidence.cjs');
test('同条有序城市或包含明确城市名的站点，不做别名推理',()=>{
 for(const route of ['呼和浩特→包头','呼和浩特东站至包头东站','呼和浩特—包头','从呼和浩特到包头','呼和浩特市白塔机场 -> 包头市东河机场'])assert.equal(hasOrderedEndpoints('G1 '+route+' 09:00—11:00 单人80元','呼和浩特','包头'),true,route);
 const e=orderedEndpointEvidence('G1 呼和浩特东站→包头东站 09:00','呼和浩特','包头');assert.equal(e.fromText,'呼和浩特东站');assert.equal(e.toText,'包头东站');
 assert.equal(hasOrderedEndpoints('G1 白塔机场→东河机场 09:00—11:00','呼和浩特','包头'),false);
});
test('反向、异城、无城市、仅经过和跨解释拼接都不是本段证据',()=>{
 for(const route of ['包头→呼和浩特','北京到上海','北京—上海','K1 09:00—11:00','呼和浩特经停北京，上海至包头','呼和浩特经停北京站→包头','北京南昌→上海','呼和浩特和包头可查询','起点：包头，终点：呼和浩特'])assert.equal(hasOrderedEndpoints(route,'呼和浩特','包头'),false,route);
 assert.equal(hasOrderedEndpoints('北京南昌→上海 K1 09:00—11:00','南昌','上海'),false);
 assert.equal(hasOrderedEndpoints('呼和浩特→包头村 K1 09:00—11:00','呼和浩特','包头'),false);
});
test('明确相邻起终标签可核对，换乘标签及无结构提及不升级',()=>{
 assert.equal(hasOrderedEndpoints('G1 出发站：呼和浩特东站，到达站：包头东站 09:00—11:00','呼和浩特','包头'),true);
 assert.equal(hasOrderedEndpoints('出发地：北京，经停：呼和浩特，换乘：包头','呼和浩特','包头'),false);
 assert.equal(hasOrderedEndpoints('这里介绍呼和浩特及包头','呼和浩特','包头'),false);
});
