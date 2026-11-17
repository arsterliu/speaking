// Read-only UI verification using the saved public diff, without app writes.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
const root=new URL('../../public/',import.meta.url),fixture=new URL('../../output/revision-actual-job.json',import.meta.url);
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>课程修改对比验收</title><link rel="stylesheet" href="/workspace.css"><link rel="stylesheet" href="/theme.css"><body><main style="max-width:1200px;margin:24px auto;padding:0 16px"><p>真实修改候选 · 只读展示验收</p><div id="review"></div></main><script type="module">
import {createRevisionView} from '/workspace-revision.js';
function el(tag,attrs={},...children){const n=document.createElement(tag);for(const[k,v]of Object.entries(attrs)){if(v==null)continue;if(k.startsWith('on'))n.addEventListener(k.slice(2),v);else n.setAttribute(k,v);}n.append(...children.flat(Infinity).filter(v=>v!=null&&v!==false));return n;}
const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{type:'button',class:c,onclick:work},s)};
const job=await(await fetch('/fixture')).json();document.querySelector('#review').append(createRevisionView(ui,job).root);
</script></html>`;
createServer(async(req,res)=>{const path=new URL(req.url,'http://localhost').pathname;try{
if(path==='/'){res.setHeader('content-type','text/html; charset=utf-8');return res.end(html);}
if(path==='/fixture'){res.setHeader('content-type','application/json');return res.end(await readFile(fixture));}
if(path==='/favicon.ico'){res.writeHead(204);return res.end();}
if(!/^\/[a-z-]+\.(css|js)$/.test(path)){res.writeHead(404);return res.end();}
res.setHeader('content-type',path.endsWith('.css')?'text/css':'text/javascript');res.end(await readFile(new URL('.'+path,root)));
}catch{res.writeHead(404);res.end();}}).listen(4194,'127.0.0.1',()=>console.log('http://127.0.0.1:4194'));
