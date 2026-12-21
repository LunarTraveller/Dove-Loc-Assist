'use strict';

/**
 * Read key -> raw quoted value pairs from a Paradox localisation file.
 *
 * Values are deliberately returned as written between the ASCII double
 * quotes. Escape sequences such as \n and \" are NOT decoded: the text is
 * meant to be put into ParaTranz verbatim, not used as a JavaScript string.
 *
 * @param {string} text
 * @returns {Map<string, { value: string, line: number }>}
 */
function parseLocalisation(text) {
  const entries = new Map();
  const lines = String(text).split(/\r\n|\n|\r/);

  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index];
    if (index === 0) line = line.replace(/^\uFEFF/, '');
    line = line.trimStart();

    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    if (line.startsWith('- ')) line = line.slice(2).trimStart();

    // A localisation entry looks like:
    //   some_key.1:0 "The source text, with \"escaped\" quotes."
    // The key ends at the first run of whitespace before the opening quote.
    const openingQuote = line.indexOf('"');
    if (openingQuote <= 0) continue;

    const key = line.slice(0, openingQuote).trim();
    if (!key || /\s/.test(key)) continue;
    if (entries.has(key)) continue;

    let value = '';
    let closed = false;
    for (let cursor = openingQuote + 1; cursor < line.length; cursor += 1) {
      const character = line[cursor];
      if (character === '\\') {
        // Keep the backslash and the escaped character exactly as written.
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

    if (!closed) continue;
    entries.set(key, { value, line: index + 1 });
  }

  return entries;
}

module.exports = { parseLocalisation };
