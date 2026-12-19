import {lastLearnerExpression} from './learner-expression.mjs';

// Teaching details live on the authored turn. Only point descriptions and
// example terms go to the judges. Examples, hints and variations stay separate.
const key = value => typeof value === 'string' && /^[a-z0-9-]{1,60}$/u.test(value);
const text = (value, limit = 500) => typeof value === 'string' && value.trim().length > 0
  && value.length <= limit && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
const object = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(name => fields.includes(name));
const english = (value, limit) => text(value, limit) && /[a-z]/iu.test(value) && !/\p{Script=Han}/u.test(value);
const chinese = (value, limit) => text(value, limit) && /\p{Script=Han}/u.test(value);
const words = value => (String(value).toLowerCase().replaceAll('’', "'").match(/[a-z0-9]+(?:'[a-z]+)?/gu) ?? []).join(' ');
const contains = (line, phrase) => (' ' + line + ' ').includes(' ' + words(phrase) + ' ');
const mentions = (line, point) => point.terms.some(term => contains(line, term));

export function practicePointCovered(example, point) {
  return mentions(words(example), point);
}

export function validateTurnPractice(turn, previous, path, add) {
  const practice = turn.goal.practice;
  if (practice === undefined) return;
  if (!object(practice, ['points','alternatives','variation'])) {
    add(path, '目标练习只包含表达要点、其他说法和可选的换情境练习。');
    return;
  }
  function checkSet(set, example, base, original) {
    const points = set.points, alternatives = set.alternatives;
    if (!Array.isArray(points) || !points.length || points.length > 4) {
      add(base + '.points', '请提供 1 至 4 个必要的表达要点。');
      return;
    }
    const ids = new Set(), terms = new Set();
    for (const [i, point] of points.entries()) {
      const at = base + '.points.' + i;
      if (!object(point, ['id','labelZh','terms','hintZh']) || !key(point.id) || ids.has(point.id)) {
        add(at, '每个要点需要唯一的小写编号、中文含义、示例短语和中文提示。');
        return;
      }
      ids.add(point.id);
      if (!chinese(point.labelZh, 60)) add(at + '.labelZh', '请用不超过 60 字的中文说明要点。');
      if (!chinese(point.hintZh, 120) || /[a-z]/iu.test(point.hintZh))
        add(at + '.hintZh', '请用不超过 120 字的中文提示学生补充含义，不直接给出英文。');
      if (!Array.isArray(point.terms) || !point.terms.length || point.terms.length > 6) {
        add(at + '.terms', '每个要点需要 1 至 6 个可表达该含义的英文词语。');
        return;
      }
      for (const [j, term] of point.terms.entries()) {
        if (!english(term, 80) || terms.has(words(term))) {
          add(at + '.terms.' + j, '请使用不重复的英文词语，每项不超过 80 个字符，不要让同一个词语代表多个要点。');
          return;
        }
        terms.add(words(term));
      }
    }
    if (original && (ids.size !== original.size || [...ids].some(id => !original.has(id))))
      add(base + '.points', '换情境时保留原目标的所有要点编号，不增加或删减要点。');
    if (!original && Array.isArray(turn.goal.completionCheck?.concepts)
      && turn.goal.completionCheck.concepts.some(c => !ids.has(c?.id)))
      add(base + '.points', '表达要点须包含原有完成条件的全部概念编号。');
    if (!Array.isArray(alternatives) || !alternatives.length || alternatives.length > 3) {
      add(base + '.alternatives', '请给出 1 至 3 种不同于示范的完整说法。');
      return;
    }
    const seen = new Set();
    for (const [i, line] of [example, ...alternatives].entries()) {
      const at = i ? base + '.alternatives.' + (i - 1) : original ? base + '.example' : base + '.points';
      if (!english(line) || seen.has(words(line))) {
        add(at, '示范与其他说法需为不同的完整英文表达，不能只改大小写或标点。');
        continue;
      }
      seen.add(words(line));
      const missing = points.find(point => !practicePointCovered(line, point));
      if (missing) add(at, !i && !original
        ? '原话轮 text 没有匹配要点「' + missing.id + '」。请按上下文核对原台词实际表达的含义，保留原句中对应的连续短语。不要把替代说法新增的细节设为必需。'
        : '这条说法没有覆盖要点「' + missing.id + '」，请核对表达或补充等义词语。');
    }
    return ids;
  }
  const ids = checkSet(practice, turn.text, path);
  if (!ids || practice.variation === undefined) return;
  const v = practice.variation, at = path + '.variation';
  if (!object(v, ['id','titleZh','contextZh','prompt','meaningZh','example','help','points','alternatives']) || !key(v.id)) {
    add(at, '换情境练习需要有效的编号和完整的伙伴开场、任务、示范、帮助及表达要点。');
    return;
  }
  for (const name of ['titleZh','contextZh','meaningZh']) {
    if (!chinese(v[name], name === 'titleZh' ? 60 : 500)) add(at + '.' + name, '请填写简短的中文情境或任务说明。');
  }
  if (!object(v.help, ['keyword','starter']) || !english(v.help.keyword) || !english(v.help.starter))
    add(at + '.help', '换情境练习需要自己的英文关键词和句子开头。');
  const originalLines = [turn.text, ...practice.alternatives].map(words);
  if (!english(v.prompt) || words(v.prompt) === words(previous?.text) || originalLines.includes(words(v.prompt)))
    add(at + '.prompt', '请给伙伴写一句新的英文开场，不复用原来的提问或学生回答。');
  if (Array.isArray(v.alternatives)) {
    for (const [i, line] of [v.example, ...v.alternatives].entries()) {
      if (typeof line !== 'string') continue;
      const field = at + (i ? '.alternatives.' + (i - 1) : '.example');
      if (contains(words(v.prompt), line)) add(field, '伙伴开场不能替学生说出答案。');
      if (originalLines.includes(words(line))) add(field, '请根据新情境调整表达，避免照搬原回答。');
      if ([v.titleZh,v.contextZh,v.meaningZh].some(s => typeof s === 'string' && contains(words(s), line)))
        add(field, '展示给学生的情境和任务不能提前写出英文答案。');
    }
  }
  checkSet(v, v.example, at, ids);
}

export function practiceRules(example, practice) {
  const rules = [example, ...(practice?.alternatives ?? [])].map(exact => ({exact}));
  return {demoRules:rules, demoFullRules:rules,
    ...(practice ? {requiredPoints:practice.points.map(({id, labelZh, terms}) => ({id, labelZh, terms}))} : {})};
}

// A phrase match can offer help, never award credit. Keep uncertain,
// contradictory and fully expressed answers on the normal recovery path.
export function missingPointHint(points, transcript, examples = []) {
  if (!points || points.length < 2 || !transcript) return null;
  const latest = lastLearnerExpression(transcript);
  const line = words(latest);
  if (/\b(?:instead|neither)\b/u.test(line)) return null;
  const authored = examples.map(words);
  // A separate, unfamiliar clause may already express the apparently
  // missing idea. Don't send the learner back to repeat it.
  const clauses = latest.split(/[.!?;]+|\b(?:and|but|so|because|since)\b/iu).map(words).filter(Boolean);
  if (clauses.length > 1 && clauses.some(clause => !authored.some(example => contains(example, clause))
    && !points.some(point => mentions(clause, point)))) return null;
  // A difficulty can itself be negative ("I can't keep up"). Only trust
  // such a fragment when both the wording and the negative term are authored.
  const negative = /\b(?:no|not|never|cannot|\w+n't)\b/u;
  if (negative.test(line) && !(authored.some(example => contains(example, line))
    && points.some(point => point.terms.some(term => negative.test(words(term)) && contains(line, term))))) return null;
  const missing = points.filter(point => !mentions(line, point));
  return missing.length > 0 && missing.length < points.length ? missing[0].hintZh : null;
}

// For meanings expressed outside the authored vocabulary, require a
// distinct, grounded citation per point. A model can quote overlapping
// phrases, but copying the same fragment under two IDs proves neither.
export function pointEvidenceIssue(points, evidence, required = points) {
  // The caller has already matched the entire quote against the transcript.
  const line = words(evidence.evidenceText);
  const citations = Array.isArray(evidence.conceptEvidence) ? evidence.conceptEvidence : [];
  const citedBy = new Map();
  for (const item of citations) {
    if (typeof item?.evidenceText !== 'string' || !points.some(point => point.id === item.conceptId)) continue;
    const cited = words(item.evidenceText);
    if (!cited || !contains(line, cited)) {
      // Directly matching a sample phrase makes a citation optional, but
      // never legitimizes a fabricated quote for that same meaning.
      if (required.some(point => point.id === item.conceptId))
        return {pointId:item.conceptId, issue:'outside_quote'};
      continue;
    }
    if (!citedBy.has(cited)) citedBy.set(cited, new Set());
    citedBy.get(cited).add(item.conceptId);
  }
  for (const point of required) {
    if (mentions(line, point) && !citations.some(item => item?.conceptId === point.id)) continue;
    let issue = 'no_citation';
    for (const [cited, ids] of citedBy) {
      if (!ids.has(point.id)) continue;
      if (ids.size > 1) issue = 'reused_citation';
      else if (points.some(other => other !== point && other.terms.some(term => words(term) === cited)))
        issue = 'other_point_term';
      else {
        issue = null;
        break;
      }
    }
    // Keep only known course IDs and diagnostic codes, never extra dialogue.
    if (issue) return {pointId:point.id, issue};
  }
  return null;
}
