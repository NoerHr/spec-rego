// L070-base64-hex: base64.encode, .decode, .is_valid, base64url.encode, .encode_no_pad, .decode, hex.encode,
// .decode (UTF-8 bytes in strings). Its row is in DESIGN.md "Leaves".
//
// OPA's eight (topdown/builtins.go) are thin wrappers over Go's encoding/base64 and encoding/hex on the string's
// UTF-8 bytes, so this leaf is those two Go packages read closely. Decoding is Go's decodeQuantum: \r and \n are
// skipped anywhere (also after the padding), padding must complete the final quantum, anything after it is
// trailing garbage, and every failure is CorruptInputError at a byte offset in the UTF-8 text, reported as
// `illegal base64 data at input byte <n>`. base64url.decode tries the padded URL encoding first, then the raw
// one, and reports the raw attempt's error. hex.decode is Go's pair loop: an invalid byte is
// `encoding/hex: invalid byte: U+0067 'g'` (Go's %#U of the byte), an odd length with no invalid byte is
// `encoding/hex: odd length hex string`.
//
// A decoded byte string becomes a Rego string as Go holds it; bytes that are not valid UTF-8 read as one U+FFFD
// each, which is how OPA's JSON result prints them (utf8.DecodeRune's RuneError, one byte at a time).

import { builtinError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';

const STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const HEX = '0123456789abcdef';

const utf8Bytes = (cp) => {
  if (cp < 0x80) return [cp];
  if (cp < 0x800) return [0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)];
  if (cp >= 0xd800 && cp <= 0xdfff) return [0xef, 0xbf, 0xbd]; // a lone surrogate reads as U+FFFD
  if (cp < 0x10000) return [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)];
  return [0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)];
};

/** The UTF-8 bytes of `text`, as Go holds the string. */
function bytesOf(text) {
  const out = [];
  for (const ch of text) out.push(...utf8Bytes(ch.codePointAt(0)));
  return Uint8Array.from(out);
}

function decodeMap(alphabet) {
  const map = new Int16Array(256).fill(-1);
  for (let i = 0; i < alphabet.length; i++) map[alphabet.charCodeAt(i)] = i;
  return map;
}
const STD_MAP = decodeMap(STD);
const URL_MAP = decodeMap(URL);

/** Go's Encoding.EncodeToString: `alphabet`, with `=` padding to a multiple of four when `padded`. */
function encode64(bytes, alphabet, padded) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += alphabet[b0 >> 2];
    out += alphabet[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)];
    if (b1 === undefined) {
      if (padded) out += '==';
    } else if (b2 === undefined) {
      out += alphabet[(b1 & 0x0f) << 2];
      if (padded) out += '=';
    } else {
      out += alphabet[((b1 & 0x0f) << 2) | (b2 >> 6)];
      out += alphabet[b2 & 0x3f];
    }
  }
  return out;
}

/**
 * Go's Encoding.DecodeString over `src` (the text's UTF-8 bytes): the decoded bytes, or a thrown byte offset
 * (Go's CorruptInputError). `padded` is StdEncoding/URLEncoding; without it, RawURLEncoding.
 */
function decode64(src, map, padded) {
  const out = [];
  let si = 0;
  const skipNewlines = () => {
    while (si < src.length && (src[si] === 0x0a || src[si] === 0x0d)) si++;
  };
  for (;;) {
    const dbuf = [0, 0, 0, 0];
    let dlen = 4;
    for (let j = 0; j < 4; j++) {
      if (si === src.length) {
        if (j === 0) return Uint8Array.from(out);
        if (j === 1 || padded) throw si - j;
        dlen = j;
        break;
      }
      const input = src[si];
      si++;
      const value = map[input];
      if (value !== -1) {
        dbuf[j] = value;
        continue;
      }
      if (input === 0x0a || input === 0x0d) {
        j--;
        continue;
      }
      if (!padded || input !== 0x3d) throw si - 1;
      // Padding: it completes the final quantum and nothing but newlines may follow.
      if (j < 2) throw si - 1;
      if (j === 2) {
        skipNewlines();
        if (si === src.length) throw src.length;
        if (src[si] !== 0x3d) throw si - 1;
        si++;
      }
      skipNewlines();
      if (si < src.length) throw si;
      dlen = j;
      break;
    }
    const val = (dbuf[0] << 18) | (dbuf[1] << 12) | (dbuf[2] << 6) | dbuf[3];
    out.push((val >> 16) & 0xff);
    if (dlen > 2) out.push((val >> 8) & 0xff);
    if (dlen > 3) out.push(val & 0xff);
    if (dlen < 4) return Uint8Array.from(out);
  }
}

/** The size of the UTF-8 sequence a lead byte starts (Go's acceptRanges), or 0 for no sequence. */
const leadSize = (b0) => (b0 >= 0xc2 && b0 < 0xe0 ? 2 : b0 >= 0xe0 && b0 < 0xf0 ? 3 : b0 >= 0xf0 && b0 <= 0xf4 ? 4 : 0);

