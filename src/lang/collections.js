// L014-collections: array, object and set terms (DESIGN.md "Collections"). Parse: `[a, b]`,
// `{k: v, ...}` and `{a, b}` terms, `set()` for the empty set, and the `|` handoff to the
// comprehension leaves. Evaluate: a term yields its value for every combination of its elements'
// values, so a set may hold arrays, objects and other sets, as OPA allows (the core's set
// evaluation drops those). Safety: the modules stage's `eq` check never binds a variable when both
// sides of an `=` are patterns, so a unification of two collection patterns is respelled, for
// that check only, as the pairs it comes down to plus a self-binding for each pattern variable.

import { checkCalls } from '../compiler/modules/calls.js';
import { checkRefs } from '../compiler/modules/refs.js';
import { checkUnsafe } from '../compiler/modules/safety.js';
import { evaluate, intercept, match } from '../core/eval.js';
import { defineNode, defineSyntax, syntaxOf } from '../core/registry.js';
import { provideChecks, spelling } from '../core/respell.js';
import { arrayOf, keyOf, objectOf, setOf } from '../core/value.js';

// --- parsing ---

function comprehension(p, kind, first, open) {
  const fn = syntaxOf('comprehension', kind);
  if (fn === undefined) p.fail('comprehensions are not supported here');
  return fn(p, first, open);
}

function parseEmptySet(p, open) {
  p.expect('(');
  p.expect(')');
  return { kind: 'SetTerm', text: p.text(open), items: [] };
}

function parseObjectTail(p, open, first) {
  const value = p.parseTerm(0);
  if (p.accept('|')) return comprehension(p, 'object', [first, value], open);
  const entries = [[first, value]];
  for (;;) {
    if (!p.accept(',')) break;
    if (p.accept('}')) return { kind: 'ObjectTerm', text: p.text(open), entries };
    const key = p.parseTerm(0);
    p.expect(':');
    entries.push([key, p.parseTerm(0)]);
  }
  p.expect('}');
  return { kind: 'ObjectTerm', text: p.text(open), entries };
}

function parseCollection(p, open) {
  const array = open.value === '[';
  const close = array ? ']' : '}';
  if (p.accept(close)) {
    return array ? { kind: 'ArrayTerm', text: p.text(open), items: [] } : { kind: 'ObjectTerm', text: p.text(open), entries: [] };
  }
  const first = p.parseTerm(0);
  if (!array && p.accept(':')) return parseObjectTail(p, open, first);
  if (p.accept('|')) return comprehension(p, array ? 'array' : 'set', first, open);
  const items = [first];
  for (;;) {
    if (!p.accept(',')) break;
    if (p.accept(close)) return array ? { kind: 'ArrayTerm', text: p.text(open), items } : { kind: 'SetTerm', text: p.text(open), items };
    items.push(p.parseTerm(0));
  }
  p.expect(close);
  return array ? { kind: 'ArrayTerm', text: p.text(open), items } : { kind: 'SetTerm', text: p.text(open), items };
}

defineSyntax('term', '[', parseCollection);
defineSyntax('term', '{', parseCollection);
defineSyntax('term', 'set()', parseEmptySet);

// --- evaluation ---

// The cross product of the terms' values, as [values, env] pairs; a collection value is built
// whole, so the states are materialised one term at a time rather than yielded lazily.
function* combine(terms, env) {
  let states = [[[], env]];
  for (const term of terms) {
    const next = [];
    for (const [made, state] of states) for (const [value, after] of evaluate(term, state)) next.push([[...made, value], after]);
    states = next;
    if (states.length === 0) return;
  }
  yield* states;
}

function* evalArrayTerm(term, env) { for (const [values, e] of combine(term.items, env)) yield [arrayOf(values), e]; }

function* evalObjectTerm(term, env) {
  const flat = term.entries.flat();
  for (const [values, e] of combine(flat, env)) {
    const pairs = [];
    for (let i = 0; i < values.length; i += 2) pairs.push([values[i], values[i + 1]]);
    yield [objectOf(pairs), e];
  }
}

function* evalSetTerm(term, env) { for (const [values, e] of combine(term.items, env)) yield [setOf(values), e]; }

defineNode('ArrayTerm', evalArrayTerm);
defineNode('ObjectTerm', evalObjectTerm);
defineNode('SetTerm', evalSetTerm);

