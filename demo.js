// The metrodag browser demo: reads the DAGitty code in the page, and has R
// (webR, in a web worker) lay the diagram out and write the figure.

import { parseDagitty, metrodagRefusal, inDagittyOrder, DagittySyntaxError, ROLES } from './dagitty-parse.js';
import { emptyGraph, roleOf, withVariable, withoutVariable, withRole, withArrow, withoutArrow, codeFor } from './model-edit.js';

const WEBR_VERSION = '0.6.1';
const WEBR_MODULE = `https://webr.r-wasm.org/v${WEBR_VERSION}/webr.mjs`;
// Compiled packages come from webR's own repository, which matches this webR
// version. ragg and svglite are there so that no Cairo device is used; see
// demo.R.
const PACKAGES = ['igraph', 'ggplot2', 'gtable', 'ragg', 'svglite'];
// The CRAN release, as built for WebAssembly by R-universe. The page serves
// its own copy (pkg/), because R-universe keeps only the current version.
const METRODAG = {
  version: '0.3.0',
  url: new URL('./pkg/metrodag_0.3.0.tgz', import.meta.url).href,
};
const MIME = { png: 'image/png', svg: 'image/svg+xml', pdf: 'application/pdf', tiff: 'image/tiff' };
const PRESET_MM = { single: 85, 1.5: 120, double: 180 };
const ROLE_WORDS = {
  exposure: 'Exposure', outcome: 'Outcome', adjusted: 'Adjusted', unobserved: 'Unobserved', selected: 'Selected',
};
const PNG_DPI = 600;

const $ = (id) => document.getElementById(id);
const el = {
  code: $('code'), summary: $('code-summary'), width: $('width'), customField: $('custom-width-field'),
  custom: $('custom-width'), style: $('style'), direction: $('direction'), draw: $('draw'), stop: $('stop'),
  status: $('status'), elapsed: $('elapsed'), problem: $('problem'), advice: $('advice'), preview: $('preview'),
  figure: $('figure'), caption: $('caption'), outdated: $('outdated'), placeholder: $('placeholder'),
  warnings: $('warnings'),
  downloads: $('downloads'), downloadStatus: $('download-status'), pdfNote: $('pdf-note'), inR: $('in-r'),
  rCode: $('r-code'), versions: $('versions'),
  builderOff: $('builder-off'), builderOn: $('builder-on'), builderMessage: $('builder-message'),
  variables: $('variables'), addVariable: $('add-variable'), variableName: $('variable-name'),
  arrows: $('arrows'), addArrow: $('add-arrow'), arrowFrom: $('arrow-from'), arrowTo: $('arrow-to'),
  clearModel: $('clear-model'),
};

let webR = null;
let generation = 0;      // raised whenever R is started again; older results are dropped
let ready = false;
let busy = false;
let pdfOffered = true;
let untouched = true;    // the example has not been edited
let drawnOnce = false;   // the example is drawn by itself once, when R is first ready
let shown = null;        // the figure on screen: { blobs, url, widthMm, heightMm, timing }

const timings = {};      // seconds after opening the page: webR, packages, ready, figure

class Outdated extends Error {}

function mark(step) {
  if (!(step in timings)) timings[step] = Math.round(performance.now() / 100) / 10;
}

// ---- status line ----------------------------------------------------------

let clock = null;
function setStatus(text, running = false) {
  el.status.textContent = text;
  if (running && clock === null) {
    const started = performance.now();
    const tick = () => { el.elapsed.textContent = `${Math.round((performance.now() - started) / 1000)} s`; };
    tick();
    clock = setInterval(tick, 1000);
  } else if (!running) {
    clearInterval(clock);
    clock = null;
    el.elapsed.textContent = '';
  }
}

function refreshButtons() {
  el.draw.disabled = !ready || busy;
  el.stop.hidden = !(ready && busy);
  for (const button of el.downloads.querySelectorAll('button')) {
    button.disabled = !ready || busy;
    if (button.dataset.format === 'pdf') button.hidden = !pdfOffered;
  }
  el.pdfNote.hidden = !pdfOffered;
}

// ---- reading the form -----------------------------------------------------

function list(names) {
  return names.join(', ');
}

