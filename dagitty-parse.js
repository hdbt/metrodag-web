// Reads DAGitty model code, the "dag { ... }" text that dagitty.net shows
// under "Model code" and that dagitty::dagitty() takes in R, and writes it
// (writeDagitty(), at the end).
//
// This is an independent reader written for the metrodag browser demo. It
// contains no DAGitty code. It follows the syntax as dagitty 0.3-4 accepts
// it; tests/dagitty-reference.json records what that version returned for the
// inputs in tests/parser-tests.js.
//
// It only reads what the code says: variables, arrows and the roles written
// in square brackets. It derives nothing from the graph. What it has no use
// for, such as pos="0,1", it keeps, so that writing a graph loses nothing.

export class DagittySyntaxError extends Error {
  constructor(message, index, line, column) {
    super(`${message} (line ${line}, column ${column})`);
    this.name = 'DagittySyntaxError';
    this.detail = message;
    this.index = index;
    this.line = line;
    this.column = column;
  }
}

const GRAPH_TYPES = ['digraph', 'graph', 'pdag', 'dag', 'mag', 'pag'];
// Longer operators first, so that "<->" is not read as "<-".
const EDGE_OPERATORS = ['@-@', '--@', '@--', '@->', '<-@', '<->', '--', '->', '<-'];
// DAGitty's attribute names and the metro_dag() argument each one feeds.
const ROLE_KEYS = {
  exposure: 'exposure', source: 'exposure',
  outcome: 'outcome', target: 'outcome',
  adjusted: 'adjusted',
  latent: 'unobserved', unobserved: 'unobserved',
  selected: 'selected',
};
export const ROLES = ['exposure', 'outcome', 'adjusted', 'unobserved', 'selected'];
// DAGitty refuses these two names for a variable, quoted or not.
const RESERVED = ['graph', 'node'];
const BLANK = ' \t\r\n;';
const QUOTE_HINT = 'Names with spaces, accents or symbols need double quotes, as in "Body mass index".';

class Reader {
  constructor(text) {
    this.text = text;
    this.pos = 0;
    this.nodes = new Map();
    this.extras = new Map();      // attributes of a variable that are no role
    this.settings = new Map();    // settings of the whole graph, such as bb
    this.directed = new Map();
    this.bidirected = new Map();
    this.other = new Map();
    this.notes = [];
  }

  fail(message, index = this.pos) {
    const before = this.text.slice(0, index);
    const line = before.split('\n').length;
    const column = index - (before.lastIndexOf('\n') + 1) + 1;
    throw new DagittySyntaxError(message, index, line, column);
  }

  get atEnd() { return this.pos >= this.text.length; }
  get char() { return this.text[this.pos]; }

  // DAGitty treats a semicolon as white space wherever white space may stand.
  skipBlank() {
    while (!this.atEnd && BLANK.includes(this.char)) this.pos++;
  }

  operatorHere() {
    return EDGE_OPERATORS.find((op) => this.text.startsWith(op, this.pos)) ?? null;
  }

  failUnexpected(expected) {
    if (this.atEnd) this.fail(`The code ends where ${expected} should follow.`);
    const ch = this.char;
    let hint = '';
    if (ch === ',') hint = ' Separate statements with a line break or ";". A comma only separates attributes inside [ ].';
    else if (ch === '/' || ch === '#') hint = ' DAGitty code has no comments.';
    else if (ch === "'") hint = ' Use double quotes around names.';
    else if (ch === '=') hint = ' "=" is only used for attributes such as pos="0,1".';
    else if ('\u2192\u2190\u2194\u27f6\u27f5\u21d2'.includes(ch)) hint = ' Write arrows as -> or <-.';
    else if (/\s/u.test(ch) || ch === '\u200b' || ch === '\ufeff')
      hint = ' This is a special space, such as a non-breaking space from a web page. Replace it with an ordinary space.';
    else if (!'{}[]<>@-"'.includes(ch)) hint = ` ${QUOTE_HINT}`;
    this.fail(`Unexpected ${JSON.stringify(ch)} where ${expected} should stand.${hint}`);
  }