// The core's set evaluation drops any element that is itself a collection; OPA keeps them, so this
// leaf takes SetTerm over.
intercept('node', 'SetTerm', (term, env) => evalSetTerm(term, env));

// --- unifying an object pattern against a ref, a call, or another object pattern ---
// The core's `=` gives up when one side is an object pattern and the other is a ref or a call,
// and binds nothing when both are object patterns while either holds an unbound variable.

const isEq = (term) => term.kind === 'Call' && term.target?.kind === 'builtin' && term.target.name === 'eq';
const isObjectPattern = (term) => term.kind === 'ObjectTerm';
const isRefOrCall = (term) => term.kind === 'Ref' || term.kind === 'Call';

function* unifyObject(call, env) {
  const [a, b] = call.args;
  const [pattern, other] = isObjectPattern(a) ? [a, b] : [b, a];
  for (const [value, e] of evaluate(other, env)) yield* match(pattern, value, e);
}

const objectEq = (call) => isEq(call)
  && ((isObjectPattern(call.args[0]) && isObjectPattern(call.args[1]))
    || (isObjectPattern(call.args[0]) && isRefOrCall(call.args[1]))
    || (isObjectPattern(call.args[1]) && isRefOrCall(call.args[0])));

// The envs unifying two terms, pattern against pattern: an unbound var takes the other side's
// value, a pair of arrays or objects unifies element by element, anything else is evaluated and matched.
function* unifyPair(a, b, env) {
  const unbound = (t) => t.kind === 'Var' && !env.isBound(t.name);
  if (unbound(a) || unbound(b)) {
    const [v, other] = unbound(a) ? [a, b] : [b, a];
    for (const [value, e] of evaluate(other, env)) yield e.bind(v.name, value);
    return;
  }
  if (a.kind === 'ArrayTerm' && b.kind === 'ArrayTerm' && a.items.length === b.items.length) {
    yield* unifyPairs(a.items, b.items, env, 0);
    return;
  }
  if (a.kind === 'ObjectTerm' && b.kind === 'ObjectTerm') {
    yield* unifyObjects(a, b, env);
    return;
  }
  for (const [value, e] of evaluate(a, env)) yield* match(b, value, e);
}

function* unifyPairs(as, bs, env, i) {
  if (i === as.length) { yield env; return; }
  for (const e of unifyPair(as[i], bs[i], env)) yield* unifyPairs(as, bs, e, i + 1);
}

// Whether two object keys can pair up: equal scalars, or either side a var to be bound with the pair.
const keysPair = (a, b) => a.kind === 'Var' || b.kind === 'Var'
  || (a.kind === 'Scalar' && b.kind === 'Scalar' && keyOf(a.value) === keyOf(b.value));

function* unifyObjects(a, b, env) {
  if (a.entries.length !== b.entries.length) return;
  const taken = new Set();
  const left = [];
  const right = [];
  for (const [keyA, valueA] of a.entries) {
    let at = -1;
    for (let i = 0; i < b.entries.length && at < 0; i += 1) if (!taken.has(i) && keysPair(keyA, b.entries[i][0])) at = i;
    if (at < 0) return;
    taken.add(at);
    left.push(keyA, valueA);
    right.push(b.entries[at][0], b.entries[at][1]);
  }
  yield* unifyPairs(left, right, env, 0);
}

function* unifyObjectEq(call, env) {
  const [a, b] = call.args;
  if (isObjectPattern(a) && isObjectPattern(b)) yield* unifyObjects(a, b, env);
  else yield* unifyObject(call, env);
}

intercept('literal', 'Expr', (literal, env, next) => {
  if (objectEq(literal.term)) return unifyObjectEq(literal.term, env);
  return next();
});

intercept('node', 'Call', (call, env, next) => {
  if (objectEq(call)) {
    return (function* unified() {
      for (const e of unifyObjectEq(call, env)) yield [true, e];
    })();
  }
  return next();
});

// --- respelling a unification of two patterns for the safety check ---

function varNode(name) { return { kind: 'Var', name, text: name }; }

// An `=` literal with the original call's own fn and target, so the checks see the same call.
function eqLiteral(call, left, right) {
  return { kind: 'Expr', negated: false, with: [], term: { ...call, text: `${left.text} = ${right.text}`, args: [left, right] } };
}

