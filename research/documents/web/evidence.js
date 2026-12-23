// This runs in the browser after inference. Never feed matches back into the model.
export function matchLines(text, regions) {
  const source = regions.join('');
  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return lines.map((line) => {
    const phrase = line
      .replace(/^(?:[-*•]\s+|\d+[.)]\s+)+/u, '')
      .replace(/^["“](.*)["”]$/u, '$1')
      .trim();
    if (phrase.length < 8) return { line };
    const escaped = phrase.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    // Avoid matching the first part of a longer word or number.
    const found = new RegExp('(?<![\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])', 'u').exec(
      source,
    );
    if (!found) return { line };
    return { line, start: found.index, end: found.index + found[0].length };
  });
}