  // A name: a bare word of letters, digits, "_" and ".", which may start with
  // "-", or text in double quotes, where \" stands for a quote.
  readName() {
    const start = this.pos;
    if (this.char === '"') {
      let value = '';
      this.pos++;
      for (;;) {
        if (this.atEnd) this.fail('This double quote is never closed.', start);
        const ch = this.char;
        if (ch === '\\' && this.text[this.pos + 1] === '"') {
          value += '"';
          this.pos += 2;
        } else if (ch === '"') {
          this.pos++;
          break;
        } else if (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f) {
          this.fail('A quoted name cannot contain a line break or a tab. Is a closing double quote missing?', start);
        } else {
          value += ch;
          this.pos++;
        }
      }
      if (value === '') this.fail('A name cannot be empty.', start);
      return { name: value, quoted: true, index: start };
    }
    const bare = /-?[0-9a-zA-Z_.]+/y;
    bare.lastIndex = this.pos;
    const match = bare.exec(this.text);
    if (!match) return null;
    this.pos += match[0].length;
    return { name: match[0], quoted: false, index: start };
  }

  // [key, key=value, ...]: separated by commas, semicolons or white space.
  readAttributes() {
    const start = this.pos;
    this.pos++;
    const attributes = [];
    for (;;) {
      this.skipBlank();
      if (this.atEnd) this.fail('This "[" is never closed with "]".', start);
      if (this.char === ']') {
        this.pos++;
        return attributes;
      }
      const key = this.readName();
      if (!key) this.failUnexpected('an attribute such as exposure, or "]",');
      this.skipBlank();
      let value = null;
      if (this.char === '=') {
        this.pos++;
        this.skipBlank();
        const read = this.readName();
        if (!read) this.failUnexpected('a value');
        value = read.name;
        this.skipBlank();
      }
      attributes.push({ key: key.name, value });
      if (this.char === ',') {
        this.pos++;
        this.skipBlank();
        if (this.char === ',') this.failUnexpected('an attribute or "]"');
      }
    }
  }

  declare(id, scope, attributes = []) {
    if (RESERVED.includes(id.name))
      this.fail('DAGitty does not let a variable be named "graph" or "node".', id.index);
    if (!this.nodes.has(id.name)) {
      this.nodes.set(id.name, new Set());
      this.extras.set(id.name, new Map());
    }
    scope.add(id.name);
    for (const { key, value } of attributes) {
      const role = ROLE_KEYS[key];
      if (role) {
        this.nodes.get(id.name).add(role);
        continue;
      }
      this.extras.get(id.name).set(key, value);
      if (ROLE_KEYS[key.toLowerCase()]) {
        this.notes.push(`${JSON.stringify(key)} on ${id.name} is ignored: DAGitty attributes are lower case, so write ${key.toLowerCase()}.`);
      }
    }
  }

  // One side of an arrow: a name, or a { group } standing for every variable
  // named inside it.
  readEndpoint(scope) {
    if (this.char === '{') {
      const start = this.pos;
      this.pos++;
      const inner = new Set();
      this.readStatements(inner, start);
      this.pos++;
      for (const name of inner) scope.add(name);
      return { names: [...inner], id: null };
    }
    const id = this.readName();
    if (!id) this.failUnexpected('a variable name');
    return { names: [id.name], id };
  }

  addEdges(left, operator, right, scope) {
    for (const side of [left, right]) if (side.id) this.declare(side.id, scope);
    for (const a of left.names) {
      for (const b of right.names) {
        if (operator === '->') this.directed.set(`${a}\u0000${b}`, { from: a, to: b });
        else if (operator === '<-') this.directed.set(`${b}\u0000${a}`, { from: b, to: a });
        else if (operator === '<->') {
          const pair = [a, b].sort();
          this.bidirected.set(pair.join('\u0000'), { a: pair[0], b: pair[1] });
        } else if (operator === '<-@' || operator === '--@') {
          // The mirror images of "@->" and "@--".
          const mirrored = operator === '<-@' ? '@->' : '@--';
          this.other.set(`${b}\u0000${mirrored}\u0000${a}`, { from: b, to: a, operator: mirrored });
        } else this.other.set(`${a}\u0000${operator}\u0000${b}`, { from: a, to: b, operator });
      }
    }
  }

