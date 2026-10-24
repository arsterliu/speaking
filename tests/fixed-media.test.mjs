import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { course, fixed, fixedResponse, helpText, actionFor, initialState } from '../server/course.mjs';
import { createProvider } from '../server/providers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const mediaUrl = new URL('../server/fixed-media.mjs', import.meta.url);
const prepareUrl = new URL('../scripts/prepare-audio.mjs', import.meta.url);
const digest = value => createHash('sha256').update(value).digest('hex');

async function modules() {
  assert.ok(existsSync(mediaUrl), '固定音频收集和加载模块必须存在');
  assert.ok(existsSync(prepareUrl), '固定音频准备模块必须存在');
  return { ...await import(mediaUrl), ...await import(prepareUrl) };
}

function temporaryDirectory(context) {
  const parent = join(root, 'data', 'fixed-audio');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, '.test-'));
  context.after(() => {
    assert.equal(dirname(directory), parent);
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

function wave() {
  const bytes = Buffer.alloc(46);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(38, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(24000, 24);
  bytes.writeUInt32LE(48000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(2, 40);
  return bytes;
}

function windowsRunner(calls) {
  return (command, args, options) => {
    calls.push({ command, args, options });
    const manifestPath = args[args.indexOf('-ManifestPath') + 1];
    const job = JSON.parse(readFileSync(manifestPath, 'utf8'));
    for (const item of job.items) writeFileSync(join(dirname(manifestPath), item.file), wave());
    return { status: 0, stdout: '', stderr: '' };
  };
}

async function build(context) {
  const api = await modules();
  const directory = temporaryDirectory(context);
  const calls = [];
  await api.prepareAudio({ directory, spawnSyncImpl: windowsRunner(calls) });
  return { ...api, directory, calls, manifest: JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')) };
}

test('去重收集全部固定文本、每步帮助、实际机器人回答以及标明来源的演示正文', async () => {
  const { collectFixedTexts } = await modules();
  const entries = collectFixedTexts();
  const texts = new Set(entries.map(entry => entry.text));
  const expected = new Set([...Object.values(fixed), ...Object.values(course.instructions)]);
  for (const step of [...course.steps, 'done']) {
    for (const kind of ['instruction', 'keyword', 'starter', 'example']) expected.add(helpText(kind, { step }));
  }
  for (const type of ['ask_preference', 'invite_question', 'uncertain', 'out_of_scope', 'stop', 'safety', 'help']) {
    expected.add(fixedResponse({ type }));
  }
  for (const fruit of ['apples', 'bananas']) {
    for (const asked of [[], ['apples'], ['bananas']]) {
      const decision = actionFor({ intent: 'question', fruit }, { ...initialState(), step: 'ask', asked });
      expected.add(fixedResponse(decision.action));
    }
  }
  for (const text of ['Apples are nice! Do you like bananas too?', 'Okay! Do you like bananas too?']) {
    expected.add(text);
    assert.equal(entries.find(entry => entry.text === text)?.source, 'demo-synthetic');
  }
  assert.deepEqual(texts, expected);
  assert.equal(entries.length, texts.size);
  assert.ok(entries.every(entry => typeof entry.source === 'string' && entry.source.length > 0));
  assert.deepEqual(collectFixedTexts(), entries);
});

test('准备默认使用固定 PowerShell 文件及清单参数，不在命令中拼接文本', async context => {
  const { directory, calls, manifest, collectFixedTexts, loadFixedMedia } = await build(context);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command.toLowerCase(), 'powershell');
  assert.ok(calls[0].args.includes('-NoProfile'));
  assert.equal(calls[0].args[calls[0].args.indexOf('-File') + 1], fileURLToPath(new URL('../scripts/synthesize-windows.ps1', import.meta.url)));
  assert.equal(calls[0].args.includes('-Command'), false);
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.windowsHide, true);
  assert.ok(collectFixedTexts().every(entry => !calls[0].args.includes(entry.text)));
  assert.equal(manifest.reviewStatus, 'development-unreviewed');
  assert.equal(manifest.provider, 'windows');
  assert.equal(manifest.courseVersion, course.version);
  assert.equal(manifest.items.length, collectFixedTexts().length);
  const loaded = loadFixedMedia(directory);
  assert.ok(loaded instanceof Map);
  assert.equal(loaded.size, manifest.items.length);
  for (const item of manifest.items) {
    assert.equal(item.textHash, digest(item.text));
    assert.equal(item.audioHash, digest(readFileSync(join(directory, item.file))));
    assert.equal(item.courseVersion, course.version);
    assert.equal(item.reviewStatus, 'unreviewed');
    assert.deepEqual(loaded.get(item.text), { bytes: wave(), mimeType: 'audio/wav', reviewStatus: 'unreviewed', source: item.source });
  }
});

test('重复构建保留有效文件和清单，不重复合成', async context => {
  const { directory, manifest, prepareAudio } = await build(context);
  const before = readFileSync(join(directory, 'manifest.json'));
  const audioFile = join(directory, manifest.items[0].file);
  utimesSync(audioFile, new Date(1000), new Date(1000));
  const modified = statSync(audioFile).mtimeMs;
  const result = await prepareAudio({ directory, spawnSyncImpl: () => assert.fail('未变化的媒体不应再次合成') });
  assert.equal(result.generated, 0);
  assert.equal(result.reused, manifest.items.length);
  assert.deepEqual(readFileSync(join(directory, 'manifest.json')), before);
  assert.equal(statSync(audioFile).mtimeMs, modified);
});

test('文本改变不能沿用旧音频，课程版本改变必须重新生成', async context => {
  const { directory, manifest, prepareAudio, loadFixedMedia } = await build(context);
  const original = structuredClone(manifest.items[0]);
  manifest.items[0].text = 'Old wording from an earlier lesson.';
  manifest.items[0].textHash = digest(manifest.items[0].text);
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest));
  const calls = [];
  const changed = await prepareAudio({ directory, spawnSyncImpl: windowsRunner(calls) });
  assert.equal(changed.generated, 1);
  assert.equal(changed.reused, manifest.items.length - 1);
  assert.ok(loadFixedMedia(directory).has(original.text));
  const previous = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
  previous.courseVersion = 'fruit-v0-development';
  for (const item of previous.items) item.courseVersion = previous.courseVersion;
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify(previous));
  const updated = await prepareAudio({ directory, spawnSyncImpl: windowsRunner(calls) });
  assert.equal(updated.generated, manifest.items.length);
  assert.equal(updated.reused, 0);
});

