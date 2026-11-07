// Published versions are immutable. Add a new version when changing wording.
export const platformTextVersion = 'practice-messages-v1';
export const platformPracticeTexts = Object.freeze({
  uncertain: '这句还不太确定。可以再说一次，也可以使用提示或跳过。',
  help: '可以用“关键词”“句子开头”或“完整示范”来帮忙。',
  stop: '练习已经结束。想继续时，可以重新开始。',
  safety: '我们先停下来。如果你现在需要帮助，请联系身边你信任的大人。',
  technical: '刚才的服务没有完成。可以重试、跳过，或者结束练习。',
});
export const courseFeedbackKinds = Object.freeze(['complete', 'skipped', 'range']);

// Called only on newly generated content, never while reading old snapshots.
export function prepareGeneratedPackage(input) {
  const pkg = structuredClone(input);
  if (!['oral-task-package-v1', 'oral-task-package-v2','oral-scene-package-v1'].includes(pkg?.schemaVersion)) return pkg;
  if(pkg.schemaVersion!=='oral-scene-package-v1')pkg.schemaVersion = 'oral-task-package-v2';
  pkg.platformTextVersion = platformTextVersion;
  pkg.fixed = Object.fromEntries(courseFeedbackKinds.map(kind => [kind, pkg.fixed?.[kind]]));
  return pkg;
}
