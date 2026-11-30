const subjects = new Map([
  ['video analysis pilot inquiry', 'video'],
  ['match observation pilot inquiry', 'observation']
]);

export function matchAnalysisType(subject) {
  const original = String(subject || '').trim().replace(/^(?:re:\s*)+/i, '').trim().toLowerCase();
  return subjects.get(original) || null;
}
