'use strict';
// Run manually on the server release. The child HTTP service and DB are
// isolated from production, use a one-run random credential, and query no vendor.
const {mkdtempSync}=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),{randomBytes}=require('node:crypto'),{Store}=require('./core.cjs');
const assert=require('node:assert/strict');
async function main(){
 const data=mkdtempSync('/tmp/emc-export-acceptance-'),secret=randomBytes(32).toString('hex'),port=28000+Math.floor(Math.random()*9000),id={tenantId:'353067',actorId:'isolated-http-acceptance',conversationId:'synthetic-only'};
 const fixture=new Store(path.join(data,'conversations.sqlite'),secret),opened=fixture.open(id);fixture.patch(opened.scope,{departCity:'呼和浩特',destination:'包头',tripDays:2,groupSize:20},0);const scopeToken=opened.scopeToken;fixture.db.close();
 const child=spawn('/usr/local/node/bin/node',[path.join(__dirname,'server.cjs')],{env:{...process.env,PORT:String(port),MCP_ACCESS_TOKEN:secret,BRIDGE_KEY:'',EMC_AGENTS_DATA:data,EMC_SDK_PACKAGE:'/opt/emc-site/package.json'},stdio:['ignore','ignore','ignore']});
 try{
  let started=false;for(let i=0;i<40;i++){try{const r=await fetch(`http://127.0.0.1:${port}/api/agents/health`);if(r.ok){started=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,100));}assert.equal(started,true,'isolated child must start');
  const call=(body,auth=true)=>fetch(`http://127.0.0.1:${port}/api/agents/run`,{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:'Bearer '+secret}:{})},body:JSON.stringify(body)});
  const base={op:'export',...id,scopeToken};const denied=await call(base,false);assert.equal(denied.status,401);
  const htmlResponse=await call({...base,format:'html'}),html=await htmlResponse.json();assert.equal(htmlResponse.status,200);assert.equal(html.format,'html');assert.match(html.content,/呼和浩特/);assert.match(html.content,/包头/);assert.equal(html.publicSharing,false);assert.ok(!html.content.includes(secret));assert.ok(!html.content.includes(scopeToken));
  const csvResponse=await call({...base,format:'csv'}),csv=await csvResponse.json();assert.equal(csvResponse.status,200);assert.equal(csv.format,'csv');assert.match(csv.content,/人均|预算/);
  const cross=await call({...base,actorId:'other-user'});assert.equal(cross.status,403);const bad=await call({...base,format:'docx'});assert.equal(bad.status,400);
  console.log(JSON.stringify({ok:true,acceptance:'authenticated_export_http',modelExecuted:false,providerQueried:false,productionDBModified:false,unauthenticatedStatus:denied.status,crossUserStatus:cross.status,unsupportedFormatStatus:bad.status,html:{status:htmlResponse.status,format:html.format,publicSharing:false,characters:html.content.length},csv:{status:csvResponse.status,format:csv.format,characters:csv.content.length}},null,2));
 }finally{child.kill('SIGTERM');await new Promise(resolve=>{if(child.exitCode!==null)return resolve();child.once('exit',resolve);setTimeout(resolve,2000).unref();});}
}
main().catch(error=>{console.error(JSON.stringify({ok:false,code:error.code||'ACCEPTANCE_FAILED',message:error.message}));process.exitCode=1;});