  readStatement(scope) {
    let left = this.readEndpoint(scope);
    this.skipBlank();
    let operator = this.operatorHere();
    if (operator) {
      while (operator) {
        this.pos += operator.length;
        this.skipBlank();
        if (this.atEnd || this.char === '}' || this.char === '[')
          this.failUnexpected(`a variable name after "${operator}"`);
        const right = this.readEndpoint(scope);
        this.addEdges(left, operator, right, scope);
        left = right;
        this.skipBlank();
        operator = this.operatorHere();
      }
      // Attributes after an arrow, such as pos="0.5,0.5", belong to the arrow.
      if (this.char === '[') this.readAttributes();
      return;
    }
    if (!left.id) return;
    if (this.char === '=') {
      // A setting of the whole graph, such as bb="0,0,1,1".
      this.pos++;
      this.skipBlank();
      const value = this.readName();
      if (!value) this.failUnexpected('a value');
      this.settings.set(left.id.name, value.name);
      return;
    }
    const attributes = this.char === '[' ? this.readAttributes() : null;
    // "graph [ ... ]" sets attributes of the whole graph and names no variable.
    if (attributes && !left.id.quoted && left.id.name === 'graph') return;
    this.declare(left.id, scope, attributes ?? []);
  }

  // Statements up to the closing brace of the block opened at `opened`, or
  // up to the end of the code when there is no enclosing brace.
  readStatements(scope, opened = null) {
    for (;;) {
      this.skipBlank();
      if (this.atEnd) {
        if (opened !== null) this.fail('This "{" is never closed with "}".', opened);
        return;
      }
      if (this.char === '}') {
        if (opened === null) this.fail('This "}" closes nothing.');
        return;
      }
      this.readStatement(scope);
    }
  }

  readGraph() {
    this.skipBlank();
    if (this.atEnd) this.fail('There is no code to read. DAGitty model code looks like: dag { A -> B }');
    let type = 'dag';
    let name = null;
    let wrapped = false;
    // "dag {", "dag name {", in any letter case; else a bare list of arrows.
    const start = this.pos;
    const keyword = GRAPH_TYPES.find((word) =>
      this.text.slice(start, start + word.length).toLowerCase() === word &&
      !/[0-9a-zA-Z_.]/.test(this.text[start + word.length] ?? ''));
    if (keyword) {
      this.pos += keyword.length;
      this.skipBlank();
      // A list of arrows may start with a variable called "dag".
      if (!this.operatorHere()) {
        const label = /[0-9a-zA-Z_]+/y;
        label.lastIndex = this.pos;
        const match = label.exec(this.text);
        if (match) {
          name = match[0];
          this.pos += name.length;
          this.skipBlank();
        }
        if (this.char !== '{')
          this.fail(`After "${this.text.slice(start, start + keyword.length)}" and an optional name of letters and digits, the graph must open with "{".`);
        wrapped = true;
        type = keyword;
      }
    }
    const scope = new Set();
    if (wrapped) {
      const opened = this.pos;
      this.pos++;
      this.readStatements(scope, opened);
      this.pos++;
      this.skipBlank();
      if (!this.atEnd) this.fail('There is text after the closing "}". Paste one graph only.');
    } else {
      this.pos = start;
      if (!/->|<-/.test(this.text))
        this.fail('This does not look like DAGitty model code, which looks like: dag { A -> B }', start);
      this.readStatements(scope, null);
    }
    const names = [...this.nodes.keys()];
    const roles = Object.fromEntries(ROLES.map((role) =>
      [role, names.filter((node) => this.nodes.get(node).has(role))]));
    return {
      type,
      name,
      nodes: names,
      edges: [...this.directed.values()],
      bidirected: [...this.bidirected.values()],
      other: [...this.other.values()],
      roles,
      settings: [...this.settings].map(([key, value]) => ({ key, value })),
      attributes: new Map(names.map((node) =>
        [node, [...this.extras.get(node)].map(([key, value]) => ({ key, value }))])),
      notes: this.notes,
    };
  }
}

