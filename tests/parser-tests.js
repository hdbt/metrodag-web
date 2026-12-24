// Tests of the demo's DAGitty reader.
//
// Part 1 compares it with dagitty itself: tests/dagitty-reference.json holds
// what the dagitty R package returned for every input in tests/probes.json
// (made by tests/make-reference.R). The reader must return the same
// variables, arrows and roles, and must refuse what dagitty refuses.
// Part 2 checks the reader's own messages and the checks made for metrodag.
//
// Run with Deno from the repository root:
//   deno run --allow-read browser-demo/tests/parser-tests.js
// or open tests/index.html from a local server.

import { parseDagitty, metrodagRefusal, inDagittyOrder, DagittySyntaxError, ROLES } from '../dagitty-parse.js';

// Inputs that dagitty accepts and this reader refuses, on purpose.
const STRICTER = new Map([
  ['dag { "" -> B }', 'an empty name'],
  ['dag "my graph" { A -> B }', 'dagitty makes variables called dag and my graph'],
  ['dag my.graph { A -> B }', 'dagitty makes variables called dag and my.graph'],
  ['dag x y { A -> B }', 'dagitty makes variables called dag, x and y'],
  ['dag { A -> B } trailing', 'dagitty makes variables called dag and trailing'],
  ['dag{A->B}dag', 'dagitty makes a variable called dag'],
  ['dag', 'dagitty returns an empty graph'],
  ['dag {', 'dagitty returns an empty graph'],
  ['A -- B', 'dagitty returns an empty graph'],
  ['A B', 'dagitty returns an empty graph'],
  ['x', 'dagitty returns an empty graph'],
  ['', 'dagitty returns an empty graph'],
  ['   ', 'dagitty returns an empty graph'],
  ['X E @0.1,0.2\nY O\n\nX Y', "DAGitty's old format"],
]);

const SYMMETRIC = ['<->', '--', '@-@'];

function sorted(values) {
  return [...values].sort();
}

function edgeKeys(edges) {
  return sorted(edges.map(({ from, operator, to }) => {
    const [a, b] = SYMMETRIC.includes(operator) ? sorted([from, to]) : [from, to];
    return JSON.stringify([a, operator, b]);
  }));
}

function describe(graph) {
  return {
    type: graph.type,
    nodes: sorted(graph.nodes),
    edges: edgeKeys([
      ...graph.edges.map(({ from, to }) => ({ from, operator: '->', to })),
      ...graph.bidirected.map(({ a, b }) => ({ from: a, operator: '<->', to: b })),
      ...graph.other,
    ]),
    exposure: sorted(graph.roles.exposure),
    outcome: sorted(graph.roles.outcome),
    adjusted: sorted(graph.roles.adjusted),
    unobserved: sorted(graph.roles.unobserved),
    selected: sorted(graph.roles.selected),
  };
}

function describeReference(result) {
  return {
    type: result.type,
    nodes: sorted(result.nodes),
    edges: edgeKeys(result.edges),
    exposure: sorted(result.exposure),
    outcome: sorted(result.outcome),
    adjusted: sorted(result.adjusted),
    unobserved: sorted(result.unobserved),
    selected: sorted(result.selected),
  };
}

function attempt(code) {
  try {
    return { graph: parseDagitty(code) };
  } catch (error) {
    if (!(error instanceof DagittySyntaxError)) throw error;
    return { error };
  }
}

