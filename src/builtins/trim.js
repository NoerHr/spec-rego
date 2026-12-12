// L057-trim: trim, trim_left, trim_right, trim_prefix, trim_suffix, trim_space (Go's unicode.IsSpace). Its row is in
// DESIGN.md "Leaves".
//
// OPA's trim builtins (topdown/builtins.go) are Go's strings package under Rego names: trim is strings.Trim,
// trim_left strings.TrimLeft and trim_right strings.TrimRight, whose second operand is a cutset — every leading
// (resp. trailing) rune that appears anywhere in the cutset is removed, not the cutset as a whole — while
// trim_prefix is strings.TrimPrefix and trim_suffix strings.TrimSuffix, which remove that exact string once, and
// only when it is there. trim_space is strings.TrimSpace: both ends stripped of Go's unicode.IsSpace runes, which
// are the ASCII spaces, U+0085 and U+00A0, and the Unicode White_Space set — not JavaScript's \s, which adds U+FEFF
// and misses U+0085. An empty cutset, prefix or suffix leaves the string as it is, as Go's functions do. Operands
// are checked with core/operands.js, in OPA's words; the catalogue declares every operand a string.

import { operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';

/** Go's unicode.IsSpace, as code points: '\t'..'\r', ' ', U+0085, U+00A0 and the Unicode White_Space runes. */
const SPACE = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
]);

/** `s` with every leading rune for which `cut(rune)` holds removed (Go's strings.TrimLeftFunc). */
function trimLeftFunc(s, cut) {
  const runes = [...s];
  let i = 0;
  while (i < runes.length && cut(runes[i])) i += 1;
  return runes.slice(i).join('');
}

/** `s` with every trailing rune for which `cut(rune)` holds removed (Go's strings.TrimRightFunc). */
function trimRightFunc(s, cut) {
  const runes = [...s];
  let i = runes.length;
  while (i > 0 && cut(runes[i - 1])) i -= 1;
  return runes.slice(0, i).join('');
}

/** The cutset test of `cutset`: a rune is cut when it appears in the cutset (Go's makeCutsetFunc). */
const inCutset = (cutset) => {
  const set = new Set(cutset);
  return (rune) => set.has(rune);
};

/** A two-string builtin of `name` whose result is `f(s, t)`, operands checked in OPA's words. */
const twoStrings = (name, f) => ([a, b]) => f(operandOf(name, 1, a, 'string'), operandOf(name, 2, b, 'string'));

defineBuiltin('trim', {
  fn: twoStrings('trim', (s, cutset) => trimRightFunc(trimLeftFunc(s, inCutset(cutset)), inCutset(cutset))),
});
defineBuiltin('trim_left', { fn: twoStrings('trim_left', (s, cutset) => trimLeftFunc(s, inCutset(cutset))) });
defineBuiltin('trim_right', { fn: twoStrings('trim_right', (s, cutset) => trimRightFunc(s, inCutset(cutset))) });
defineBuiltin('trim_prefix', {
  fn: twoStrings('trim_prefix', (s, prefix) => (s.startsWith(prefix) ? s.slice(prefix.length) : s)),
});
defineBuiltin('trim_suffix', {
  fn: twoStrings('trim_suffix', (s, suffix) => (s.endsWith(suffix) ? s.slice(0, s.length - suffix.length) : s)),
});
defineBuiltin('trim_space', {
  fn: ([a]) => {
    const s = operandOf('trim_space', 1, a, 'string');
    const isSpace = (rune) => SPACE.has(rune.codePointAt(0));
    return trimRightFunc(trimLeftFunc(s, isSpace), isSpace);
  },
});
