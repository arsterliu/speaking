import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {promisify} from 'node:util';

const execute = promisify(execFile);

// Only the loopback handoff address goes into Playwright's transient file.
// Never forward service credentials, database settings or real browser state.
export async function openPracticeBrowser(directory, after) {
  const session = 'practice-' + randomUUID().slice(0,8);
  const npm = process.env.npm_execpath ?? join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(systemroot|windir|path|pathext|temp|tmp|appdata|localappdata|userprofile|comspec|programfiles|programfiles\(x86\)|npm_config_cache)$/i.test(key)));
  const run = async (...args)=>{
    const {stdout} = await execute(process.execPath,[npm,'exec','--offline','--yes','--package=@playwright/cli','--',
      'playwright-cli','-s='+session,...args],{cwd:directory,windowsHide:true,env,timeout:args[0]==='run-code'?210000:30000});
    if (stdout.includes('### Error')) throw new Error('Playwright 执行失败');
    return stdout;
  };
  const code = await readFile(new URL('../tests/practice-latency.browser.js',import.meta.url),'utf8');
  await writeFile(join(directory,'browser.json'),JSON.stringify({browser:{
    browserName:'chromium', launchOptions:{channel:'chrome',headless:true,
      args:['--autoplay-policy=no-user-gesture-required','--use-fake-device-for-media-stream']},
    contextOptions:{viewport:{width:390,height:844}}
  }}));
  after(()=>run('close'));
  await run('open','about:blank','--config=browser.json');
  return async handoff=>{
    await writeFile(join(directory,'round.js'),code.replace('__HANDOFF__',handoff));
    const output = await run('run-code','--filename=round.js');
    const result = output.split('### Result')[1]?.split('###')[0];
    if (!result) throw new Error('没有浏览器测量数据');
    return JSON.parse(result);
  };
}
