'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {parseDuration}=require('./duration-spec.cjs');
const {clockAllowed,scopeFor}=require('./duration-scope.cjs');
const state=message=>{const durationSpec=parseDuration(message).durationSpec;return {requirements:{tripDays:durationSpec.value},durationSpec};};
test('half-day scope protects explicit afternoon without assigning invented clock bounds to unknown events',()=>{
 const s=state('研学半天，下午');assert.equal(clockAllowed(s,1,540,600),false);assert.equal(clockAllowed(s,1,780,900),true);assert.equal(clockAllowed(s,1,null,null),null);assert.equal(clockAllowed(s,1,1020,1140),false);assert.equal(clockAllowed(s,1,1380,60),false);
});
test('one-and-half-day calendar applies partial scope only to the explicitly selected row',()=>{
 const s=state('研学一天半，第2天上午半天');assert.equal(scopeFor(s,1).partial,false);assert.equal(scopeFor(s,2).partial,true);assert.equal(clockAllowed(s,2,780,900),false);assert.equal(clockAllowed(s,2,540,660),true);assert.equal(scopeFor(s,3).known,false);
});
