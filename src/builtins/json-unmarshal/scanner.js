// Go's encoding/json scanner, as far as json.unmarshal and json.is_valid report it (L067-json-unmarshal): the
// state machine of scanner.go, with Go's SyntaxError messages letter for letter and the 10,000 nesting cap. A
// Rego string is well-formed, so its UTF-8 is too: a character outside a string is reported by its first UTF-8
// byte, as Go's quoteChar writes it; inside a string every character from U+0020 up stands.
// scanValue reads one top-level value as a Decoder.Decode does: a container, string or literal ends the moment
// it closes (what follows is trailingToken's to judge); a top-level number sits in stateEndTop, so a non-space
// after it is the scanner's own `after top-level value` error. It returns the index just past the value.

/** A bad JSON text: `message` is Go's SyntaxError message. */
export class GoJSONError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GoJSONError';
  }
}

const MAX_DEPTH = 10000;
export const UNEXPECTED_END = 'unexpected end of JSON input';
const ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't']);
export const LITERALS = { t: 'true', f: 'false', n: 'null' };

// Go's quoteChar of one byte: a printable byte single-quoted, the rest as strconv.QuoteRune writes its rune.
export function quoteByte(b) {
  if (b === 0x27) return `'\\''`;
  if (b === 0x22) return `'"'`;
  if (b >= 0x20 && b < 0x7f) return `'${String.fromCharCode(b)}'`;
  const named = { 7: '\\a', 8: '\\b', 9: '\\t', 10: '\\n', 11: '\\v', 12: '\\f', 13: '\\r' }[b];
  if (named !== undefined) return `'${named}'`;
  if (b < 0x80) return `'\\x${b.toString(16).padStart(2, '0')}'`;
  if (b >= 0xa1 && b !== 0xad) return `'${String.fromCharCode(b)}'`;
  return `'\\u${b.toString(16).padStart(4, '0')}'`;
}

export function firstByte(cp) {
  if (cp < 0x80) return cp;
  if (cp < 0x800) return 0xc0 | (cp >> 6);
  if (cp < 0x10000) return 0xe0 | (cp >> 12);
  return 0xf0 | (cp >> 18);
}

export const isSpace = (cp) => cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d;
export const isDigit = (cp) => cp >= 0x30 && cp <= 0x39;
const isHex = (cp) => isDigit(cp) || (cp >= 0x61 && cp <= 0x66) || (cp >= 0x41 && cp <= 0x46);
class Scanner {
  constructor(text) {
    this.text = text;
    this.i = 0;
    this.stack = [];
    this.state = 'beginValue';
    this.literal = '';
    this.literalAt = 1;
    this.hexLeft = 0;
  }

  invalid(cp, context) {
    throw new GoJSONError(`invalid character ${quoteByte(firstByte(cp))} ${context}`);
  }

  // The value just closed: at the top the scan is done; a key wants its colon, else a comma or the close.
  endValue() {
    const n = this.stack.length;
    if (n === 0) return this.i;
    if (this.stack[n - 1] === 'key') {
      this.stack[n - 1] = 'value';
      this.state = 'colon';
    } else this.state = 'endValue';
    return null;
  }

  close() {
    this.i++;
    this.stack.pop();
    return this.endValue();
  }

  push(kind, cp, state) {
    this.stack.push(kind);
    if (this.stack.length > MAX_DEPTH) this.invalid(cp, 'exceeded max depth');
    this.i++;
    this.state = state;
    return null;
  }

  beginValue(cp) {
    if (isSpace(cp)) this.i++;
    else if (cp === 0x7b) return this.push('key', cp, 'beginStringOrEmpty');
    else if (cp === 0x5b) return this.push('array', cp, 'beginValueOrEmpty');
    else if (cp === 0x22) { this.i++; this.state = 'inString'; }
    else if (cp === 0x2d) { this.i++; this.state = 'neg'; }
    else if (cp === 0x30) { this.i++; this.state = 'zero'; }
    else if (isDigit(cp)) { this.i++; this.state = 'one'; }
    else if (LITERALS[String.fromCharCode(cp)] !== undefined) {
      this.literal = LITERALS[String.fromCharCode(cp)];
      this.literalAt = 1;
      this.i++;
      this.state = 'literal';
    } else this.invalid(cp, 'looking for beginning of value');
    return null;
  }

  beginString(cp, empty) {
    if (isSpace(cp)) this.i++;
    else if (cp === 0x22) { this.i++; this.state = 'inString'; }
    else if (empty && cp === 0x7d) return this.close();
    else this.invalid(cp, 'looking for beginning of object key string');
    return null;
  }