function describe(graph) {
  const parts = [`${graph.nodes.length} ${graph.nodes.length === 1 ? 'variable' : 'variables'}`,
    `${graph.edges.length} ${graph.edges.length === 1 ? 'arrow' : 'arrows'}`];
  const roles = ROLES.filter((role) => graph.roles[role].length)
    .map((role) => `${ROLE_WORDS[role]}: ${list(graph.roles[role])}`);
  return `${parts.join(', ')}. ${roles.length ? `${roles.join('. ')}.` : 'No roles are declared.'}`;
}

// The code and settings as they stand, with the reason they cannot be drawn,
// if there is one.
function readForm() {
  const form = { code: el.code.value, style: el.style.value, direction: el.direction.value };
  if (!form.code.trim()) {
    form.problem = 'Paste DAGitty model code, such as dag { A -> B }, or add variables below.';
    return form;
  }
  try {
    // In dagitty's order, so that R gets what dagitty::dagitty() would give it.
    form.graph = inDagittyOrder(parseDagitty(form.code));
  } catch (error) {
    if (!(error instanceof DagittySyntaxError)) throw error;
    form.problem = `The code could not be read. ${error.message}`;
    return form;
  }
  form.problem = metrodagRefusal(form.graph);
  if (form.problem && form.graph.bidirected.length)
    form.problem += '\n\nThis page cannot set `bidirected`. Write the common cause out instead, for example: U [latent]  U -> A  U -> B';
  if (el.width.value === 'custom') {
    const mm = Number(el.custom.value);
    if (!Number.isFinite(mm) || mm < 40 || mm > 400) {
      form.problem ??= 'Give a width between 40 and 400 mm.';
    }
    form.width = String(mm);
    form.widthMm = mm;
  } else {
    form.width = el.width.value;
    form.widthMm = PRESET_MM[el.width.value];
  }
  return form;
}

function showSummary() {
  const form = readForm();
  el.summary.classList.toggle('bad', Boolean(form.problem));
  if (!form.graph) el.summary.textContent = form.problem;
  else el.summary.textContent = [describe(form.graph), ...form.graph.notes, form.problem ?? ''].join(' ').trim();
}

// ---- the form -------------------------------------------------------------
// The model as lists of variables and arrows. The code box stays the one
// place where the model is kept: the lists show what is read from it, and a
// change made in them is written back as code.

// The graph in the code box, or why the lists cannot show it.
function formGraph() {
  if (!el.code.value.trim()) return { graph: emptyGraph() };
  let graph;
  try {
    graph = parseDagitty(el.code.value);
  } catch (error) {
    if (!(error instanceof DagittySyntaxError)) throw error;
    return { off: 'These lists follow the code again once it can be read.' };
  }
  if (graph.nodes.length && metrodagRefusal(graph))
    return { off: 'These lists show directed arrows and one role for each variable only. Change the code above.' };
  return { graph };
}

const keyOf = (...parts) => JSON.stringify(parts);

function focusKey(key) {
  const target = [...el.builderOn.querySelectorAll('[data-key]')].find((node) => node.dataset.key === key);
  target?.focus();
  return Boolean(target);
}

// Makes one change to the model: `edit` takes the graph and returns the new
// one. Afterwards the control called `focus` has the keyboard, or `otherwise`
// if that control is gone.
function change(edit, focus = null, otherwise = null) {
  const { graph } = formGraph();
  if (!graph) return false;
  let code;
  try {
    code = codeFor(edit(graph));
  } catch (error) {
    el.builderMessage.textContent = error.message;
    return false;
  }
  el.builderMessage.textContent = '';
  clearTimeout(pending);
  el.code.value = code;
  untouched = false;
  markOutdated();
  showSummary();
  renderForm();
  if (!(focus && focusKey(focus))) otherwise?.focus();
  return true;
}

function row(text, ...controls) {
  const item = document.createElement('li');
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = text;
  const tools = document.createElement('span');
  tools.className = 'tools';
  tools.append(...controls);
  item.append(name, tools);
  return item;
}

function emptyRow(text) {
  const item = document.createElement('li');
  item.className = 'none';
  item.textContent = text;
  return item;
}

function removeButton(label, key, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'small';
  button.textContent = 'Remove';
  button.setAttribute('aria-label', label);
  button.dataset.key = key;
  button.addEventListener('click', onClick);
  return button;
}

