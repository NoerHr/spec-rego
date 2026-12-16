// util.UnmarshalJSON's Token check past the first value (L067-json-unmarshal): what follows the value, read as
// one Decoder.Token. Nothing, or a `null` (whose token is nil), is no error; any other token is util's
// `error: invalid character '<token>' after top-level value`, the token as Go's %s writes it (a bool as
// %!s(bool=true)); a token that is itself bad JSON throws its GoJSONError in Go's words.

import { parseJSON } from '../../core/json.js';
import {
  GoJSONError, LITERALS, UNEXPECTED_END, firstByte, isDigit, isSpace, quoteByte, scanValue,
} from './scanner.js';

// A number token of Decoder.Token, ended by a space or the text's end; else stateEndTop's error.
function tokenBad(text, i, context) {
  throw new GoJSONError(`invalid character ${quoteByte(firstByte(text.codePointAt(i)))} ${context}`);
}

function digitsFrom(text, i) {
  let at = i;
  while (at < text.length && isDigit(text.codePointAt(at))) at++;
  return at;
}

function numberToken(text, start) {
  let i = start + (text[start] === '-' ? 1 : 0);
  if (i >= text.length) throw new GoJSONError(UNEXPECTED_END);
  if (text[i] === '0') i++;
  else if (isDigit(text.codePointAt(i))) i = digitsFrom(text, i);
  else tokenBad(text, i, 'in numeric literal');
  i = numberTail(text, i);
  if (i < text.length && !isSpace(text.codePointAt(i))) tokenBad(text, i, 'after top-level value');
  return text.slice(start, i);
}

function numberTail(text, start) {
  let i = start;
  if (text[i] === '.') {
    i++;
    if (i >= text.length) throw new GoJSONError(UNEXPECTED_END);
    if (!isDigit(text.codePointAt(i))) tokenBad(text, i, 'after decimal point in numeric literal');
    i = digitsFrom(text, i);
  }
  if (text[i] === 'e' || text[i] === 'E') {
    i++;
    if (text[i] === '+' || text[i] === '-') i++;
    if (i >= text.length) throw new GoJSONError(UNEXPECTED_END);
    if (!isDigit(text.codePointAt(i))) tokenBad(text, i, 'in exponent of numeric literal');
    i = digitsFrom(text, i);
  }
  return i;
}

function literalToken(text, start, word) {
  for (let at = 1; at < word.length; at++) {
    if (start + at >= text.length) throw new GoJSONError(UNEXPECTED_END);
    const cp = text.codePointAt(start + at);
    if (cp !== word.charCodeAt(at)) {
      const q = quoteByte(firstByte(cp));
      throw new GoJSONError(`invalid character ${q} in literal ${word} (expecting '${word[at]}')`);
    }
  }
}

/**
 * util.UnmarshalJSON's check past the first value: a Decoder.Token of what follows `i`. Null when nothing (or a
 * `null`, whose token is nil) follows; else util's `error: invalid character '<token>' after top-level value`,
 * the token as Go's %s writes it (a bool as %!s(bool=true)). A bad token throws its GoJSONError.
 */
export function trailingToken(text, i) {
  let at = i;
  while (at < text.length && isSpace(text.codePointAt(at))) at++;
  if (at >= text.length) return null;
  const cp = text.codePointAt(at);
  const ch = String.fromCharCode(cp);
  const after = (token) => `error: invalid character '${token}' after top-level value`;
  if (ch === '{' || ch === '[') return after(ch);
  if (ch === '"') {
    const end = scanValue(text.slice(at));
    return after(parseJSON(text.slice(at, at + end)));
  }
  if (cp === 0x2d || isDigit(cp)) return after(numberToken(text, at));
  if (LITERALS[ch] !== undefined) {
    literalToken(text, at, LITERALS[ch]);
    return ch === 'n' ? null : after(`%!s(bool=${LITERALS[ch]})`);
  }
  throw new GoJSONError(`invalid character ${quoteByte(firstByte(cp))} looking for beginning of value`);
}
