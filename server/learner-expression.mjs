const proposalStart = /\b(?:let['’]s|why (?:not|don['’]t we)|how about|(?:we|you) (?:can(?!['’]t)|could|should)|(?:can|could|should|shall) we)\b/iu;

// A discourse marker can introduce a correction, but "I actually like it"
// and "I like it, actually" still carry the whole original meaning. Keep
// offsets in the original text so evidence must still be a verbatim quote.
export function lastLearnerExpression(value) {
  const text = String(value ?? '');
  let start = 0;
  for (const marker of text.matchAll(/\b(?:i meant?|actually)\b/giu)) {
    const before = text.slice(start, marker.index);
    const end = marker.index + marker[0].length;
    const after = text.slice(end);
    if (!/[a-z0-9]/iu.test(before) || !/[a-z0-9]/iu.test(after)) continue;
    if (marker[0].toLowerCase() === 'actually') {
      if (/^\s*[.!?;]/u.test(after)) continue;
      // A newly proposed action can build on a situation just described.
      // Two successive proposals, by contrast, can be a change of plan.
      if (after.replace(/^[\s,:]+/u, '').search(proposalStart) === 0
        && !proposalStart.test(before) && !/\b(?:don['’]t|instead)\b/iu.test(before)) continue;
      const restart = /^\s*(?:[,;:]|(?:i|we|you|he|she|it|they|no)\b)/iu.test(after);
      if (!restart && /\b(?:i|we|you|he|she|it|they|who|am|is|are|was|were|do|does|did|can|could|will|would|should|have|has|had|and|but|to|\w+['’](?:m|s|re|ve|d|ll|t))\s*$/iu.test(before)) continue;
    } else if (/^\s+it\s*(?:[.!?]|$)/iu.test(after)
      || (marker[0].toLowerCase() === 'i meant' && /\b(?:what|that|which|when|if)\s*$/iu.test(before))) continue;
    start = end;
  }
  return text.slice(start);
}

// Scope only the polarity check. The original quotation and all required
// concepts (including a deliberately negative one) must still be verified.
function proposalBackground(statement, concepts) {
  const start = statement.search(proposalStart);
  if (start <= 0) return statement;
  let before = statement.slice(0,start)
    .replace(/^\s*not yet\b(?=[.,!?\s]*$)/iu,' ')
    .replace(/\b(?:we|i|they|you) (?:do not|don't) know(?: yet)?\b(?=[.,!?\s]*$)/iu,' ')
    .replace(/\b(?:is|are|was|were) not enough\b(?=[.,!?\s]*$)/iu,' ');
  // "No need to …" can be a required meaning in its own right. Only
  // disregard that negative when the authored point explicitly contains it.
  for (const {terms} of concepts) for (const term of terms) {
    if (!/^no need to .+/iu.test(term)) continue;
    const index = before.toLowerCase().lastIndexOf(term.toLowerCase());
    if (index>=0 && /^[.,!?\s]*$/u.test(before.slice(index+term.length)))
      before = before.slice(0,index);
  }
  return before + statement.slice(start);
}

// A negative in the reason can motivate a positive proposal. Only exclude
// it when a proposal is present, and keep later reversals in scope.
export function negatesAction(text, isSceneProposal, concepts = []) {
  const statement = text.replaceAll('’', "'");
  const negative = /\b(?:no|not|never|cannot|\w+n't)\b/iu;
  if (!isSceneProposal) return negative.test(statement);
  const invitation = /(?:^|[.!?;,\n]|\b(?:so|then|and))\s*why\s+(?:not|don't we)\s+/giu;
  if (!negative.test(statement.replace(invitation, ' '))) return false;

  // Only set a possible reason/contrast aside if the remaining affirmative
  // proposal independently contains a configured phrase. Never discard
  // another proposal, including unpunctuated ASR ("since ... let's not").
  const remaining = proposalBackground(statement,concepts)
    .replace(/\b(?:because|since|as)\s+(?:we|i|you|they|it|there|he|she)\b[^.!?;,\n]*?(?=[.!?;,\n]|\b(?:but|and|so|instead)\b|$)/giu,
      part => proposalStart.test(part) ? part : ' ')
    .replace(/,\s*not\s+(?:the|a|an|this|that|those|these)\s+[\w'-]+(?=\s*(?:[,.!?;]|\bbecause\b|$))/giu, ' ');
  if (negative.test(remaining.replace(invitation, ' '))) return true;
  const padded = phrase => ' ' + phrase.toLowerCase().replace(/[^\p{L}\d']+/gu, ' ').trim() + ' ';
  return !remaining.split(/[.!?;\n]/u).some(part => {
    const start = part.search(proposalStart);
    if (start < 0) return false;
    const proposed = padded(part.slice(start));
    return concepts.some(point => point.terms.some(term => proposed.includes(padded(term))));
  });
}
