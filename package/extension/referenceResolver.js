'use strict';
const fs=require('fs');
function findMatchingBrace(text,open){let depth=0,escaped=false;for(let i=open;i<text.length;i++){const ch=text[i];if(escaped){escaped=false;continue;}if(ch==='\\'){escaped=true;continue;}if(ch==='{')depth++;else if(ch==='}'){depth--;if(depth===0)return i;}}return -1;}
function braced(text,at){let i=at;while(/\s/.test(text[i]||''))i++;if(text[i]!=='{')return null;const close=findMatchingBrace(text,i);if(close<0)return null;return{value:text.slice(i+1,close),end:close+1};}
function parseAuxLabels(text){const src=String(text||''),out={};const re=/\\newlabel\s*\{/g;let m;while((m=re.exec(src))){const name=braced(src,m.index+m[0].length-1);if(!name)continue;const payload=braced(src,name.end);if(!payload)continue;const first=braced(payload.value,0);if(first)out[name.value]=first.value;re.lastIndex=payload.end;}return out;}
function readAuxLabels(auxPath){try{return parseAuxLabels(fs.readFileSync(auxPath,'utf8'));}catch(_){return{};}}
module.exports={parseAuxLabels,readAuxLabels};