// The key of the row that takes the place of row `index` when it is removed.
const neighbour = (keys, index) => keys[index + 1] ?? keys[index - 1] ?? null;

function renderForm() {
  const focused = document.activeElement?.dataset?.key;
  const { graph, off } = formGraph();
  el.builderOff.textContent = off ?? '';
  el.builderOff.hidden = !off;
  el.builderOn.hidden = Boolean(off);
  if (off) return;

  const variableKeys = graph.nodes.map((name) => keyOf('remove', name));
  el.variables.replaceChildren(...graph.nodes.map((name, index) => {
    const role = document.createElement('select');
    role.setAttribute('aria-label', `Role of ${name}`);
    role.dataset.key = keyOf('role', name);
    role.add(new Option('No role', ''));
    for (const each of ROLES) role.add(new Option(ROLE_WORDS[each], each));
    role.value = roleOf(graph, name);
    role.addEventListener('change', () => change((now) => withRole(now, name, role.value), role.dataset.key));
    const remove = removeButton(`Remove ${name}`, variableKeys[index],
      () => change((now) => withoutVariable(now, name), neighbour(variableKeys, index), el.variableName));
    return row(name, role, remove);
  }));
  if (!graph.nodes.length) el.variables.append(emptyRow('No variables yet.'));

  const arrowKeys = graph.edges.map(({ from, to }) => keyOf('remove', from, to));
  el.arrows.replaceChildren(...graph.edges.map(({ from, to }, index) => {
    const remove = removeButton(`Remove the arrow from ${from} to ${to}`, arrowKeys[index],
      () => change((now) => withoutArrow(now, from, to), neighbour(arrowKeys, index), el.arrowFrom));
    return row(`${from} \u2192 ${to}`, remove);
  }));
  if (!graph.edges.length) el.arrows.append(emptyRow('No arrows yet.'));

  // The two menus keep what was chosen, as long as that variable is there.
  const few = graph.nodes.length < 2;
  [el.arrowFrom, el.arrowTo].forEach((menu, place) => {
    const chosen = graph.nodes.includes(menu.value) ? menu.value : graph.nodes[place] ?? '';
    menu.replaceChildren(...graph.nodes.map((name) => new Option(name, name)));
    menu.value = chosen;
    menu.disabled = few;
  });
  el.addArrow.querySelector('button').disabled = few;
  el.clearModel.disabled = !graph.nodes.length;
  if (focused) focusKey(focused);
}

// R code that draws the same figure from the same DAGitty code.
function rCode(form) {
  let dashes = '';
  while (form.code.includes(`)${dashes}"`)) dashes += '-';
  const options = [];
  if (form.direction !== 'right') options.push(`direction = "${form.direction}"`);
  if (form.style !== 'publication') options.push(`style = "${form.style}"`);
  const width = form.width in PRESET_MM ? `"${form.width}"` : form.width;
  return [
    'install.packages(c("metrodag", "dagitty"))',
    'library(metrodag)',
    `dag <- dagitty::dagitty(r"${dashes}(${form.code.trim()})${dashes}")`,
    `figure <- metro_dag(${['dag', ...options].join(', ')})`,
    `save_metro_dag("figure.pdf", figure, width = ${width})`,
  ].join('\n');
}

// ---- talking to R ---------------------------------------------------------

// webR hands back vectors and lists as trees; turn them into arrays and
// plain objects. Every R vector becomes an array, also one of length one.
function fromR(tree) {
  if (tree === null || tree === undefined || tree.type === 'null') return null;
  if (tree.type === 'list') {
    if (tree.names) return Object.fromEntries(tree.names.map((name, i) => [name, fromR(tree.values[i])]));
    return tree.values.map(fromR);
  }
  return tree.values;
}

const first = (value) => (Array.isArray(value) ? value[0] : value);

// Calls one of the functions of demo.R. Arrays in `input` must not be empty.
async function callR(name, input) {
  const instance = webR;
  const mine = generation;
  const shelter = await new instance.Shelter();
  try {
    let call = `demo_call(${name})`;
    if (input !== undefined) {
      // A named list; a bare object would be taken for a data frame.
      await instance.objs.globalEnv.bind('demo_input', await new shelter.RList(input));
      call = `demo_call(${name}, demo_input)`;
    }
    const result = await shelter.evalR(call, { captureStreams: false, captureConditions: false });
    const value = fromR(await result.toJs());
    if (mine !== generation) throw new Outdated();
    return value;
  } finally {
    shelter.purge().catch(() => {});
  }
}

