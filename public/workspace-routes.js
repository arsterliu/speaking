// Shared by the HTTP document handler and browser: paths identify pages;
// query parameters carry filters, selections and workflow context.
const areas=new Set(['/admin','/org','/teach']);
const views=new Set(['authoring','review','published','issues','materials','usage','models','speech','members','classes','students','teachers','profile','courses']);
const resources={curricula:'curriculum',lessons:'course',drafts:'draft',jobs:'job',plans:'batchPlan',batches:'batch',new:'batchStart'};
const selectors=Object.values(resources).concat('materialGroup');
const idPattern=/^[a-zA-Z0-9_-]{1,150}$/u;
export function workspaceRoute(input) {
  const url=new URL(input,'http://workspace.invalid'),parts=url.pathname.split('/').filter(Boolean),area='/'+parts[0];
  if(!areas.has(area))return null;
  const query=new URLSearchParams(url.search);
  if(parts.length===1)return {area,query,hash:url.hash,deep:false};
  const view=parts[1];if(!views.has(view))return null;
  query.set('view',view);
  if(view!=='authoring'){if(parts.length!==2)return null;return {area,query,hash:url.hash,deep:true};}
  if(parts.length===2){for(const key of selectors)query.delete(key);return {area,query,hash:url.hash,deep:true};}
  const key=resources[parts[2]],id=parts[3];
  if(!key||!idPattern.test(id??'')||parts.length>5)return null;
  // A path's resource wins over conflicting query selectors.
  const batchContext=query.get('batch');for(const name of selectors)query.delete(name);
  if(batchContext&&['draft','job'].includes(key))query.set('batch',batchContext);
  query.set(key,id);
  const detail=parts[4];
  if(detail){
    if(detail==='help')query.set('help','1');
    else if(['checks','production'].includes(detail)&&['course','draft','job'].includes(key))query.set('details',detail);
    else if(detail==='production'&&key==='curriculum')query.set('section','production');
    else return null;
  }
  return {area,query,hash:url.hash,deep:true};
}
export function canonicalWorkspaceHref(input) {
  if(typeof input!=='string'||!input.startsWith('/')||input.startsWith('//')||input.includes('\\'))return input;
  let route;try{route=workspaceRoute(input);}catch{return input;}
  if(!route)return input;
  const {area,query,hash}=route,view=query.get('view');if(!views.has(view))return input;
  let path=`${area}/${view}`;query.delete('view');
  if(view==='authoring'){
    let key;
    if(query.get('section')==='production'&&(query.has('curriculum')||query.has('materialGroup')))key=query.has('curriculum')?'curriculum':'materialGroup';
    else if(query.has('batchStart'))key='batchStart';
    else if(query.has('batchPlan'))key='batchPlan';
    else if(query.has('batch')&&!query.has('draft')&&!query.has('job'))key='batch';
    else key=['course','draft','job','curriculum','materialGroup'].find(k=>query.has(k));
    if(key){
      const id=query.get(key);if(!idPattern.test(id??''))return input;
      const segment=key==='materialGroup'?'curricula':Object.keys(resources).find(k=>resources[k]===key);
      path+=`/${segment}/${id}`;query.delete(key);
      if(query.get('help')==='1'){path+='/help';query.delete('help');}
      else if(query.get('section')==='production'&&['curriculum','materialGroup'].includes(key)){path+='/production';query.delete('section');}
      else if(['checks','production'].includes(query.get('details'))&&['course','draft','job'].includes(key)){path+='/'+query.get('details');query.delete('details');}
    }
  }
  return path+(query.size?'?'+query:'')+hash;
}
// Existing view modules keep their business/permission dispatch while the real
// browser address uses canonical paths. This adapter is the only translation.
export const workspaceLocation=new Proxy({}, {
  get(_,key){
    const actual=globalThis.location;if(!actual)return undefined;
    const route=workspaceRoute(actual.pathname+(actual.search??'')+(actual.hash??''));
    if(key==='pathname')return route?.area??actual.pathname;
    if(key==='search')return route?.deep?(route.query.size?'?'+route.query:''):actual.search;
    if(['assign','replace'].includes(key))return href=>actual[key](canonicalWorkspaceHref(href));
    const value=actual[key];return typeof value==='function'?value.bind(actual):value;
  }
});
export function replaceWorkspaceState(state,title,href){
  const history=globalThis.history??globalThis.window?.history;
  history?.replaceState(state,title,canonicalWorkspaceHref(href));
}
