// L049-sets: `&`, `|`, intersection, union. Its row is in DESIGN.md "Leaves". OPA's set arithmetic
// (topdown/builtins.go): `and`/`or` combine two sets, `intersection`/`union` fold a set of sets, and the
// empty set of sets folds to the empty set. A wrong operand is this leaf's eval_type_error, in OPA's words;
// whether it stops the query is the evaluator's business (DESIGN.md "Builtin errors").

import { operandElementError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { EMPTY_SET, isSet, setOf } from '../core/value.js';

/** The elements of `a` that `b` also holds, as a set. */
function intersectPair(a, b) {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  return setOf([...small].filter((v) => large.has(v)));
}

/** `value` when it is a set of sets, else this leaf's element type error for operand 1 of `name`. */
function setOfSets(name, value) {
  operandOf(name, 1, value, 'set');
  for (const element of value) {
    if (!isSet(element)) throw operandElementError(name, 1, value, element, 'set');
  }
  return value;
}

defineBuiltin('and', {
  fn: ([a, b]) => intersectPair(operandOf('and', 1, a, 'set'), operandOf('and', 2, b, 'set')),
});

defineBuiltin('or', {
  fn: ([a, b]) => setOf([...operandOf('or', 1, a, 'set'), ...operandOf('or', 2, b, 'set')]),
});

defineBuiltin('intersection', {
  fn: ([sets]) => {
    let result = null;
    for (const set of setOfSets('intersection', sets)) {
      result = result === null ? set : intersectPair(result, set);
      if (result.size === 0) break;
    }
    return result ?? EMPTY_SET;
  },
});

defineBuiltin('union', {
  fn: ([sets]) => setOf([...setOfSets('union', sets)].flatMap((set) => [...set])),
});