// R's messages: used for progress while packages download, kept for debugging.
async function readConsole(instance, mine) {
  let packages = 0;
  window.metrodagDemoLog = [];
  while (mine === generation) {
    let output;
    try { output = await instance.read(); } catch { return; }
    if (output.type === 'closed') return;
    if (output.type !== 'stdout' && output.type !== 'stderr') continue;
    const line = String(output.data);
    window.metrodagDemoLog.push(line);
    const download = /^Downloading webR package: (.+)$/.exec(line);
    if (download && !ready && mine === generation) {
      packages++;
      setStatus(`Downloading R packages: ${download[1]} (${packages})`, true);
    }
  }
}

async function startR(restarted = false) {
  const mine = ++generation;
  ready = false;
  busy = false;
  refreshButtons();
  setStatus(restarted ? 'Starting R again…' : 'Starting R in your browser…', true);
  try {
    const { WebR } = await import(WEBR_MODULE);
    const instance = new WebR();
    webR = instance;
    await instance.init();
    if (mine !== generation) return;
    mark('webR');
    readConsole(instance, mine);
    const quiet = { captureStreams: false, captureConditions: false };
    setStatus('Downloading R packages…', true);
    await instance.evalRVoid(`webr::install(c(${PACKAGES.map((name) => JSON.stringify(name)).join(', ')}))`, quiet);
    if (mine !== generation) return;
    setStatus(`Downloading metrodag ${METRODAG.version}…`, true);
    // Run like this, webR prints an R error and carries on. So R hands back
    // the version it finds, or the error, and the check is made here.
    const found = await instance.evalRString(`local(tryCatch({
      archive <- tempfile(fileext = ".tgz")
      utils::download.file(${JSON.stringify(METRODAG.url)}, archive, quiet = TRUE)
      utils::untar(archive, exdir = .libPaths()[1], tar = "internal")
      as.character(utils::packageVersion("metrodag"))
    }, error = function(e) paste("error:", conditionMessage(e))))`, quiet);
    if (mine !== generation) return;
    if (found.startsWith('error:')) throw new Error(`metrodag ${METRODAG.version} could not be installed (${found.slice(7)}).`);
    if (found !== METRODAG.version) throw new Error(`Expected metrodag ${METRODAG.version} and found ${found}.`);
    mark('packages');
    setStatus('Loading metrodag…', true);
    const source = await fetch(new URL('./demo.R', import.meta.url));
    if (!source.ok) throw new Error(`demo.R could not be loaded (${source.status}).`);
    await instance.evalRVoid(await source.text(), quiet);
    const setup = await callR('demo_setup');
    if (!first(setup.ok)) throw new Error(first(setup.message));
    pdfOffered = Boolean(first(setup.pdf));
    el.versions.textContent =
      `This page draws with metrodag ${first(setup.metrodag)} on R ${first(setup.r)} (webR ${WEBR_VERSION}).`;
    ready = true;
    mark('ready');
    refreshButtons();
    setStatus('R is ready.');
    if (untouched && !drawnOnce) draw();
  } catch (error) {
    if (mine !== generation || error instanceof Outdated) return;
    console.error(error);
    setStatus(`R could not start: ${error.message} Reload the page to try again.`);
  }
}

// R cannot be interrupted on a page without cross-origin isolation, so
// stopping means starting a new R. Layouts kept by the old one are lost.
function stopR() {
  const old = webR;
  generation++;
  try { old?.close(); } catch { /* already gone */ }
  startR(true);
}

// ---- drawing --------------------------------------------------------------

function clearMessages() {
  el.problem.hidden = true;
  el.problem.textContent = '';
  el.advice.hidden = true;
  el.advice.replaceChildren();
  el.warnings.hidden = true;
  el.warnings.replaceChildren();
  el.downloadStatus.textContent = '';
}

function showProblem(text) {
  el.problem.textContent = text;
  el.problem.hidden = false;
  el.placeholder.hidden = true;
}