/** The second byte's accepted range for a lead byte: overlong forms and surrogates are refused. */
const secondLo = (b0) => (b0 === 0xe0 ? 0xa0 : b0 === 0xf0 ? 0x90 : 0x80);
const secondHi = (b0) => (b0 === 0xed ? 0x9f : b0 === 0xf4 ? 0x8f : 0xbf);

/** The string of decoded `bytes`: valid UTF-8 as itself, each other byte one U+FFFD (Go's DecodeRune). */
function stringOf(bytes) {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i++;
      continue;
    }
    const size = leadSize(b0);
    const cont = (k) => bytes[i + k] >= 0x80 && bytes[i + k] <= 0xbf;
    if (size === 0 || i + size > bytes.length || bytes[i + 1] < secondLo(b0) || bytes[i + 1] > secondHi(b0)
      || (size > 2 && !cont(2)) || (size > 3 && !cont(3))) {
      out += '�';
      i++;
      continue;
    }
    let cp = b0 & (0x7f >> size);
    for (let k = 1; k < size; k++) cp = (cp << 6) | (bytes[i + k] & 0x3f);
    out += String.fromCodePoint(cp);
    i += size;
  }
  return out;
}

const stringArg = (name, args) => operandOf(name, 1, args[0], 'string');

function decodeOrThrow(name, text, map, padded) {
  try {
    return stringOf(decode64(bytesOf(text), map, padded));
  } catch (offset) {
    throw builtinError(name, `illegal base64 data at input byte ${offset}`);
  }
}

/** base64UrlDecode(text): the bytes of the base64url `text`, padded or not, or null. */
export function base64UrlDecode(text) {
  const src = bytesOf(text);
  try {
    return decode64(src, URL_MAP, true);
  } catch {
    try {
      return decode64(src, URL_MAP, false);
    } catch {
      return null;
    }
  }
}

defineBuiltin('base64.encode', {
  fn: (args, { name }) => encode64(bytesOf(stringArg(name, args)), STD, true),
});
defineBuiltin('base64.decode', {
  fn: (args, { name }) => decodeOrThrow(name, stringArg(name, args), STD_MAP, true),
});
defineBuiltin('base64.is_valid', {
  fn: (args, { name }) => {
    try {
      decode64(bytesOf(stringArg(name, args)), STD_MAP, true);
      return true;
    } catch {
      return false;
    }
  },
});
defineBuiltin('base64url.encode', {
  fn: (args, { name }) => encode64(bytesOf(stringArg(name, args)), URL, true),
});
defineBuiltin('base64url.encode_no_pad', {
  fn: (args, { name }) => encode64(bytesOf(stringArg(name, args)), URL, false),
});
defineBuiltin('base64url.decode', {
  fn: (args, { name }) => {
    const text = stringArg(name, args);
    try {
      return stringOf(decode64(bytesOf(text), URL_MAP, true));
    } catch {
      return decodeOrThrow(name, text, URL_MAP, false);
    }
  },
});
defineBuiltin('hex.encode', {
  fn: (args, { name }) => [...bytesOf(stringArg(name, args))]
    .map((b) => HEX[b >> 4] + HEX[b & 0x0f]).join(''),
});

// Go's unicode.IsPrint for a byte read as a rune: letters, marks, numbers, punctuation, symbols and the
// ASCII space; the C0/C1 controls, DEL, NBSP and the soft hyphen are not printable.
const isPrintByte = (b) => (b >= 0x20 && b !== 0x7f && !(b >= 0x80 && b <= 0x9f) && b !== 0xa0 && b !== 0xad);

/** Go's %#U of a byte: `U+0067 'g'` when printable, else `U+0000`. */
function byteText(b) {
  const hex = b.toString(16).toUpperCase().padStart(4, '0');
  return isPrintByte(b) ? `U+${hex} '${String.fromCharCode(b)}'` : `U+${hex}`;
}

defineBuiltin('hex.decode', {
  fn: (args, { name }) => {
    const src = bytesOf(stringArg(name, args));
    const digit = (b) => {
      if (b >= 0x30 && b <= 0x39) return b - 0x30;
      if (b >= 0x61 && b <= 0x66) return b - 0x61 + 10;
      if (b >= 0x41 && b <= 0x46) return b - 0x41 + 10;
      return -1;
    };
    const out = [];
    let j = 1;
    for (; j < src.length; j += 2) {
      const a = digit(src[j - 1]);
      const b = digit(src[j]);
      if (a === -1) throw builtinError(name, `encoding/hex: invalid byte: ${byteText(src[j - 1])}`);
      if (b === -1) throw builtinError(name, `encoding/hex: invalid byte: ${byteText(src[j])}`);
      out.push((a << 4) | b);
    }
    if (src.length % 2 === 1) {
      if (digit(src[j - 1]) === -1) {
        throw builtinError(name, `encoding/hex: invalid byte: ${byteText(src[j - 1])}`);
      }
      throw builtinError(name, 'encoding/hex: odd length hex string');
    }
    return stringOf(Uint8Array.from(out));
  },
});