export async function runTests() {
  const reference = await (await fetch(new URL('./dagitty-reference.json', import.meta.url))).json();
  const failures = [];
  let checks = 0;
  const check = (ok, label, detail = '') => {
    checks++;
    if (!ok) failures.push(detail ? `${label}: ${detail}` : label);
  };

  // Part 1: against dagitty.
  let same = 0;
  for (const { code, result } of reference.results) {
    const mine = attempt(code);
    const label = JSON.stringify(code);
    if (result.error !== undefined) {
      check(Boolean(mine.error), label, 'dagitty refuses this, the reader accepts it');
    } else if (STRICTER.has(code)) {
      check(Boolean(mine.error), label, `the reader should refuse this (${STRICTER.get(code)})`);
    } else if (mine.error) {
      check(false, label, `dagitty accepts this, the reader says: ${mine.error.message}`);
    } else {
      const a = JSON.stringify(describe(mine.graph));
      const b = JSON.stringify(describeReference(result));
      check(a === b, label, `reader ${a} but dagitty ${b}`);
      if (a === b) same++;
      // The order in which dagitty lists things, which metrodag then keeps.
      const ordered = inDagittyOrder(mine.graph);
      const order = JSON.stringify([ordered.nodes, ordered.edges.map(({ from, to }) => [from, to]),
        ...ROLES.map((role) => ordered.roles[role])]);
      const expected = JSON.stringify([result.nodes,
        result.edges.filter((edge) => edge.operator === '->').map(({ from, to }) => [from, to]),
        ...ROLES.map((role) => result[role])]);
      check(order === expected, `order of ${label}`, `reader ${order} but dagitty ${expected}`);
    }
  }
  for (const code of STRICTER.keys())
    check(reference.results.some((entry) => entry.code === code), JSON.stringify(code), 'listed as stricter but not in probes.json');

  // Part 2: the reader's own behaviour.
  const position = (code) => {
    const { error } = attempt(code);
    return error ? `${error.line}:${error.column}` : 'accepted';
  };
  check(position('dag {\n  A -> B,\n  B -> C\n}') === '2:9', 'position of a stray comma', position('dag {\n  A -> B,\n  B -> C\n}'));
  check(position('dag { "A -> B }') === '1:7', 'position of an unclosed quote', position('dag { "A -> B }'));
  check(position('dag {\nA -> B') === '1:5', 'position of an unclosed brace', position('dag {\nA -> B'));
  check(position('dag { A [exposure }') === '1:19', 'position of a brace inside brackets', position('dag { A [exposure }'));
  check(position('dag { A [exposure') === '1:9', 'position of an unclosed bracket', position('dag { A [exposure'));
  const message = (code) => attempt(code).error?.message ?? '';
  check(/no comments/.test(message('dag { A -> B // why }')), 'hint for a comment', message('dag { A -> B // why }'));
  check(/double quotes/.test(message('dag { Body mass -> Été }')), 'hint for an accent', message('dag { Body mass -> Été }'));
  check(/special space/.test(message('dag { A\u00a0-> B }')), 'hint for a non-breaking space', message('dag { A\u00a0-> B }'));
  check(/Write arrows as/.test(message('dag { A \u2192 B }')), 'hint for a typed arrow', message('dag { A \u2192 B }'));
  check(/graph.*node/.test(message('dag { node -> B }')), 'message for a reserved name', message('dag { node -> B }'));
  check(/does not look like/.test(message('A B C')), 'message for text without arrows', message('A B C'));

  const order = parseDagitty('dag { Z [adjusted] X [exposure] Y [outcome] Z -> X -> Y <- Z }');
  check(JSON.stringify(order.nodes) === '["Z","X","Y"]', 'variables keep the order they are first named in', JSON.stringify(order.nodes));
  check(order.edges.length === 3 && order.name === null, 'chain of three arrows');
  check(parseDagitty('dag G { A -> B }').name === 'G', 'graph name');
  const notes = parseDagitty('dag { A [Exposure] B [outcome] A -> B }');
  check(notes.notes.length === 1 && /lower case/.test(notes.notes[0]) && notes.roles.exposure.length === 0,
    'note for a role written with a capital', JSON.stringify(notes.notes));
  check(parseDagitty('dag { A [pos="1,2", exposure] }').notes.length === 0, 'no note for pos');

  const refusal = (code) => metrodagRefusal(parseDagitty(code));
  check(refusal('dag { A [exposure] B [outcome] A -> B }') === null, 'a plain DAG passes');
  check(/directed edges only/.test(refusal('digraph { A -> B }') ?? ''), 'digraph is refused');
  check(/directed edges only/.test(refusal('dag { A -- B }') ?? ''), 'undirected edge is refused');
  check(/directed edges only/.test(refusal('dag { A @-> B }') ?? ''), 'circle arrow is refused');
  check(/bidirected arcs/.test(refusal('dag { A <-> B }') ?? ''), 'bidirected arc is refused');
  check(/at least one node/.test(refusal('dag { }') ?? ''), 'empty graph is refused');
  check(/disjoint/.test(refusal('dag { A [exposure, outcome] B }') ?? ''), 'two roles on one variable are refused');
  check(/disjoint/.test(refusal('dag { A [latent] A [adjusted] }') ?? ''), 'roles given in two statements are refused');
  // Cycles and self-loops are metrodag's to refuse.
  check(refusal('dag { A -> B -> A }') === null && refusal('dag { A -> A }') === null, 'cycles are left to metrodag');

  return { checks, failures, same, inputs: reference.results.length, dagitty: reference.dagitty, stricter: STRICTER.size };
}

function report({ checks, failures, same, inputs, dagitty, stricter }) {
  const lines = [
    `${inputs} inputs compared with dagitty ${dagitty}: ${same} read identically, ` +
      `${inputs - same - stricter} refused by both, ${stricter} refused by the reader only (listed in the test file).`,
    `${checks} checks, ${failures.length} failed.`,
    ...failures.map((failure) => `FAILED ${failure}`),
  ];
  return lines.join('\n');
}

if (typeof Deno !== 'undefined') {
  const result = await runTests();
  console.log(report(result));
  if (result.failures.length) Deno.exit(1);
} else if (typeof document !== 'undefined') {
  const result = await runTests();
  const output = document.getElementById('output');
  output.textContent = report(result);
  output.dataset.failed = String(result.failures.length);
}