function showWarnings(warnings) {
  const items = (warnings ?? []).filter(Boolean);
  el.warnings.replaceChildren(...items.map((text) => {
    const item = document.createElement('li');
    item.textContent = text;
    return item;
  }));
  el.warnings.hidden = items.length === 0;
}

// The figure on screen no longer shows what the form says.
function markOutdated(changed = true) {
  if (!shown) return;
  el.preview.classList.add('stale');
  el.outdated.hidden = !changed;
}

function hideFigure() {
  if (shown) URL.revokeObjectURL(shown.url);
  shown = null;
  el.preview.classList.remove('stale');
  el.outdated.hidden = true;
  el.preview.hidden = true;
  el.downloads.hidden = true;
  el.inR.hidden = true;
}

function showAdvice(advice) {
  const text = document.createElement('p');
  const width = first(advice.width);
  const height = first(advice.height);
  text.style.margin = '0';
  text.textContent = first(advice.text) || 'diagnose_metro_dag() suggests no size for this figure.';
  el.advice.replaceChildren(text);
  if (Number.isFinite(width)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `Draw at ${width} mm`;
    button.addEventListener('click', () => {
      el.width.value = 'custom';
      el.custom.value = String(width);
      el.customField.hidden = false;
      draw();
    });
    el.advice.append(button);
  }
  if (Number.isFinite(height)) {
    const note = document.createElement('p');
    note.style.margin = '0.5rem 0 0';
    note.textContent = 'This page does not set a height. In R, give save_metro_dag() the height as well.';
    el.advice.append(note);
  }
  el.advice.hidden = false;
}

const seconds = (value) => `${Number(first(value)).toFixed(1)} s`;

// The figure is shown at its printed width unless the screen is narrower.
function showCaption() {
  if (!shown || !shown.widthMm) return;
  const printed = shown.widthMm * (96 / 25.4);
  const scaled = el.figure.getBoundingClientRect().width < printed * 0.98;
  el.caption.textContent = `${shown.widthMm} × ${shown.heightMm} mm, ` +
    `${scaled ? 'scaled down to fit this screen' : 'shown at print size'}. ${shown.timing}`;
}

async function draw() {
  if (!ready || busy) return;
  drawnOnce = true;
  const form = readForm();
  clearMessages();
  if (form.problem) {
    hideFigure();
    showProblem(form.problem);
    setStatus('No figure.');
    return;
  }
  const mine = generation;
  busy = true;
  refreshButtons();
  markOutdated(false);
  try {
    const graph = form.graph;
    const input = { nodes: graph.nodes, direction: form.direction };
    if (graph.edges.length) {
      input.from = graph.edges.map((edge) => edge.from);
      input.to = graph.edges.map((edge) => edge.to);
    }
    setStatus('Laying out the diagram. This is the slow step.', true);
    const layout = await callR('demo_layout', input);
    if (!first(layout.ok)) {
      hideFigure();
      showProblem(first(layout.message));
      setStatus('No figure.');
      return;
    }
    const figure = { width: form.width, style: form.style };
    for (const role of ROLES) if (graph.roles[role].length) figure[role] = graph.roles[role];
    setStatus(`Drawing at ${form.widthMm} mm and checking that everything fits.`, true);
    const drawn = await callR('demo_render', figure);
    if (!first(drawn.ok)) {
      hideFigure();
      showProblem(first(drawn.message));
      showWarnings(drawn.warnings);
      if (first(drawn.too_small)) {
        setStatus('Asking diagnose_metro_dag() which size fits.', true);
        showAdvice(await callR('demo_advice'));
      }
      setStatus('No figure at this width.');
      return;
    }
    const png = new Blob([await webR.FS.readFile(first(drawn.file))], { type: MIME.png });
    if (mine !== generation) return;
    hideFigure();
    shown = { blobs: { png }, url: URL.createObjectURL(png) };
    el.figure.alt = `Causal diagram drawn by metrodag. ${describe(graph)}`;
    el.caption.textContent = '';
    const figureShown = shown;
    el.figure.onload = () => {
      figureShown.widthMm = form.widthMm;
      figureShown.heightMm = Math.round((el.figure.naturalHeight / PNG_DPI) * 25.4);
      figureShown.timing = (first(layout.stored) ? 'Layout kept from before; ' : `Laid out in ${seconds(layout.seconds)}; `) +
        `drawn in ${seconds(drawn.seconds)}.`;
      el.figure.style.width = `${form.widthMm}mm`;
      showCaption();
      mark('figure');
    };
    el.figure.src = shown.url;
    el.rCode.textContent = rCode(form);
    el.placeholder.hidden = true;
    el.preview.hidden = false;
    el.downloads.hidden = false;
    el.inR.hidden = false;
    showWarnings(drawn.warnings);
    setStatus('Done.');
  } catch (error) {
    if (mine !== generation || error instanceof Outdated) return;
    // An error thrown here is not an R error (those come back as messages):
    // the R session itself has failed, so start a new one.
    console.error(error);
    hideFigure();
    showProblem(`R stopped unexpectedly (${error.message}). It is being started again; then draw once more.`);
    stopR();
  } finally {
    if (mine === generation) {
      busy = false;
      refreshButtons();
    }
  }
}