test('没有目录时返回空 Map，但已有目录内缺失或损坏清单应显式失败', async context => {
  const { loadFixedMedia } = await modules();
  const directory = temporaryDirectory(context);
  assert.deepEqual(loadFixedMedia(join(directory, 'absent')), new Map());
  assert.throws(() => loadFixedMedia(directory));
  writeFileSync(join(directory, 'manifest.json'), '{');
  assert.throws(() => loadFixedMedia(directory));
});

test('拒绝被篡改的文本、哈希、版本、来源、审核状态以及重复项', async context => {
  const { directory, manifest, loadFixedMedia } = await build(context);
  const mutations = [
    value => { value.items[0].text += '!'; },
    value => { value.items[0].textHash = '0'.repeat(64); },
    value => { value.items[0].audioHash = '0'.repeat(64); },
    value => { value.items[0].courseVersion = 'old-course'; },
    value => { value.courseVersion = 'old-course'; },
    value => { value.items[0].source = 'reviewed-recording'; },
    value => { value.items[0].reviewStatus = 'reviewed'; },
    value => { value.reviewStatus = 'reviewed'; },
    value => { value.items.push(value.items[0]); },
    value => { value.items[0].text = 'Unlisted replacement'; value.items[0].textHash = digest(value.items[0].text); },
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(manifest);
    mutate(changed);
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(changed));
    assert.throws(() => loadFixedMedia(directory), /fixed|media|manifest|course|hash|source|review|duplicate|text/i);
  }
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(join(directory, manifest.items[0].file), Buffer.from('tampered audio'));
  assert.throws(() => loadFixedMedia(directory));
});

test('拒绝绝对路径、父目录跳转、Windows 路径与备用数据流', async context => {
  const { directory, manifest, loadFixedMedia } = await build(context);
  for (const file of ['../outside.wav', '..\\outside.wav', '/outside.wav', 'C:\\outside.wav', '//host/share/audio.wav', 'audio.wav:stream', '%2e%2e/outside.wav']) {
    const changed = structuredClone(manifest);
    changed.items[0].file = file;
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(changed));
    assert.throws(() => loadFixedMedia(directory), /path|file|outside|media/i);
  }
});

test('拒绝通过目录链接路径读取边界之外的媒体', async context => {
  const { directory, manifest, loadFixedMedia } = await build(context);
  const outside = temporaryDirectory(context);
  writeFileSync(join(outside, 'outside.wav'), wave());
  const link = join(directory, 'linked');
  symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(realpathSync(link), realpathSync(outside));
  manifest.items[0].file = 'linked/outside.wav';
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest));
  assert.throws(() => loadFixedMedia(directory));
});

