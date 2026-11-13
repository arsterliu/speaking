// Small DOM boundary for production view tests. This models node movement and
// the selectors used by the views; rendered layout is verified in a browser.
export class ViewNode {
  constructor(tag,attrs={},...children){
    this.tagName=tag.toUpperCase();this.attrs={...attrs};this.dataset={};this.children=[];this.listeners={};
    this.hidden=false;this.disabled=false;this.open=false;this.checked=false;
    Object.assign(this,attrs);
    for(const key of ['hidden','disabled','open','checked','required'])if(Object.hasOwn(attrs,key))this[key]=true;
    this.classList={add:(...names)=>{this.class=[...new Set([...(this.class??'').split(' ').filter(Boolean),...names])].join(' ');},contains:name=>(this.class??'').split(' ').includes(name),toggle:(name,on)=>{const enabled=on??!this.classList.contains(name);this.class=(this.class??'').split(' ').filter(n=>n&&n!==name).concat(enabled?[name]:[]).join(' ');return enabled;}};
    this.append(...children);
  }
  append(...nodes){for(const node of nodes.flat(Infinity).filter(n=>n!=null&&n!==false)){if(node instanceof ViewNode){node.remove();node.parent=this;}this.children.push(node);}}
  prepend(...nodes){const previous=[...this.children];this.replaceChildren(...nodes,...previous);}
  replaceChildren(...nodes){for(const child of this.children)if(child instanceof ViewNode)child.parent=null;this.children=[];this.append(...nodes);}
  insertBefore(node,before){if(before==null)return this.append(node);if(node instanceof ViewNode){node.remove();node.parent=this;}this.children.splice(this.children.indexOf(before),0,node);}
  after(...nodes){if(!this.parent)return;const parent=this.parent,index=parent.children.indexOf(this);for(const node of nodes)if(node instanceof ViewNode)node.remove();parent.children.splice(index+1,0,...nodes);for(const node of nodes)if(node instanceof ViewNode)node.parent=parent;}
  replaceWith(...nodes){this.after(...nodes);this.remove();}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);this.parent=null;}
  contains(node){return walkView(this).includes(node);}
  get isConnected(){return this.tagName==='MAIN'||Boolean(this.parent?.isConnected);}
  get textContent(){return this.children.map(n=>n instanceof ViewNode?n.textContent:String(n)).join(' ');}
  set textContent(value){this.replaceChildren(String(value??''));}
  get value(){return this._value??(this.tagName==='SELECT'?this.options.find(o=>o.selected)?.value??this.options[0]?.value??'':this.tagName==='TEXTAREA'?this.textContent:'');}
  set value(value){this._value=String(value??'');}
  setAttribute(key,value){this.attrs[key]=String(value);if(key.startsWith('data-'))this.dataset[key.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=String(value);else if(['hidden','disabled','open','checked','required'].includes(key))this[key]=true;else this[key]=String(value);}
  getAttribute(key){if(key==='class')return this.class??null;if(key==='id')return this.id??null;return this.attrs[key]??null;}
  removeAttribute(key){delete this.attrs[key];if(['hidden','disabled','open','checked','required'].includes(key))this[key]=false;else delete this[key];}
  addEventListener(name,fn){const previous=this.listeners[name];this.listeners[name]=event=>{previous?.(event);return fn(event);};}
  dispatchEvent(event){this.listeners[event.type]?.(event);return true;}
  click(){if(this.disabled)return;const event={target:this,currentTarget:this,preventDefault(){}};this.listeners.click?.(event);if(this.tagName==='SUMMARY'&&this.parent?.tagName==='DETAILS')this.parent.open=!this.parent.open;return (this.onclick??this.work)?.(event);}
  focus(){document.activeElement=this;}
  setSelectionRange(start,end,direction='none'){this.selectionStart=start;this.selectionEnd=end;this.selectionDirection=direction;}
  showModal(){this.open=true;}
  close(){this.open=false;this.listeners.close?.({target:this});}
  scrollIntoView(){}
  getClientRects(){return this.hidden||this.parent?.getClientRects().length===0?[]:[{}];}
  get options(){return walkView(this).filter(n=>n!==this&&n.tagName==='OPTION');}
  get elements(){return Object.fromEntries(walkView(this).filter(n=>n.name).map(n=>[n.name,n]));}
  get lastChild(){return this.children.at(-1);}
  get lastElementChild(){return this.children.filter(n=>n instanceof ViewNode).at(-1);}
  querySelectorAll(selector){return walkView(this).slice(1).filter(n=>matchesView(n,selector,this));}
  querySelector(selector){return this.querySelectorAll(selector)[0]??null;}
  matches(selector){return matchesView(this,selector,this.parent);}
  closest(selector){return this.matches(selector)?this:this.parent?.closest(selector)??null;}
}
export function walkView(node){return node instanceof ViewNode?[node,...node.children.flatMap(walkView)]:[];}
function matchesView(node,selector,scope){
  return selector.split(',').some(raw=>{
    const part=raw.trim().replace(/\s*>\s*/g,'>');
    if(part.startsWith(':scope>'))return node.parent===scope&&matchesView(node,part.slice(7),scope);
    const split=part.lastIndexOf('>');
    if(split>=0)return matchesView(node,part.slice(split+1),scope)&&!!node.parent&&matchesView(node.parent,part.slice(0,split),scope);
    const words=part.split(/\s+(?![^\[]*\])/);if(words.length>1){const leaf=words.pop();if(!matchesView(node,leaf,scope))return false;let parent=node.parent;while(parent){if(matchesView(parent,words.join(' '),scope))return true;parent=parent.parent;}return false;}
    if(part===':disabled')return node.disabled;
    const withoutNot=part.replace(/:not\(([^)]+)\)/g,(_,inner)=>matchesView(node,inner,scope)?'!':'');if(withoutNot.includes('!'))return false;
    const tag=/^[a-z][a-z0-9-]*/iu.exec(withoutNot)?.[0];if(tag&&node.tagName!==tag.toUpperCase())return false;
    const id=/#([\w-]+)/u.exec(withoutNot)?.[1];if(id&&node.id!==id)return false;
    for(const [,name] of withoutNot.matchAll(/\.([\w-]+)/g))if(!node.classList.contains(name))return false;
    for(const [,name,rawValue] of withoutNot.matchAll(/\[([\w-]+)(?:=([^\]]+))?\]/g)){
      const value=name.startsWith('data-')?node.dataset[name.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]:node[name]??node.attrs[name];
      if(value===undefined||value===null||value===false)return false;
      if(rawValue!==undefined&&String(value)!==rawValue.replace(/^["']|["']$/g,''))return false;
    }return true;
  });
}
