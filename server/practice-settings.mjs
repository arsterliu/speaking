import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fault, requireValue } from './errors.mjs';

export const defaultPracticeSettings = Object.freeze({ provider: 'live', mode: 'dynamic', partyCourseId: 'surprise-party-oral-v1', consent: false, classroomReviewed: false, classroomConsent: false });
export const partyCourseIds = Object.freeze(['surprise-party-oral-v1']);

export function validatePracticeSettings(value) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value)
    && [4, 6].includes(Object.keys(value).length) && Object.keys(value).every(key => Object.hasOwn(defaultPracticeSettings, key))
    && value.provider === 'live' && value.mode === 'dynamic'
    && partyCourseIds.includes(value.partyCourseId) && typeof value.consent === 'boolean'
    && (Object.keys(value).length === 4 || typeof value.classroomReviewed === 'boolean' && typeof value.classroomConsent === 'boolean'),
  'INVALID_PRACTICE_SETTINGS', '练习设置无效，请重新检查服务与课堂准备确认。');
  return { ...defaultPracticeSettings, ...value };
}

function restoreSettings(value) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value)
    && [4, 6].includes(Object.keys(value).length) && Object.keys(value).every(key => Object.hasOwn(defaultPracticeSettings, key))
    && ['demo', 'live'].includes(value.provider) && ['fixed', 'dynamic'].includes(value.mode)
    && ['surprise-party-oral-v1', 'surprise-party-draft'].includes(value.partyCourseId) && typeof value.consent === 'boolean'
    && (Object.keys(value).length === 4 || typeof value.classroomReviewed === 'boolean' && typeof value.classroomConsent === 'boolean'),
  'PRACTICE_SETTINGS_INVALID', '本机练习设置文件无效。');
  return { ...defaultPracticeSettings, consent: value.provider === 'live' && value.consent,
    classroomReviewed: value.partyCourseId === defaultPracticeSettings.partyCourseId && value.classroomReviewed === true,
    classroomConsent: value.provider === 'live' && value.classroomConsent === true };
}

export function requireClassroomPractice(settings, config) {
  requireLivePractice(settings, config);
  requireValue(settings.classroomReviewed === true && settings.classroomConsent === true,
    'CLASSROOM_NOT_READY', '请老师先在教师准备页确认课程适配和学生录音授权，再开始课堂练习。', 403);
}

export function requireLivePractice(settings, config) {
  requireValue(settings.consent === true, 'CONSENT_REQUIRED', '请先确认：录音和文字会发送给已配置的语音及模型服务，用于识别和生成回应。', 403);
  requireValue(Boolean(config.textKey) && Boolean(config.speechKey), 'PROVIDER_NOT_CONFIGURED', '真实练习需要文字和语音服务，请大人准备一下。', 503);
}

export function createPracticeSettingsStore({ file, fsImpl = fs } = {}) {
  let records = new Map();
  if (file) {
    let contents;
    try { contents = fsImpl.readFileSync(file, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (contents !== undefined) {
      try {
        const saved = JSON.parse(contents);
        requireValue(saved?.version === 1 && Array.isArray(saved.settings), 'PRACTICE_SETTINGS_INVALID', '本机练习设置文件无效。', 500);
        for (const record of saved.settings) {
          requireValue(record && typeof record.owner === 'string' && record.owner.length > 0
            && Object.keys(record).length === 2 && Object.hasOwn(record, 'settings') && !records.has(record.owner),
          'PRACTICE_SETTINGS_INVALID', '本机练习设置文件无效。', 500);
          records.set(record.owner, restoreSettings(record.settings));
        }
      } catch { throw fault('PRACTICE_SETTINGS_INVALID', '本机练习设置文件无效，请保留文件并检查。', 500); }
    }
  }
  return {
    get(owner) {
      return structuredClone(records.get(owner) || defaultPracticeSettings);
    },
    set(owner, value) {
      requireValue(typeof owner === 'string' && owner.length > 0, 'INVALID_OWNER', '设置所有者无效。');
      const settings = validatePracticeSettings(value);
      const next = new Map(records);
      next.set(owner, settings);
      if (file) {
        fsImpl.mkdirSync(dirname(file), { recursive: true });
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
          fsImpl.writeFileSync(temporary, JSON.stringify({ version: 1, settings: [...next].map(([owner, settings]) => ({ owner, settings })) }), { mode: 0o600, flag: 'wx' });
          fsImpl.renameSync(temporary, file);
        } catch (error) {
          if (error.code !== 'EEXIST') {
            try { fsImpl.rmSync(temporary, { force: true }); }
            catch (cleanupError) { throw new AggregateError([error, cleanupError], '本机设置写入及临时文件清理失败。'); }
          }
          throw error;
        }
      }
      records = next;
      return structuredClone(settings);
    },
  };
}
