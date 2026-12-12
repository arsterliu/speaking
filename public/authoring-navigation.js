import {workspacePage,canonicalWorkspaceHref,workspaceRoute,replaceWorkspaceState} from './workspace-routes.js';
// UI locations only. Permissions and course revisions remain server-owned.
export const authoringSteps=['content','media','preview','review'];
export function safeAuthoringReturn(value,pathname) {
  if(typeof value!=='string'||!value.startsWith('/')||value.startsWith('//')||value.includes('\\'))return null;
  try {
    const url=new URL(value,'http://local.invalid');
    const route=workspaceRoute(url);
    if(url.origin!=='http://local.invalid'||route?.area!==pathname||route.query.get('view')!=='authoring'||!(route.query.get('course')||route.query.get('draft')))return null;
    url.searchParams.delete('returnTo');
    return canonicalWorkspaceHref(url.pathname+url.search+url.hash);
  }catch{return null;}
}
export function withAuthoringReturn(target,source,pathname) {
  const back=safeAuthoringReturn(source,pathname);
  if(!back)return target;
  const url=new URL(target,'http://local.invalid');url.searchParams.set('returnTo',back);
  return canonicalWorkspaceHref(url.pathname+url.search+url.hash);
}
export function createAuthoringNavigation({key,actor,revision,onLocation}={}) {
  const storageKey=actor?`speaking-authoring-position:${actor}:${key}:${revision??''}`:null;
  let closed=false,restored=false,scrollTimer;
  const read=()=>{const q=new URLSearchParams(workspacePage().query);return {step:authoringSteps.indexOf(q.get('step')),scene:q.get('scene'),activity:q.get('activity')};};
  const current=()=>canonicalWorkspaceHref(workspacePage().area+('?'+workspacePage().query.toString())+(location.hash??''));
  const saveScroll=()=>{if(closed||!storageKey)return;try{sessionStorage.setItem(storageKey,JSON.stringify({url:current(),y:globalThis.scrollY??0}));}catch{}};
  const save=state=>{
    if(closed)return;
    const q=new URLSearchParams(workspacePage().query);
    for(const [name,value]of Object.entries(state))value==null?q.delete(name):q.set(name,String(value));
    const url=`${workspacePage().area}?${q}${location.hash??''}`;
    // Changing the selected tab updates this page's location, not a new page visit.
    if(url!==current())replaceWorkspaceState(globalThis.history?.state??null,'',url);
    onLocation?.(url);
  };
  const restoreScroll=()=>{
    if(restored||!storageKey)return;restored=true;
    try{const saved=JSON.parse(sessionStorage.getItem(storageKey));if(saved?.url===current()&&Number.isFinite(saved.y)&&saved.y>=0)globalThis.requestAnimationFrame?.(()=>{if(!closed)globalThis.scrollTo?.(0,saved.y);});}catch{}
  };
  const onScroll=()=>{if(closed||!storageKey||scrollTimer)return;scrollTimer=setTimeout(()=>{scrollTimer=null;saveScroll();},150);};
  globalThis.window?.addEventListener('pagehide',saveScroll);
  globalThis.window?.addEventListener('scroll',onScroll,{passive:true});
  return {read,save,restoreScroll,close(){clearTimeout(scrollTimer);saveScroll();closed=true;globalThis.window?.removeEventListener?.('pagehide',saveScroll);globalThis.window?.removeEventListener?.('scroll',onScroll);}};
}