function save(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

async function download(format) {
  if (!ready || busy || !shown) return;
  const figure = shown;
  const mine = generation;
  const name = format.toUpperCase();
  el.downloadStatus.textContent = '';
  if (!figure.blobs[format]) {
    busy = true;
    refreshButtons();
    setStatus(`Writing ${name} and checking it on its own device.`, true);
    try {
      const written = await callR('demo_export', { format });
      if (!first(written.ok)) {
        el.downloadStatus.textContent = `${name} was not written. ${first(written.message)}`;
        setStatus('Done.');
        return;
      }
      figure.blobs[format] = new Blob([await webR.FS.readFile(first(written.file))], { type: MIME[format] });
      const warnings = (written.warnings ?? []).filter(Boolean);
      if (warnings.length) el.downloadStatus.textContent = `${name}: ${warnings.join(' ')}`;
      setStatus('Done.');
    } catch (error) {
      if (mine !== generation || error instanceof Outdated) return;
      console.error(error);
      showProblem(`R stopped unexpectedly while writing ${name} (${error.message}). It is being started again.`);
      stopR();
      return;
    } finally {
      if (mine === generation) {
        busy = false;
        refreshButtons();
      }
    }
  }
  save(figure.blobs[format], `metrodag-figure.${format}`);
}

// ---- wiring ---------------------------------------------------------------

let pending = null;
el.code.addEventListener('input', () => {
  untouched = false;
  markOutdated();
  el.builderMessage.textContent = '';
  clearTimeout(pending);
  pending = setTimeout(() => {
    showSummary();
    renderForm();
  }, 250);
});
el.addVariable.addEventListener('submit', (event) => {
  event.preventDefault();
  if (change((now) => withVariable(now, el.variableName.value))) el.variableName.value = '';
  el.variableName.focus();
});
el.addArrow.addEventListener('submit', (event) => {
  event.preventDefault();
  change((now) => withArrow(now, el.arrowFrom.value, el.arrowTo.value));
});
el.clearModel.addEventListener('click', () => {
  // The code box cannot bring back what a script has removed from it.
  if (window.confirm('Remove all variables and arrows?')) change(() => emptyGraph(), null, el.variableName);
});
el.width.addEventListener('change', () => {
  el.customField.hidden = el.width.value !== 'custom';
  markOutdated();
  showSummary();
});
el.custom.addEventListener('input', () => {
  markOutdated();
  showSummary();
});
el.style.addEventListener('change', () => markOutdated());
el.direction.addEventListener('change', () => markOutdated());
el.draw.addEventListener('click', draw);
el.stop.addEventListener('click', () => {
  // The figure on screen belonged to the R that is being closed.
  clearMessages();
  hideFigure();
  el.placeholder.hidden = false;
  stopR();
});
for (const button of el.downloads.querySelectorAll('button'))
  button.addEventListener('click', () => download(button.dataset.format));
window.addEventListener('resize', showCaption);

// For tests and for looking around in the browser console: the running R,
// and how long loading took (seconds since the page was opened).
// For example: await metrodagDemo.webR.evalRString('R.version.string')
window.metrodagDemo = { get webR() { return webR; }, timings };

showSummary();
renderForm();
refreshButtons();
startR();
