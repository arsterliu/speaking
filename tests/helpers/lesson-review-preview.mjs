// Local QA of production components with invented data. No accounts or providers.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {lessonReview} from '../../server/lesson-review.mjs';
import {lessonReviewFixture} from './lesson-review.mjs';
const root=new URL('../../public/',import.meta.url);
const {row,feedback}=lessonReviewFixture();
const view={...row.public_view,id:'review',revision:1,taskId:'task',response:{text:'本次结束'},progress:{current:6,total:6},conversation:[],feedback,availability:{canStart:false},completionEvidence:[],learningReview:lessonReview(row,feedback)};
const shell=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>课时回顾 · 实际组件验收</title>
<link rel="stylesheet" href="/workspace.css"><link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/learning-ui.css"><body><div id="app" class="learning-shell"><header class="learning-header" style="flex-wrap:wrap"><a class="brand" href="/learn">开口小伙伴</a><span>实际组件验收 · 合成数据</span><a href="/teach">教师视角</a><a href="/learn">学生视角</a></header><main id="main" class="learning-main"></main></div><p id="notice" hidden></p>
<script type="module">
import {createLearningViews} from '/workspace-learning.js';import {createLessonReview} from '/lesson-review-view.js';
function el(tag,attrs={},...children){const n=document.createElement(tag);for(const[k,v]of Object.entries(attrs)){if(v==null)continue;if(k.startsWith('on'))n.addEventListener(k.slice(2),v);else n.setAttribute(k,v);}n.append(...children.flat(Infinity).filter(v=>v!=null&&v!==false));return n;}
const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{type:'button',class:c,onclick:work},s),current:()=>({}),notice(){}};
const view=await(await fetch('/fixture')).json();const main=document.querySelector('main');
if(location.pathname==='/teach'){document.querySelector('#app').classList.remove('learning-shell');main.style.maxWidth='1100px';main.style.margin='24px auto';main.append(createLessonReview(ui,{view,teacher:true}));}else{const learning=createLearningViews(ui);await learning.practice(main,async()=>structuredClone(view),'review',false,false,{autoplay:false});}
</script></html>`;
createServer(async(req,res)=>{const path=new URL(req.url,'http://localhost').pathname;try{if(['/','/learn','/teach'].includes(path)){res.setHeader('content-type','text/html; charset=utf-8');return res.end(shell);}if(path==='/fixture'){res.setHeader('content-type','application/json');return res.end(JSON.stringify(view));}if(!/^\/[a-z-]+\.(css|js)$/.test(path)){res.writeHead(404);return res.end();}const data=await readFile(new URL('.'+path,root));res.setHeader('content-type',path.endsWith('.css')?'text/css':'text/javascript');res.end(data);}catch{res.writeHead(404);res.end();}}).listen(4193,'127.0.0.1',()=>console.log('QA: http://127.0.0.1:4193/learn'));
