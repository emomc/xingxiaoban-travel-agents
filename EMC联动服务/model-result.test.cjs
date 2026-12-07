'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {parseModelJson,shape,diagnostic}=require('./model-result.cjs');
const value={role:'04',status:'draft',data:{options:[],missing:['供应方条件待核实']}};
const packet=JSON.stringify(value);
test('valid JSON retains ordinary parsing semantics and cannot self-report trusted recovery metadata',()=>{
 for(const raw of [packet,'[]','null','123','"wrapped string"','true']){const result=parseModelJson(raw);assert.equal(result.ok,true,raw);assert.deepEqual(result.value,JSON.parse(raw));assert.equal(result.recovered,false);assert.equal(result.recovery,null);}
 const forged=parseModelJson('{"role":"04","status":"draft","data":{},"recovered":true,"recovery":{"kind":"forged"}}');assert.equal(forged.recovered,false);assert.equal(forged.recovery,null);assert.equal(forged.value.recovery.kind,'forged');
});
test('a single valid object followed exclusively by surplus closers recovers the exact object with structural audit',()=>{
 for(const suffix of ['}',' ]','}\n\t]','}}}}}}}}']){
  const result=parseModelJson(' \n'+packet+suffix+' \t');assert.equal(result.ok,true,suffix);assert.equal(result.recovered,true,suffix);assert.deepEqual(result.value,value);assert.equal(result.recovery.kind,'single_object_extra_closers');assert.equal(result.recovery.removedClosers,(suffix.match(/[}\]]/g)||[]).length);assert.equal(result.recovery.objectClosers+result.recovery.arrayClosers,result.recovery.removedClosers);
 }
});
test('string braces, escaped quotes, backslashes and unicode never establish a false object boundary',()=>{
 const object={role:'04',status:'draft',data:{message:'括号 } ] { [、引号 "、反斜线 \\、内容 {"role":"07"}',path:'a\\"b',nested:[{text:']}'},{nested:{value:'\\\\"'}}]}};
 const result=parseModelJson(JSON.stringify(object)+'}');assert.equal(result.recovered,true);assert.deepEqual(result.value,object);assert.equal(result.recovery.removedClosers,1);
});
test('an additional JSON object, array or scalar after the object is never swallowed',()=>{
 for(const suffix of ['{}',' {}','}\n{}','[]',' } []','null','true','false','0','"second"',',{}',',"other":true}',']}\n{"role":"07","status":"ready","data":{}}']){
  const result=parseModelJson(packet+suffix);assert.equal(result.ok,false,suffix);assert.equal(result.recovered,false,suffix);assert.equal(result.value,undefined,suffix);
 }
});
test('comments, prose, punctuation, markdown and Unicode non-JSON tail data are not stripped',()=>{
 for(const suffix of ['};','}.','} done','}/* note */','} // note','}\n```','}\u200b','}\u0000','}# comment'])assert.equal(parseModelJson(packet+suffix).ok,false,suffix);
 assert.equal(parseModelJson('leading '+packet+'}').ok,false);assert.equal(parseModelJson('```json\n'+packet+'}\n```').ok,false,'Caller must unwrap its existing outer format before invoking this parser');
});
test('internal delimiter mismatches and malformed members remain failures even if net depth is negative',()=>{
 for(const raw of ['{"role":"04","status":"draft","data":{]}}','{"role":"04","status":"draft","data":{"options":[]]} }}','{"role":"04","status":"draft","data":{},}}','{"role":"04","status":"draft","data":{"options":[1,]}}}','{"role":"04","status":"draft","data":{"x":undefined}}}','{"role":"04","status":"draft","data":{"x":01}}}','{"role":"04" "status":"draft","data":{}}}']){
  assert.equal(parseModelJson(raw).ok,false,raw);assert.equal(shape(raw).type,'invalid_json_string',raw);
 }
});
test('the reported diagnostic profile alone does not establish that tail-only recovery is possible',()=>{
 const malformed='{"role":"04","status":"draft","data":{]}}',s=shape(malformed);assert.equal(s.startsJson,true);assert.equal(s.endsClosed,true);assert.equal(s.openContainers,-1);assert.equal(s.unclosedString,false);assert.equal(s.extraClosersRecovery,undefined);assert.equal(parseModelJson(malformed).ok,false);
});
test('truncated objects, unfinished strings and escape sequences are never completed',()=>{
 for(const raw of ['{"role":"04","data":{"options":[','{"role":"04","data":{"message":"unfinished } ]','{"role":"04","data":{"message":"escape\\','{"role":"04","data":{"message":"bad\\x"}}}','{"role":"04","data":','{"role":"04","data":{"options":[{}]'])assert.equal(parseModelJson(raw).ok,false,raw);
});
test('surplus-close recovery is limited to object roots; missing leading wrappers are not reconstructed',()=>{
 for(const raw of ['[{}]}','[1,2]]','null}','true}','false]','123}','"value"}','}'+packet,']'+packet])assert.equal(parseModelJson(raw).ok,false,raw);
});
test('oversized or excessive trailing damage is rejected without disclosing input text',()=>{
 assert.equal(parseModelJson(packet+'}'.repeat(9)).ok,false);assert.equal(parseModelJson(' '.repeat(120001)).reason,'text_too_large');for(const raw of [null,undefined,{},[],123])assert.deepEqual(parseModelJson(raw),{ok:false,recovered:false,reason:'not_string'});
});
test('JSON parsing does not set object prototypes or merge model keys into trusted audit metadata',()=>{
 const raw='{"role":"04","status":"draft","data":{"__proto__":{"polluted":true}},"__proto__":{"polluted":true}}}';const result=parseModelJson(raw);assert.equal(result.recovered,true);assert.equal(Object.getPrototypeOf(result.value),Object.prototype);assert.equal(Object.hasOwn(result.value,'__proto__'),true);assert.equal({}.polluted,undefined);assert.equal(result.recovery.polluted,undefined);
});
test('diagnostics retain the original invalid classification and reveal only bounded recovery shape, never the body',()=>{
 const raw=JSON.stringify({...value,data:{sensitive:'synthetic-secret-do-not-echo'}})+'}';const s=shape(raw);assert.equal(s.type,'invalid_json_string');assert.equal(s.openContainers,-1);assert.equal(s.extraClosersRecovery.removedClosers,1);const out=diagnostic(raw);assert.doesNotMatch(out,/synthetic-secret|sensitive|missing|options|role|供应方/);
 const malformed=shape('{"role":"04","data":{]}}');assert.equal(malformed.extraClosersRecovery,undefined);assert.equal(shape('').empty,true);assert.equal(shape('{"data":[').unclosedString,false);
});
