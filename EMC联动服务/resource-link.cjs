'use strict';
function safeResourceUrl(value){
 if(typeof value!=='string'||!value||/[\u0000-\u001f\u007f]/.test(value))return null;
 try{const url=new URL(value);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return null;for(const key of url.searchParams.keys())if(/^(?:api[_-]?key|access[_-]?token|authorization|scope[_-]?token|password|secret|cookie|session[_-]?key)$/i.test(key))return null;return value;}catch{return null;}
}
function resourceMarkdown(label,value){
 const url=safeResourceUrl(value);if(!url)return '';
 // The platform strips HTML-looking <...> before Markdown rendering. Plain
 // destinations with encoded delimiters survive without changing the target.
 const target=url.replace(/[()<>\s]/g,c=>({'(':'%28',')':'%29'}[c]||encodeURIComponent(c)));
 return `[${String(label||'来源').replace(/[\[\]<>\r\n]/g,'')}](${target})`;
}
module.exports={safeResourceUrl,resourceMarkdown};
