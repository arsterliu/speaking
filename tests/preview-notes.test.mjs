import test from 'node:test';
import assert from 'node:assert/strict';
import {createPreviewNotes} from '../public/preview-notes.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';
const el=(...a)=>new ViewNode(...a),ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s),form:(s,children,work)=>el('form',{work},...children,el('button',{},s))};
function documentFixture(t){const previous=globalThis.document;globalThis.document={};t.after(()=>{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;});}
test('问题带原文与角色保存，编辑替换原记录，取消面板保留未保存的输入',async t=>{
  documentFixture(t);
  const state={records:[],draft:''},writes=[];let snapshots=0;
  const notes=createPreviewNotes(ui,{state,onCommit:(old,next)=>writes.push({old,next}),onClose(){},onDraft:()=>snapshots++});
  notes.open({activity:'做客',quote:'Nice to meet you!',speaker:'妈妈',stage:'认识家人'});
  const input=notes.root.querySelector('textarea');input.value='请给学生留出回答时间';input.dispatchEvent({type:'input'});
  assert.equal(state.draft,input.value);assert.ok(snapshots>0);
  await notes.root.querySelector('form').work({previewNote:state.draft});
  assert.equal(state.records.length,1);assert.match(writes[0].next,/做客.*认识家人.*\n人物：妈妈.*\n台词：Nice to meet you!.*\n建议：请给学生留出回答时间/s);
  await walkView(notes.root).find(n=>n.tagName==='BUTTON'&&n.textContent==='编辑记录').click();
  await notes.root.querySelector('form').work({previewNote:'修改这个建议'});
  assert.equal(state.records.length,1);assert.equal(writes[1].old,writes[0].next);assert.equal(state.records[0].comment,'修改这个建议');
});
test('写入待提交意见失败时保留问题草稿，不显示保存成功',async t=>{
  documentFixture(t);
  const state={records:[],draft:'待保存的问题'},notes=createPreviewNotes(ui,{state,onCommit:()=>{throw Error('意见长度超限');},onClose(){}});
  notes.open();await assert.rejects(notes.root.querySelector('form').work({previewNote:state.draft}),/长度超限/);
  assert.equal(state.records.length,0);assert.equal(state.draft,'待保存的问题');assert.doesNotMatch(notes.root.textContent,/已记入待提交/);
});