  inString(cp) {
    if (cp === 0x22) { this.i++; return this.endValue(); }
    if (cp === 0x5c) { this.i++; this.state = 'escape'; }
    else if (cp < 0x20) this.invalid(cp, 'in string literal');
    else this.i += cp > 0xffff ? 2 : 1;
    return null;
  }

  escape(cp) {
    if (ESCAPES.has(String.fromCharCode(cp))) { this.i++; this.state = 'inString'; }
    else if (cp === 0x75) { this.i++; this.hexLeft = 4; this.state = 'escapeU'; }
    else this.invalid(cp, 'in string escape code');
    return null;
  }

  escapeU(cp) {
    if (!isHex(cp)) this.invalid(cp, 'in \\u hexadecimal character escape');
    this.i++;
    this.hexLeft--;
    if (this.hexLeft === 0) this.state = 'inString';
    return null;
  }

  colon(cp) {
    if (isSpace(cp)) this.i++;
    else if (cp === 0x3a) { this.i++; this.state = 'beginValue'; }
    else this.invalid(cp, 'after object key');
    return null;
  }

  endValueState(cp) {
    const top = this.stack[this.stack.length - 1];
    if (isSpace(cp)) this.i++;
    else if (cp === 0x2c && top === 'array') { this.i++; this.state = 'beginValue'; }
    else if (cp === 0x2c && top === 'value') {
      this.stack[this.stack.length - 1] = 'key';
      this.i++;
      this.state = 'beginString';
    } else if (cp === 0x5d && top === 'array') return this.close();
    else if (cp === 0x7d && top === 'value') return this.close();
    else this.invalid(cp, top === 'array' ? 'after array element' : 'after object key:value pair');
    return null;
  }

  // A number's terminator: a container judges it (reprocessed there); at the top, stateEndTop judges it.
  numberEnd() {
    if (this.stack.length > 0) {
      this.state = 'endValue';
      return null;
    }
    const end = this.i;
    while (this.i < this.text.length && isSpace(this.text.codePointAt(this.i))) this.i++;
    if (this.i < this.text.length) this.invalid(this.text.codePointAt(this.i), 'after top-level value');
    return end;
  }

  number(cp) {
    const st = this.state;
    if (st === 'neg') {
      if (cp === 0x30) this.state = 'zero';
      else if (isDigit(cp)) this.state = 'one';
      else this.invalid(cp, 'in numeric literal');
      this.i++;
    } else if (st === 'dot') {
      if (!isDigit(cp)) this.invalid(cp, 'after decimal point in numeric literal');
      this.state = 'dot0';
      this.i++;
    } else if (st === 'e' || st === 'esign') {
      if (isDigit(cp)) this.state = 'e0';
      else if (st === 'e' && (cp === 0x2b || cp === 0x2d)) this.state = 'esign';
      else this.invalid(cp, 'in exponent of numeric literal');
      this.i++;
    } else if (isDigit(cp) && st !== 'zero') this.i++;
    else if (cp === 0x2e && (st === 'zero' || st === 'one')) { this.state = 'dot'; this.i++; }
    else if ((cp === 0x65 || cp === 0x45) && st !== 'e0') { this.state = 'e'; this.i++; }
    else return this.numberEnd();
    return null;
  }

  step(cp) {
    switch (this.state) {
      case 'beginValue': return this.beginValue(cp);
      case 'beginValueOrEmpty':
        if (cp === 0x5d) return this.close();
        this.state = 'beginValue';
        return this.beginValue(cp);
      case 'beginStringOrEmpty': return this.beginString(cp, true);
      case 'beginString': return this.beginString(cp, false);
      case 'inString': return this.inString(cp);
      case 'escape': return this.escape(cp);
      case 'escapeU': return this.escapeU(cp);
      case 'colon': return this.colon(cp);
      case 'endValue': return this.endValueState(cp);
      case 'literal': return this.literalChar(cp);
      default: return this.number(cp);
    }
  }

  literalChar(cp) {
    const word = this.literal;
    const at = this.literalAt;
    if (cp !== word.charCodeAt(at)) {
      this.invalid(cp, `in literal ${word} (expecting '${word[at]}')`);
    }
    this.i++;
    this.literalAt++;
    if (this.literalAt === word.length) return this.endValue();
    return null;
  }

  run() {
    while (this.i < this.text.length) {
      const done = this.step(this.text.codePointAt(this.i));
      if (done !== null) return done;
    }
    const numberTop = ['zero', 'one', 'dot0', 'e0'].includes(this.state) && this.stack.length === 0;
    if (numberTop) return this.i;
    throw new GoJSONError(UNEXPECTED_END);
  }
}

/** The index just past the one top-level JSON value of `text`, or a GoJSONError in Go's words. */
export function scanValue(text) {
  return new Scanner(text).run();
}
