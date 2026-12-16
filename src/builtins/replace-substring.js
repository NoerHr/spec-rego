// L060-replace-substring: replace, strings.replace_n, substring. Its row is in DESIGN.md "Leaves".
//
// OPA v1.23.0 (topdown/strings.go): replace is Go's strings.ReplaceAll — every non-overlapping occurrence,
// left to right, the replacement never re-scanned; an empty search string matches at the beginning and after
// each code point. strings.replace_n takes a pattern object of string keys and values (anything else is
// refused in OPA's words), tries the patterns in key order (Go's string order, so a pattern that is a prefix
// of another is tried first) at each position of one left-to-right scan, and an empty pattern inserts its
// replacement at every scan position and at the end, before the pattern or character that position yields.
// substring counts code points: a negative offset is refused ("negative offset"), an offset past the end
// gives "", a negative length (or one running past the end) gives the remainder, and a non-integer offset
// or length is refused as a floating-point number. Wrong operand types are core/operands.js's errors.

import { toBigInt } from '../core/number.js';
import { builtinError, operandError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { compareStrings } from '../core/value.js';

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

/** Go's strings.ReplaceAll(s, old, replacement). */
function replaceAll(s, old, replacement) {
  if (old === '') {
    let out = replacement;
    for (const ch of s) out += ch + replacement;
    return out;
  }
  let out = '';
  let i = 0;
  for (;;) {
    const j = s.indexOf(old, i);
    if (j === -1) return out + s.slice(i);
    out += s.slice(i, j) + replacement;
    i = j + old.length;
  }
}

defineBuiltin('replace', {
  fn: ([s, old, replacement]) => replaceAll(
    operandOf('replace', 1, s, 'string'),
    operandOf('replace', 2, old, 'string'),
    operandOf('replace', 3, replacement, 'string'),
  ),
});

defineBuiltin('strings.replace_n', {
  fn: ([patterns, s]) => {
    operandOf('strings.replace_n', 1, patterns, 'object');
    const pairs = [];
    for (const [k, v] of patterns.entries()) {
      if (typeof k !== 'string') {
        throw operandError('strings.replace_n', 1, 'non-string key found in pattern object');
      }
      if (typeof v !== 'string') {
        throw operandError('strings.replace_n', 1, 'non-string value found in pattern object');
      }
      pairs.push([k, v]);
    }
    operandOf('strings.replace_n', 2, s, 'string');
    pairs.sort((a, b) => compareStrings(a[0], b[0]));
    const empty = pairs.length > 0 && pairs[0][0] === '' ? pairs.shift()[1] : null;
    let out = '';
    let i = 0;
    while (i < s.length) {
      if (empty !== null) out += empty;
      const hit = pairs.find(([k]) => s.startsWith(k, i));
      if (hit) {
        out += hit[1];
        i += hit[0].length;
      } else {
        const ch = String.fromCodePoint(s.codePointAt(i));
        out += ch;
        i += ch.length;
      }
    }
    if (empty !== null) out += empty;
    return out;
  },
});

/** An offset/length operand as a JS number, refusing what OPA's numberToInt refuses. */
function intOperand(pos, value) {
  operandOf('substring', pos, value, 'number');
  const n = toBigInt(value);
  if (n === null || n < INT64_MIN || n > INT64_MAX) {
    throw builtinError('substring', `operand ${pos} must be integer number but got floating-point number`);
  }
  return Number(n);
}

defineBuiltin('substring', {
  fn: ([s, start, length]) => {
    operandOf('substring', 1, s, 'string');
    const from = intOperand(2, start);
    const count = intOperand(3, length);
    if (from < 0) throw builtinError('substring', 'negative offset');
    const points = [...s];
    if (from >= points.length) return '';
    if (count < 0) return points.slice(from).join('');
    return points.slice(from, from + count).join('');
  },
});
