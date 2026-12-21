'use strict';

/**
 * Parse the single-line quoted entries of a Paradox localisation file.
 *
 * The value is deliberately returned exactly as written between the ASCII
 * double quotes. Escape sequences such as \n and \" are not decoded.
 *
 * @param {string} text
 * @returns {{
 *   entries: Map<string, { value: string, line: number }>,
 *   duplicates: Array<{ key: string, lines: number[] }>,
 *   malformed: Array<{ line: number, reason: string }>
 * }}
 */
function parseLocalisation(text) {
  const entries = new Map();
  const duplicateLines = new Map();
  const malformed = [];
  const lines = String(text).split(/\r\n|\n|\r/);

  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index];
    const lineNumber = index + 1;
    if (index === 0) line = line.replace(/^\uFEFF/, '');
    line = line.trimStart();

    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    if (line.startsWith('- ')) line = line.slice(2).trimStart();

    const openingQuote = line.indexOf('"');
    if (openingQuote <= 0) continue;

    const key = line.slice(0, openingQuote).trim();
    if (!key || /\s/.test(key)) continue;

    let value = '';
    let closed = false;
    for (let cursor = openingQuote + 1; cursor < line.length; cursor += 1) {
      const character = line[cursor];
      if (character === '\\') {
        // Preserve the backslash and escaped character verbatim.
        if (cursor + 1 < line.length) {
          value += character + line[cursor + 1];
          cursor += 1;
        } else {
          value += character;
        }
      } else if (character === '"') {
        closed = true;
        break;
      } else {
        value += character;
      }
    }

    if (!closed) {
      malformed.push({ line: lineNumber, reason: 'missing_closing_quote' });
      continue;
    }

    if (entries.has(key)) {
      if (!duplicateLines.has(key)) duplicateLines.set(key, [entries.get(key).line]);
      duplicateLines.get(key).push(lineNumber);
      continue;
    }
    entries.set(key, { value, line: lineNumber });
  }

  return {
    entries,
    duplicates: Array.from(duplicateLines, ([key, lines]) => ({ key, lines })),
    malformed
  };
}

module.exports = { parseLocalisation };
