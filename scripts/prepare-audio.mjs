import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { course } from '../server/course.mjs';
import { createProvider, loadConfig } from '../server/providers.mjs';
import { collectFixedTexts, fixedMediaHash, readFixedManifest, readFixedMediaItem, validateFixedAudio } from '../server/fixed-media.mjs';
import { createCourses } from '../server/courses.mjs';
import { summarizeCosts } from '../server/costs.mjs';

const defaultDirectory = fileURLToPath(new URL('../data/fixed-audio/', import.meta.url));
const windowsScript = fileURLToPath(new URL('./synthesize-windows.ps1', import.meta.url));

export async function prepareAudio({ directory = defaultDirectory, provider = 'windows', env = process.env,
  spawnSyncImpl = spawnSync, providerFactory = createProvider, curriculum = course, maxCharacters = Infinity, dryRun = false } = {}) {
  if (!['windows', 'live'].includes(provider)) throw new Error('无效 provider：仅支持 windows 或 live。');
  const config = loadConfig(env);
  mkdirSync(directory, { recursive: true });
  const root = realpathSync(directory);
  const manifestFile = join(root, 'manifest.json');
  const previous = existsSync(manifestFile) ? readFixedManifest(root, { allowStaleVersion: true, curriculum }) : null;
  const reusable = previous?.provider === provider && previous.courseVersion === curriculum.version
    && (provider !== 'live' || !previous.voice || previous.voice === config.ttsVoice && previous.model === config.ttsModel)
    ? new Map(previous.items.map(item => [item.textHash, item])) : new Map();
  const items = [];
  const pending = [];
  for (const entry of collectFixedTexts(curriculum)) {
    const textHash = fixedMediaHash(entry.text);
    const cached = reusable.get(textHash);
    if (cached && (cached.spokenText ?? cached.text) === entry.spokenText) {
      readFixedMediaItem(root, cached, curriculum);
      items.push(cached);
    } else {
      const item = { ...entry, textHash, courseId:curriculum.id, courseVersion: curriculum.version, reviewStatus: 'unreviewed' };
      items.push(item);
      pending.push(item);
    }
  }
  const pendingCharacters=pending.reduce((total,item)=>total+[...item.spokenText].length,0);
  const weightedCharacters=pending.reduce((total,item)=>total+[...item.spokenText].reduce((count,character)=>count+(/\p{Script=Han}/u.test(character) ? 2 : 1),0),0);
  const budgetReserveCharacters=weightedCharacters*2;
  const result = { directory: root, provider, generated: pending.length, reused: items.length - pending.length, total: items.length,
    pendingCharacters, weightedCharacters, budgetReserveCharacters,
    estimatedCny:provider === 'live' && config.ttsModel === 'qwen3-tts-flash' && new URL(config.ttsUrl).hostname === 'dashscope.aliyuncs.com' ? Number((budgetReserveCharacters*0.00008).toFixed(8)) : null,
    estimateBasis:'weighted-count-with-2x-normalization-reserve-not-guaranteed-billing',dryRun };
  if(dryRun) return result;
  if(provider === 'live' && (!Number.isFinite(maxCharacters) && maxCharacters !== Infinity || maxCharacters < 0 || budgetReserveCharacters > maxCharacters)) throw new Error(`新增输入 ${pendingCharacters} 字符，计费预留 ${budgetReserveCharacters} 超过字符上限 ${maxCharacters}；未发起语音请求。`);
  if(provider === 'live' && Number.isFinite(maxCharacters) && (config.ttsModel !== 'qwen3-tts-flash' || new URL(config.ttsUrl).hostname !== 'dashscope.aliyuncs.com')) throw new Error('有限费用制作只支持已核查的北京 qwen3-tts-flash，未发起请求。');
  if (provider === 'live' && !config.speechKey.trim()) throw new Error('live 语音未配置：请设置 DASHSCOPE_API_KEY。');
  if (!pending.length && previous?.items.length === items.length) return result;
  const productionPath=join(root,'production.json');
  const production=existsSync(productionPath) ? JSON.parse(readFileSync(productionPath,'utf8')) : {reports:[]};
  const report={id:crypto.randomUUID(),courseId:curriculum.id,courseVersion:curriculum.version,provider,startedAt:new Date().toISOString(),pendingCharacters,weightedCharacters,budgetReserveCharacters,maxCharacters:Number.isFinite(maxCharacters) ? maxCharacters : null,ok:false,usage:[]};
  let live=null;
  const stage = mkdtempSync(join(root, '.prepare-'));
  try {
    if (provider === 'windows' && pending.length) {
      const manifestPath = join(stage, 'synthesis.json');
      writeFileSync(manifestPath, JSON.stringify({ items: pending.map(item => ({ text: item.spokenText, file: `${item.textHash}.wav`, language: /\p{Script=Han}/u.test(item.spokenText) ? 'zh-CN' : 'en-US' })) }), 'utf8');
      const child = spawnSyncImpl('powershell', ['-NoProfile', '-NonInteractive', '-File', windowsScript, '-ManifestPath', manifestPath], {
        shell: false, windowsHide: true, encoding: 'utf8', timeout: 10 * 60 * 1000, maxBuffer: 1024 * 1024,
      });
      if (child.error) throw new Error('Windows fixed audio synthesis could not start.', { cause: child.error });
      if (child.status !== 0) throw new Error(`Windows fixed audio synthesis failed: ${child.stderr?.trim() || child.signal || child.status}`);
    }
    live = provider === 'live' && pending.length ? providerFactory({ mode: 'live', config }) : null;
    for (const item of pending) {
      const stagedFile = join(stage, `${item.textHash}.wav`);
      if (live) {
        const audio = await live.synthesize({ text: item.spokenText });
        if(Number.isFinite(maxCharacters)) {
          const entries=live.usage ?? [];
          if(entries.some(entry=>!Number.isSafeInteger(entry.usage?.characters) || entry.usage.characters < 0)) throw new Error('供应商未返回可核对计费字符，已停止后续请求。');
          const billedCharacters=entries.reduce((total,entry)=>total+entry.usage.characters,0);
          if(billedCharacters > maxCharacters) throw new Error('供应商实际计费字符超出预算，已停止后续请求；请核对账单。');
        }
        if (audio?.mimeType !== 'audio/wav') throw new Error('Invalid fixed audio: live provider must return WAV.');
        writeFileSync(stagedFile, validateFixedAudio(audio.bytes), { flag: 'wx' });
      }
      const bytes = validateFixedAudio(readFileSync(stagedFile));
      item.audioHash = fixedMediaHash(bytes);
      item.file = `${item.textHash}-${item.audioHash}.wav`;
    }
    for (const item of pending) {
      const destination = join(root, item.file);
      if (existsSync(destination)) readFixedMediaItem(root, item, curriculum);
      else renameSync(join(stage, `${item.textHash}.wav`), destination);
    }
    const manifest = { schemaVersion: 1, courseId:curriculum.id, courseVersion: curriculum.version, provider, voice:provider === 'live' ? config.ttsVoice : null,
      model:provider === 'live' ? config.ttsModel : null, reviewStatus: 'development-unreviewed', items };
    const stagedManifest = join(stage, 'manifest.json');
    writeFileSync(stagedManifest, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
    renameSync(stagedManifest, manifestFile);
    report.ok=true;
    return result;
  } finally {
    report.finishedAt=new Date().toISOString();
    report.usage=live?.usage ?? [];
    report.costs=summarizeCosts(report.usage,{scope:'fixed-audio-production'});
    if(provider === 'windows') report.costs={scope:'fixed-audio-production',status:'local-windows-no-bailian-calls',estimatedCny:0,actualBilledCny:null};
    production.reports.push(report);
    const temporaryReport=join(root,`production-${report.id}.tmp`);
    writeFileSync(temporaryReport,JSON.stringify(production,null,2),{flag:'wx'});
    renameSync(temporaryReport,productionPath);
    if (dirname(stage) === root && realpathSync(stage) === stage) rmSync(stage, { recursive: true, force: true });
  }
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log('用法：node scripts/prepare-audio.mjs [--provider windows|live] [--course fruit-picnic|surprise-party-draft] [--dry-run] [--max-characters 1000]\n教材 live 默认最多新增 1000 字符，全部未试听。');
    return;
  }
  const options={provider:'windows',courseId:course.id,dryRun:false};
  const seen=new Set();
  for(let index=0;index<args.length;index++) {
    const flag=args[index];
    if(seen.has(flag)) throw new Error('参数重复。');
    seen.add(flag);
    if(flag === '--dry-run') {options.dryRun=true;continue;}
    if(!['--provider','--course','--max-characters'].includes(flag) || !args[index+1]) throw new Error('参数无效。');
    const value=args[++index];
    if(flag === '--provider') options.provider=value;
    if(flag === '--course') options.courseId=value;
    if(flag === '--max-characters') {if(!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('字符上限必须是安全范围内的非负整数。');options.maxCharacters=Number(value);}
  }
  const selected=createCourses().get(options.courseId);
  if(!selected) throw new Error('本机课程不可用。');
  const directory=selected.course.id === course.id ? defaultDirectory : fileURLToPath(new URL(`../data/fixed-audio-${selected.course.id}/`,import.meta.url));
  const result = await prepareAudio({ provider:options.provider,curriculum:selected.course,directory,dryRun:options.dryRun,
    maxCharacters:options.maxCharacters ?? (selected.course.id === course.id ? Infinity : 1000) });
  console.log(JSON.stringify(result,null,2));
  console.log('状态：development / unreviewed，尚未人工试听。');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
