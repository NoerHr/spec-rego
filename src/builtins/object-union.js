// L052-object-union: object.union, object.union_n (the recursive merge). Its row is in DESIGN.md "Leaves".
//
// OPA's deep merge (topdown/builtins.go: builtinObjectUnion, builtinObjectUnionN over ast.Object.Union):
// the result holds every key of both objects; where a key is in both and both values are objects they merge
// recursively, and where they are not both objects the right-hand value stands. object.union_n folds that
// merge over an array of objects from left to right, so later elements win conflicts; the empty array merges
// to the empty object. Keys may be any value. A non-object operand (or a non-object element of union_n's
// array) is the usual operand type error.

import { operandElementError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { EMPTY_OBJECT, isObject, objectOf } from '../core/value.js';

/** The deep merge of objects `a` and `b`: shared object values merge, other shared keys take `b`'s value. */
function union(a, b) {
  const pairs = [];
  for (const [key, value] of a.entries()) {
    if (!b.has(key)) pairs.push([key, value]);
    else if (isObject(value) && isObject(b.get(key))) pairs.push([key, union(value, b.get(key))]);
  }
  for (const [key, value] of b.entries()) {
    if (!a.has(key) || !isObject(a.get(key)) || !isObject(value)) pairs.push([key, value]);
  }
  return objectOf(pairs);
}

defineBuiltin('object.union', {
  fn: ([a, b]) => union(operandOf('object.union', 1, a, 'object'), operandOf('object.union', 2, b, 'object')),
});

defineBuiltin('object.union_n', {
  fn: ([objects]) => {
    operandOf('object.union_n', 1, objects, 'array');
    let merged = EMPTY_OBJECT;
    for (const object of objects) {
      if (!isObject(object)) throw operandElementError('object.union_n', 1, objects, object, 'object');
      merged = union(merged, object);
    }
    return merged;
  },
});
