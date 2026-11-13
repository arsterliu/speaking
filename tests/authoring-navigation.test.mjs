import {canonicalWorkspaceHref} from '../public/workspace-routes.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {safeAuthoringReturn,withAuthoringReturn,createAuthoringNavigation} from '../public/authoring-navigation.js';

test('返回地址只能指向相同管理区域的课程制作页，拒绝外站及其他身份入口',()=>{
  const target='/admin?view=authoring&course=c&step=content&scene=s&activity=a';
  assert.equal(safeAuthoringReturn(target,'/admin'),canonicalWorkspaceHref(target));
  for(const bad of ['https://evil.test','//evil.test','/\\evil.test','/org?view=authoring&course=c','/admin?view=materials','/admin?view=authoring'])assert.equal(safeAuthoringReturn(bad,'/admin'),null);
  assert.equal(new URL(withAuthoringReturn('/admin?view=authoring&curriculum=x&section=production',target,'/admin'),'http://local').searchParams.get('returnTo'),canonicalWorkspaceHref(target));
});

test('制作位置写入可重开的 URL，刷新恢复活动，滚动缓存按账号和修订隔离',t=>{
  const keys=['location','history','window','sessionStorage','scrollY','scrollTo','requestAnimationFrame'];
  const before=new Map(keys.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  t.after(()=>{for(const [k,d]of before)if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];});
  const listeners=new Map(),storage=new Map(),writes=[];let scrolled;
  globalThis.location={pathname:'/admin',search:'?view=authoring&course=c',hash:''};
  globalThis.history={state:{existing:true},replaceState(state,_,href){writes.push({state,href});const u=new URL(href,'http://local');location.search=u.search;location.pathname=u.pathname;location.hash=u.hash;}};
  globalThis.window={addEventListener:(type,fn)=>listeners.set(type,fn),removeEventListener:(type,fn)=>{if(listeners.get(type)===fn)listeners.delete(type);}};
  globalThis.sessionStorage={getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)};
  globalThis.scrollY=420;globalThis.scrollTo=(_,y)=>{scrolled=y;};globalThis.requestAnimationFrame=fn=>fn();
  let nav=createAuthoringNavigation({key:'c',actor:'author',revision:4});
  nav.save({step:'content',scene:'s',activity:'a'});assert.equal(nav.read().activity,'a');assert.equal(nav.read().step,0);
  nav.close();assert.equal(listeners.size,0);
  nav=createAuthoringNavigation({key:'c',actor:'author',revision:4});nav.restoreScroll();assert.equal(scrolled,420);nav.close();
  scrolled=undefined;nav=createAuthoringNavigation({key:'c',actor:'other',revision:4});nav.restoreScroll();assert.equal(scrolled,undefined);nav.close();
  nav=createAuthoringNavigation({key:'c',actor:'author',revision:5});nav.restoreScroll();assert.equal(scrolled,undefined);nav.close();
  assert.deepEqual(writes[0].state,{existing:true});
});
