import {crc32} from 'node:zlib';
import {createHash} from 'node:crypto';
import {requireValue} from './errors.mjs';

export const packageLimit=160*1024*1024;
export const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
export const check=(ok,message='课程包损坏或格式不兼容，请重新导出。')=>requireValue(ok,'COURSE_PACKAGE_INVALID',message);
const maxEntries=2048;
const validName=name=>/^(?:manifest\.json|lessons\/[0-9a-f-]{36}\.json|assets\/[0-9a-f]{64}\.(?:png|webp))$/u.test(name);

// ZIP STORE only. Fixed ASCII names, timestamps and flags. Never extract paths to disk.
export function archive(files){
  const local=[],directory=[];
  let offset=0;
  check(files.size<=maxEntries);
  for(const [name,bytes] of files){
    check(validName(name)&&bytes.length>0);
    const header=Buffer.alloc(30+name.length);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20,4);
    header.writeUInt16LE(33,12);
    header.writeUInt32LE(crc32(bytes),14);
    header.writeUInt32LE(bytes.length,18);
    header.writeUInt32LE(bytes.length,22);
    header.writeUInt16LE(name.length,26);
    header.write(name,30);
    const entry=Buffer.alloc(46+name.length);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20,4);
    header.copy(entry,6,4,30);
    entry.writeUInt32LE(offset,42);
    entry.write(name,46);
    local.push(header,bytes);
    directory.push(entry);
    offset+=header.length+bytes.length;
  }
  const end=Buffer.alloc(22),index=Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size,8);
  end.writeUInt16LE(files.size,10);
  end.writeUInt32LE(index.length,12);
  end.writeUInt32LE(offset,16);
  check(offset+index.length+22<=packageLimit,'课程包超过 160 MB，请改用教材索引。');
  return Buffer.concat([...local,index,end]);
}

export function unpack(bytes){
  check(Buffer.isBuffer(bytes)&&bytes.length<=packageLimit);
  const files=new Map();
  let pos=0;
  while(pos+30<=bytes.length&&bytes.readUInt32LE(pos)===0x04034b50){
    const start=pos+30+bytes.readUInt16LE(pos+26),end=start+bytes.readUInt32LE(pos+18);
    check(start-pos<=128&&end<=bytes.length&&files.size<maxEntries);
    const name=bytes.toString('utf8',pos+30,start);
    check(validName(name)&&!files.has(name));
    files.set(name,bytes.subarray(start,end));
    pos=end;
  }
  // Rebuild the canonical directory and headers to verify offsets, CRCs, sizes,
  // duplicate entries, unsupported compression and any trailing data.
  check(files.has('manifest.json')&&archive(files).equals(bytes));
  return files;
}
export function take(files,name){
  const bytes=files.get(name);
  check(bytes,'课程包缺少文件 '+name);
  files.delete(name);
  if(!name.endsWith('.json')){
    check(name===`assets/${digest(bytes)}.${name.split('.').pop()}`,'资源摘要不匹配 '+name);
    return bytes;
  }
  check(bytes.length<=4*1024*1024);
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch{check(false,'无法读取 '+name);}
}