// The variables a unification binds: bare vars and vars inside collection patterns, but never vars
// under a call or a ref, whose safety the checks judge on their own terms.
function collectPatternVars(term, out) {
  if (term === null || typeof term !== 'object') return;
  if (term.kind === 'Var') { out.add(term.name); return; }
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') for (const item of term.items) collectPatternVars(item, out);
  else if (term.kind === 'ObjectTerm') for (const [key, value] of term.entries) { collectPatternVars(key, out); collectPatternVars(value, out); }
}

function keySignature(term) {
  if (term.kind === 'Scalar') return `s:${typeof term.value}:${term.value?.text ?? String(term.value)}`;
  if (term.kind === 'Var') return `v:${term.name}`;
  return null;
}

// Decompose a unification of two collection patterns into the pairwise `=`s it comes down to; false
// when the shapes do not line up (a set has no order to pair by), leaving the `=` as it was.
function decompose(a, b, pairs) {
  if (a.kind === 'ArrayTerm' && b.kind === 'ArrayTerm') {
    if (a.items.length !== b.items.length) return false;
    for (let i = 0; i < a.items.length; i += 1) if (!decompose(a.items[i], b.items[i], pairs)) return false;
    return true;
  }
  if (a.kind === 'ObjectTerm' && b.kind === 'ObjectTerm') {
    if (a.entries.length !== b.entries.length) return false;
    const taken = new Set();
    for (const [key, value] of a.entries) {
      const sig = keySignature(key);
      if (sig === null) return false;
      let at = -1;
      for (let i = 0; i < b.entries.length && at < 0; i += 1) if (!taken.has(i) && keySignature(b.entries[i][0]) === sig) at = i;
      if (at < 0) return false;
      taken.add(at);
      if (!decompose(value, b.entries[at][1], pairs)) return false;
    }
    return true;
  }
  if (a.kind === 'SetTerm' || b.kind === 'SetTerm') return false;
  pairs.push([a, b]);
  return true;
}

const isCollectionTerm = (term) => term.kind === 'ArrayTerm' || term.kind === 'ObjectTerm' || term.kind === 'SetTerm';

// The respelling of one mutual `=`: its pairwise `=`s, plus `v = v` for every pattern variable it
// binds (a pair like `x = y` binds neither side under the check on its own). Null when it does not
// decompose, so the original `=` stands.
function respelledUnification(call) {
  const [a, b] = call.args;
  if (!isCollectionTerm(a) || !isCollectionTerm(b)) return null;
  const pairs = [];
  if (!decompose(a, b, pairs)) return null;
  const self = new Set();
  collectPatternVars(a, self);
  collectPatternVars(b, self);
  const lits = pairs.map(([left, right]) => eqLiteral(call, left, right));
  for (const name of self) lits.push(eqLiteral(call, varNode(name), varNode(name)));
  return lits;
}

function rewriteTerm(term) {
  if (term === null || typeof term !== 'object') return;
  if (term.kind === 'ArrayCompr' || term.kind === 'SetCompr' || term.kind === 'ObjectCompr') rewriteBody(term.body);
  else if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') for (const item of term.items) rewriteTerm(item);
  else if (term.kind === 'ObjectTerm') for (const [key, value] of term.entries) { rewriteTerm(key); rewriteTerm(value); }
  else if (term.kind === 'Call') for (const arg of term.args) rewriteTerm(arg);
  else if (term.kind === 'Ref') { rewriteTerm(term.head); for (const seg of term.path) rewriteTerm(seg); }
}

function rewriteBody(body) {
  for (let i = 0; i < body.length; i += 1) {
    const lit = body[i];
    if (lit.kind === 'Every') rewriteBody(lit.body);
    else if (lit.kind === 'And' || lit.kind === 'Or') { rewriteBody(lit.left); rewriteBody(lit.right); }
    if (lit.kind === 'Expr') {
      rewriteTerm(lit.term);
      const lits = isEq(lit.term) ? respelledUnification(lit.term) : null;
      if (lits !== null) { body.splice(i, 1, ...lits); i += lits.length - 1; }
    }
  }
}

function rewriteRule(rule) {
  rewriteBody(rule.body);
  if (rule.else !== null) rewriteRule(rule.else);
}

spelling((program) => {
  for (const mod of program.modules) for (const rule of mod.rules) rewriteRule(rule);
  rewriteBody(program.query);
});

provideChecks(checkUnsafe, (m, t, q, e) => checkCalls(m, t, q, e, 'kinds'), checkRefs);
