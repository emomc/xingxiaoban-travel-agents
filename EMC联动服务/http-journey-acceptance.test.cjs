'use strict';
// Executes the actual SDK/HTTP test when the already installed SDK is present.
// Never installs packages, uses production data, or calls a real supplier.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module'),{main}=require('./http-journey-acceptance.cjs');
const candidates=[process.env.EMC_SDK_PACKAGE,'/opt/emc-site/package.json',path.resolve(__dirname,'../tmp/weather-sdk/package.json')].filter(Boolean);
const sdkPackage=candidates.find(file=>{try{if(!fs.existsSync(file))return false;const req=createRequire(file);req.resolve('@modelcontextprotocol/server');req.resolve('zod/v4');return true;}catch{return false;}});
test('真实SDK/HTTP+隔离SQLite：三城四腿逐段确认、逐城预算、401/403/409及失败空返回', {skip:sdkPackage?false:'No preinstalled MCP SDK: run with EMC_SDK_PACKAGE pointing to an installed package.json'},async()=>{
 const result=await main({sdkPackage});assert.equal(result.ok,true);assert.equal(result.realMcpTransport,true);assert.equal(result.realSQLiteStore,true);assert.equal(result.transportLegs,4);assert.equal(result.cities,3);assert.equal(result.finalReturnCity,'天津');assert.equal(result.perTaskQueriesAtMost,2);assert.equal(result.selectedOnlyAfterUser,true);assert.equal(result.terminalStatus,'draft');assert.equal(result.realSupplierQueried,false);assert.equal(result.productionDBModified,false);assert.equal(result.providerResponses,'synthetic_fixture_only');assert.equal(result.modelResponses,'synthetic_fixture_only');
 assert.equal(result.dailyConfirmedStops,3);assert.equal(result.dailyInteractionMessages,9);
});
