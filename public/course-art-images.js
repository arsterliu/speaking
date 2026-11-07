export function createArtImages({el}){
  const cache=new Map();
  function picture(asset,load,{name='',background=false}={}){
    if(!asset&&background)return null;
    const fallback=el('span',{class:'art-placeholder','aria-hidden':'true'},background?'':name.slice(0,1)||'人');
    const img=el('img',{alt:background?'课程场景插画':`${name}头像`,loading:'lazy',hidden:''});
    const host=el('span',{class:background?'art-background':'art-avatar'},fallback,img);
    if(asset){
      const key=`${asset.id}`;
      if(!cache.has(key))cache.set(key,Promise.resolve().then(()=>load(asset.id)).then(blob=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('图片读取失败'));reader.readAsDataURL(blob);})).catch(()=>{cache.delete(key);return null;}));
      void cache.get(key).then(src=>{if(src){img.src=src;img.hidden=false;fallback.hidden=true;}});
    }
    return host;
  }
  return{picture,clear:()=>cache.clear()};
}
