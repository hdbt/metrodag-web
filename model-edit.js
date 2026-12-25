// The changes the form on the page makes to a model: add or remove a
// variable, give it a role, add or remove an arrow. Each takes a graph as
// parseDagitty() returns it and returns a new one, or throws an Error whose
// message is meant for the person at the form. codeFor() turns the result
// back into DAGitty model code.
//
// Like the reader, this only records what is said. It checks no cycle and
// derives nothing from the graph; metrodag refuses a cycle in its own words.

import { parseDagitty, writeDagitty, DagittySyntaxError, ROLES } from './dagitty-parse.js';

export function emptyGraph() {
  return {
    type: 'dag',
    name: null,
    nodes: [],
    edges: [],
    bidirected: [],
    other: [],
    roles: Object.fromEntries(ROLES.map((role) => [role, []])),
    settings: [],
    attributes: new Map(),
    notes: [],
  };
}

function copy(graph) {
  return {
    ...graph,
    nodes: [...graph.nodes],
    edges: graph.edges.map(({ from, to }) => ({ from, to })),
    roles: Object.fromEntries(ROLES.map((role) => [role, [...graph.roles[role]]])),
    settings: [...(graph.settings ?? [])],
    attributes: new Map(graph.attributes ?? []),
  };
}

// The role of a variable, or '' if it has none.
export function roleOf(graph, name) {
  return ROLES.find((role) => graph.roles[role].includes(name)) ?? '';
}

export function withVariable(graph, name) {
  const clean = String(name).trim();
  if (!clean) throw new Error('Give the new variable a name.');
  if (/[\u0000-\u001f\u007f]/.test(clean)) throw new Error('A name cannot contain a tab or a line break.');
  if (clean === 'graph' || clean === 'node') throw new Error('DAGitty does not let a variable be named "graph" or "node".');
  if (graph.nodes.includes(clean)) throw new Error(`There is a variable called ${clean} already.`);
  const next = copy(graph);
  next.nodes.push(clean);
  return next;
}

// Removes the variable and every arrow that starts or ends at it.
export function withoutVariable(graph, name) {
  const next = copy(graph);
  next.nodes = next.nodes.filter((node) => node !== name);
  next.edges = next.edges.filter(({ from, to }) => from !== name && to !== name);
  for (const role of ROLES) next.roles[role] = next.roles[role].filter((node) => node !== name);
  next.attributes.delete(name);
  return next;
}

// Gives the variable this role in place of the one it has; '' takes it away.
export function withRole(graph, name, role) {
  if (role !== '' && !ROLES.includes(role)) throw new Error(`There is no role called ${role}.`);
  const next = copy(graph);
  const roles = new Map(next.nodes.map((node) => [node, node === name ? role : roleOf(graph, node)]));
  for (const each of ROLES) next.roles[each] = next.nodes.filter((node) => roles.get(node) === each);
  return next;
}

export function withArrow(graph, from, to) {
  if (!graph.nodes.includes(from) || !graph.nodes.includes(to)) throw new Error('Choose the two variables of the arrow.');
  if (from === to) throw new Error('An arrow needs two different variables.');
  if (graph.edges.some((edge) => edge.from === from && edge.to === to))
    throw new Error(`The arrow from ${from} to ${to} is there already.`);
  const next = copy(graph);
  next.edges.push({ from, to });
  return next;
}

export function withoutArrow(graph, from, to) {
  const next = copy(graph);
  next.edges = next.edges.filter((edge) => !(edge.from === from && edge.to === to));
  return next;
}

function same(read, graph) {
  const list = (values) => JSON.stringify(values);
  return list(read.nodes) === list(graph.nodes) &&
    list(read.edges.map(({ from, to }) => [from, to])) === list(graph.edges.map(({ from, to }) => [from, to])) &&
    ROLES.every((role) => list(read.roles[role]) === list(graph.roles[role]));
}

// The model code for a graph: nothing for a graph without variables. The
// code is read back, so that what is put in the code box is sure to mean
// the graph it was written from.
export function codeFor(graph) {
  if (!graph.nodes.length) return '';
  const code = writeDagitty(graph);
  let read;
  try {
    read = parseDagitty(code);
  } catch (error) {
    if (!(error instanceof DagittySyntaxError)) throw error;
    read = null;
  }
  if (!read || !same(read, graph)) throw new Error('That name cannot be written in DAGitty model code.');
  return code;
}