test('拒绝媒体和清单文件名伪装的越界链接', async context => {
  for (const target of ['audio', 'manifest']) {
    const { directory, manifest, loadFixedMedia } = await build(context);
    const outside = temporaryDirectory(context);
    const file = join(directory, target === 'audio' ? manifest.items[0].file : 'manifest.json');
    rmSync(file);
    symlinkSync(outside, file, process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal(realpathSync(file), realpathSync(outside));
    assert.throws(() => loadFixedMedia(directory));
  }
});

test('丢失或损坏的已有音频不能被重复构建静默接受', async context => {
  for (const damage of ['missing', 'corrupt']) {
    const { directory, manifest, prepareAudio, loadFixedMedia } = await build(context);
    const file = join(directory, manifest.items[0].file);
    if (damage === 'missing') rmSync(file);
    else writeFileSync(file, Buffer.from('damaged'));
    assert.throws(() => loadFixedMedia(directory));
    await assert.rejects(prepareAudio({ directory, spawnSyncImpl: () => assert.fail('不得绕过损坏缓存校验') }));
  }
});

test('live 缺少百炼 key 时显式失败，即使已有 Windows 音频也不能静默复用', async context => {
  const { directory, prepareAudio } = await build(context);
  await assert.rejects(prepareAudio({ directory, provider: 'live', env: {} }), /DASHSCOPE_API_KEY|未配置|key/i);
});

test('live 调用真实 provider 的 synthesize 接口，并与 Windows 缓存分离', async context => {
  const { directory, manifest, prepareAudio, loadFixedMedia } = await build(context);
  const requests = [];
  const result = await prepareAudio({ directory, provider: 'live', env: { DASHSCOPE_API_KEY: 'test-only' }, providerFactory: options => {
    assert.equal(options.mode, 'live');
    return createProvider({ ...options, fetchImpl: async (url, init) => {
      if (init.method === 'POST') {
        requests.push(JSON.parse(init.body).input.text);
        return Response.json({ output: { audio: { url: 'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/test.wav' } } });
      }
      return new Response(wave());
    } });
  } });
  assert.equal(result.generated, manifest.items.length);
  assert.equal(result.reused, 0);
  assert.deepEqual(requests, manifest.items.map(item => item.spokenText));
  assert.equal(loadFixedMedia(directory).size, manifest.items.length);
  assert.equal(JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')).provider, 'live');
});

test('合成进程失败或产物不是 WAV 时失败，不写入可加载清单', async context => {
  const { prepareAudio, loadFixedMedia } = await modules();
  for (const spawnSyncImpl of [() => ({ status: 1, stderr: 'No suitable voice' }), () => ({ error: new Error('spawn failed') }), () => ({ status: 0 })]) {
    const directory = temporaryDirectory(context);
    await assert.rejects(prepareAudio({ directory, spawnSyncImpl }));
    assert.throws(() => loadFixedMedia(directory));
  }
  const directory = temporaryDirectory(context);
  await assert.rejects(prepareAudio({ directory, provider: 'live', env: { DASHSCOPE_API_KEY: 'test-only' }, providerFactory: () => ({ synthesize: async () => ({ bytes: Buffer.alloc(100), mimeType: 'audio/wav' }) }) }), /WAV|audio/i);
});

test('live 中途失败保留原有可加载的 Windows 清单和音频', async context => {
  const { directory, manifest, prepareAudio, loadFixedMedia } = await build(context);
  const before = readFileSync(join(directory, 'manifest.json'));
  let calls = 0;
  await assert.rejects(prepareAudio({ directory, provider: 'live', env: { DASHSCOPE_API_KEY: 'test-only' }, providerFactory: () => ({
    synthesize: async () => {
      calls += 1;
      if (calls === 2) throw new Error('Simulated network failure');
      return { bytes: wave(), mimeType: 'audio/wav' };
    },
  }) }), /Simulated network failure/);
  assert.equal(calls, 2);
  assert.deepEqual(readFileSync(join(directory, 'manifest.json')), before);
  assert.equal(loadFixedMedia(directory).size, manifest.items.length);
});

test('命令行拒绝未知参数和未配置的 live，退出码非零', async () => {
  await modules();
  for (const args of [['--provider', 'unknown'], ['--unknown'], ['--provider', 'live']]) {
    const result = spawnSync(process.execPath, [fileURLToPath(prepareUrl), ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, DASHSCOPE_API_KEY: '' }, windowsHide: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /provider|参数|DASHSCOPE_API_KEY|未配置/i);
  }
});