// Returns { type, name, nodes, edges: [{from, to}], bidirected: [{a, b}],
// other: [{from, to, operator}], roles: {exposure, outcome, adjusted,
// unobserved, selected}, settings: [{key, value}], attributes: a Map from a
// variable to its [{key, value}] that are no role, notes }, or throws a
// DagittySyntaxError.
export function parseDagitty(text) {
  return new Reader(String(text)).readGraph();
}

// How dagitty writes a name: bare if it is a plain word, else in quotes.
function written(name) {
  return /^[0-9a-zA-Z_.]+$/.test(name) ? name : `"${name.replace(/"/g, '\\"')}"`;
}

function compareWritten(a, b) {
  const x = written(a);
  const y = written(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

// The same graph with variables, arrows and roles in the order in which the
// dagitty package lists them, so that metrodag is given what it would read
// from dagitty::dagitty(). The order shows in a figure: it is the order of
// the "Adjusted for" line. dagitty lists whole numbers first, in numeric
// order, then the other names sorted as it writes them; arrows are sorted by
// both ends as written.
export function inDagittyOrder(graph) {
  const whole = (name) => /^(0|[1-9][0-9]*)$/.test(name) && Number(name) < 4294967295;
  const nodes = [
    ...graph.nodes.filter(whole).sort((a, b) => Number(a) - Number(b)),
    ...graph.nodes.filter((name) => !whole(name)).sort(compareWritten),
  ];
  const place = new Map(nodes.map((name, index) => [name, index]));
  const byPlace = (names) => [...names].sort((a, b) => place.get(a) - place.get(b));
  return {
    ...graph,
    nodes,
    edges: [...graph.edges].sort((a, b) => compareWritten(a.from, b.from) || compareWritten(a.to, b.to)),
    roles: Object.fromEntries(ROLES.map((role) => [role, byPlace(graph.roles[role])])),
  };
}

// Why metro_dag() would refuse this graph when read from a dagitty object,
// in the words of metrodag 0.3.0 (R/dagitty.R). The page gives metrodag an
// igraph, so these checks of the DAGitty importer are repeated here.
// Cycles, self-loops and the like are left to metrodag itself.
export function metrodagRefusal(graph) {
  if (graph.type !== 'dag' || graph.other.length)
    return 'MetroDAG imports DAGitty DAGs with directed edges only; undirected and partially directed edges are not supported.';
  if (!graph.nodes.length) return '`graph` must contain at least one node.';
  if (graph.bidirected.length)
    return 'This DAGitty graph contains bidirected arcs. Use `bidirected = "latent"` to draw each arc as an unobserved common cause, or represent those causes explicitly.';
  const seen = new Set();
  for (const role of ROLES) {
    for (const node of graph.roles[role]) {
      if (seen.has(node)) return "DAGitty node roles must be disjoint for MetroDAG's visual annotations.";
      seen.add(node);
    }
  }
  return null;
}

// The word DAGitty itself writes for each role.
const ROLE_WRITTEN = {
  exposure: 'exposure', outcome: 'outcome', adjusted: 'adjusted', unobserved: 'latent', selected: 'selected',
};

// Model code for a graph with directed arrows only, as parseDagitty() returns
// it: the settings of the graph, then one variable on each line with its role
// and its other attributes, then one arrow on each line. Attributes of arrows
// are not kept by the reader and so are not written.
export function writeDagitty(graph) {
  const pair = ({ key, value }) => (value === null ? written(key) : `${written(key)}=${written(value)}`);
  const lines = (graph.settings ?? []).map(pair);
  for (const node of graph.nodes) {
    const inBrackets = [
      ...ROLES.filter((role) => graph.roles[role].includes(node)).map((role) => ROLE_WRITTEN[role]),
      ...(graph.attributes?.get(node) ?? []).map(pair),
    ];
    lines.push(inBrackets.length ? `${written(node)} [${inBrackets.join(',')}]` : written(node));
  }
  for (const { from, to } of graph.edges) lines.push(`${written(from)} -> ${written(to)}`);
  return ['dag {', ...lines.map((line) => `  ${line}`), '}'].join('\n');
}
