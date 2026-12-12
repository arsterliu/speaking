const encoder=new TextEncoder();
function crc32(bytes){let c=0xffffffff;for(const b of bytes){c^=b;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;}
function header(size){const b=new Uint8Array(size);return{b,v:new DataView(b.buffer)};}
export function downloadDemo({name='四年级口语课',materials='index'}={}){
 const filename=encoder.encode('prototype-manifest.json'),data=encoder.encode(JSON.stringify({format:'speaking-ui-prototype-v1',name,materials,lessonCount:28,notice:'交互演示包，不含真实课程内容或图片'},null,2)),crc=crc32(data),a=header(30),b=header(46),c=header(22);
 a.v.setUint32(0,0x04034b50,true);a.v.setUint16(4,20,true);a.v.setUint32(14,crc,true);a.v.setUint32(18,data.length,true);a.v.setUint32(22,data.length,true);a.v.setUint16(26,filename.length,true);
 b.v.setUint32(0,0x02014b50,true);b.v.setUint16(4,20,true);b.v.setUint16(6,20,true);b.v.setUint32(16,crc,true);b.v.setUint32(20,data.length,true);b.v.setUint32(24,data.length,true);b.v.setUint16(28,filename.length,true);
 c.v.setUint32(0,0x06054b50,true);c.v.setUint16(8,1,true);c.v.setUint16(10,1,true);c.v.setUint32(12,46+filename.length,true);c.v.setUint32(16,30+filename.length+data.length,true);
 const url=URL.createObjectURL(new Blob([a.b,filename,data,b.b,filename,c.b],{type:'application/zip'})),link=document.createElement('a');link.href=url;link.download=(name.replace(/[\\/:*?"<>|]/g,'_')||'课程')+'.course.zip';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export async function readDemo(file){
 if(!file.name.toLowerCase().endsWith('.zip'))throw new Error('请选择 .zip 格式的课程包。');
 if(file.size>1024*1024)throw new Error('本原型只支持小型演示包。请使用本页示例，或先在“本机导出”下载演示包。');
 try{const buf=await file.arrayBuffer(),v=new DataView(buf);if(v.getUint32(0,true)!==0x04034b50||v.getUint16(8,true)!==0)throw new Error();const start=30+v.getUint16(26,true)+v.getUint16(28,true),size=v.getUint32(18,true),bytes=new Uint8Array(buf,start,size);if(crc32(bytes)!==v.getUint32(14,true))throw new Error();const data=JSON.parse(new TextDecoder().decode(bytes));if(data.format!=='speaking-ui-prototype-v1'||!['pages','index'].includes(data.materials))throw new Error();return data;}catch{throw new Error('这不是本原型的演示包。可使用“四年级课程示例”，或先在“本机导出”下载演示包。');}
}
