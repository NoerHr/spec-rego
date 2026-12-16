// L067-json-unmarshal: json.unmarshal, json.is_valid, Go's messages for a bad text. Its row is in DESIGN.md
// "Leaves".
//
// OPA's builtinJSONUnmarshal (v1/topdown) reads the operand string with util.UnmarshalJSON — a UseNumber decoder
// for the first value, then a Token check that nothing follows it — and turns the result into a value with
// ast.InterfaceToValue, which refuses a number whose magnitude is out of range (1e400 stands, 1e40000 and
// 1e2147483648 do not). A bad text is the eval_builtin_error of Go's SyntaxError message, letter for letter; the
// scanner in json-unmarshal/scanner.js is encoding/json's state machine writing those messages, and core/json.js
// builds the value itself (numbers keep their text, a repeated key's last value stands, a lone surrogate escape
// reads as U+FFFD). builtinJSONIsValid answers false for a non-string and for any text Go's json.Valid refuses;
// a number out of range is still valid JSON there, as it is to Go.

import { parseJSON } from '../core/json.js';
import { RegoNumber, decimalOf } from '../core/number.js';
import { builtinError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { isObject } from '../core/value.js';
import { GoJSONError, scanValue } from './json-unmarshal/scanner.js';
import { trailingToken } from './json-unmarshal/trailing.js';

// The magnitude a number may reach: 10^30102 stands (its decimalOf exp, value = 0.digits x 10^exp, is 30103),
// past it InterfaceToValue refuses the number; the small side reaches further, to about 10^-30150.
const MAX_EXP = 30103n;
const MIN_EXP = -30150n;

function checkNumbers(value) {
  const stack = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    if (v instanceof RegoNumber) {
      const d = decimalOf(v);
      if (d.sign !== 0 && (d.exp > MAX_EXP || d.exp < MIN_EXP)) return false;
    } else if (Array.isArray(v)) stack.push(...v);
    else if (isObject(v)) for (const [, x] of v.entries()) stack.push(x);
  }
  return true;
}

// unmarshal(name, text): the value of the JSON `text`; throws the eval_builtin_error of the builtin `name`.
export function unmarshal(name, text) {
  let end;
  try {
    end = scanValue(text);
    const trailing = trailingToken(text, end);
    if (trailing !== null) throw builtinError(name, trailing);
  } catch (e) {
    if (e instanceof GoJSONError) throw builtinError(name, e.message);
    throw e;
  }
  const value = parseJSON(text.slice(0, end));
  if (!checkNumbers(value)) throw builtinError(name, 'number exponent out of range');
  return value;
}

function isValid(text) {
  let end;
  try {
    end = scanValue(text);
  } catch (e) {
    if (e instanceof GoJSONError) return false;
    throw e;
  }
  return /^[ \t\n\r]*$/.test(text.slice(end));
}

defineBuiltin('json.unmarshal', {
  fn: ([a]) => unmarshal('json.unmarshal', operandOf('json.unmarshal', 1, a, 'string')),
});
defineBuiltin('json.is_valid', {
  fn: ([a]) => typeof a === 'string' && isValid(a),
});
