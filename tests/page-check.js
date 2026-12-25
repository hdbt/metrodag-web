// Checks the page in a real browser: R starts, the example is drawn, every
// download is a file of its kind, a width that is too narrow gets metrodag's
// message and a suggested size that then works, and a model put together
// with the lists under the code box is written as code and drawn.
//
// Run with Deno from the repository root:
//   deno run --allow-all tests/page-check.js
//
// It serves this folder itself and opens it in Chrome without a window. Set
// PAGE_URL to check a page that is already served, such as the published one,
// and CHROME to use a browser other than the one it finds. When something
// fails, a screenshot and R's messages are left in page-check-output/.

const ROOT = new URL('../', import.meta.url);
const LIMIT = { start: 300, draw: 240, format: 120 };   // seconds
const PNG_DPI = 600;
const EXAMPLE_MM = 120;       // the width the page opens with
const TOO_NARROW_MM = 40;     // the narrowest the page accepts
const MIME = { png: 'image/png', svg: 'image/svg+xml', pdf: 'application/pdf', tiff: 'image/tiff' };
const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json', R: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8',
  tgz: 'application/gzip', png: 'image/png', ico: 'image/x-icon',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const env = (name) => Deno.env.get(name) ?? '';

// ---- the report -----------------------------------------------------------

const lines = [];
let failures = 0;
function say(mark, text) {
  lines.push(`${mark.padEnd(5)} ${text}`);
  console.log(lines[lines.length - 1]);
}
const ok = (text) => say('ok', text);
const note = (text) => say('note', text);
function bad(text) {
  failures++;
  say('FAIL', text);
}
function expect(condition, good, wrong) {
  if (condition) ok(good);
  else bad(wrong);
}
const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim();

// ---- serving this folder --------------------------------------------------

function serveFolder() {
  const stop = new AbortController();
  return new Promise((resolve) => {
    Deno.serve({
      hostname: '127.0.0.1',
      port: 0,
      signal: stop.signal,
      onListen: ({ port }) => resolve({ url: `http://127.0.0.1:${port}/`, close: () => stop.abort() }),
    }, async (request) => {
      // The URL parser has already resolved any "..", so this stays in ROOT.
      let path = decodeURIComponent(new URL(request.url).pathname);
      if (path.endsWith('/')) path += 'index.html';
      if (path.includes('..') || path.includes('\\')) return new Response('Not found', { status: 404 });
      try {
        const body = await Deno.readFile(new URL(`.${path}`, ROOT));
        const type = TYPES[path.split('.').pop()] ?? 'application/octet-stream';
        return new Response(body, { headers: { 'content-type': type, 'cache-control': 'no-store' } });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
  });
}

// ---- the browser ----------------------------------------------------------

function chromeCandidates() {
  if (env('CHROME')) return [env('CHROME')];
  if (Deno.build.os === 'windows') {
    const folders = [env('ProgramFiles'), env('ProgramFiles(x86)'), env('LOCALAPPDATA')].filter(Boolean);
    return [
      ...folders.map((folder) => `${folder}\\Google\\Chrome\\Application\\chrome.exe`),
      ...folders.map((folder) => `${folder}\\Microsoft\\Edge\\Application\\msedge.exe`),
    ];
  }
  if (Deno.build.os === 'darwin') {
    return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'];
  }
  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
}

async function launchChrome() {
  const profile = await Deno.makeTempDir({ prefix: 'page-check-' });
  // A private window keeps what the page downloads in memory, as on a first
  // visit, and leaves little in the profile to remove afterwards.
  const args = ['--headless=new', '--incognito', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-component-update',
    '--disable-background-networking', '--window-size=1280,1000', 'about:blank'];
  // A runner of GitHub's is thrown away after the job. Chrome's sandbox does
  // not start on every one of them, and nothing else there could reach the
  // debugging port.
  if (env('CI')) args.unshift('--no-sandbox', '--remote-allow-origins=*');
  let child = null;
  for (const program of chromeCandidates()) {
    try {
      child = new Deno.Command(program, { args, stdin: 'null', stdout: 'null', stderr: 'null' }).spawn();
      break;
    } catch { /* not installed under this name */ }
  }
  if (!child) {
    throw new Error(`No Chrome was found (looked for ${chromeCandidates().join(', ')}). Set CHROME to the browser's path.`);
  }
  // Chrome writes the port it chose, and the address of the browser itself.
  let port = null;
  let browserPath = '';
  for (let i = 0; i < 300 && port === null; i++) {
    try {
      const [first, second] = (await Deno.readTextFile(`${profile}/DevToolsActivePort`)).split('\n');
      if (Number(first) > 0 && second) [port, browserPath] = [Number(first), second.trim()];
    } catch { /* not written yet */ }
    if (port === null) await sleep(100);
  }
  const exited = (seconds) => Promise.race([child.status.then(() => true, () => true), sleep(seconds * 1000).then(() => false)]);
  const quietly = (program, args) =>
    new Deno.Command(program, { args, stdin: 'null', stdout: 'null', stderr: 'null' }).output().catch(() => {});
  const removeProfile = async () => {
    for (let i = 0; i < 20; i++) {
      // On Windows rd gives up on a file that is still in use and can be
      // tried again; Deno.remove() can wait for such a file without end.
      if (Deno.build.os === 'windows') await quietly('cmd', ['/d', '/c', 'rd', '/s', '/q', profile]);
      else await Deno.remove(profile, { recursive: true }).catch(() => {});
      try {
        await Deno.stat(profile);
      } catch (error) {
        if (error instanceof Deno.errors.NotFound) return true;
      }
      await sleep(500);
    }
    return false;
  };
  const close = async () => {
    if (Deno.build.os === 'windows') {
      // Chrome together with the processes it started. One of its helpers
      // can outlive it and keep the profile in use, so what is left is found
      // by the profile's name, which no other browser has in its command.
      const name = profile.split(/[\\/]/).pop();
      await quietly('taskkill', ['/PID', String(child.pid), '/T', '/F']);
      await quietly('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        `Get-CimInstance Win32_Process | Where-Object { ($_.Name -in @('chrome.exe', 'msedge.exe')) -and ` +
        `($_.CommandLine -like '*${name}*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`]);
    } else {
      try {
        const browser = await Promise.race([connect(`ws://127.0.0.1:${port}${browserPath}`), sleep(3000).then(() => null)]);
        browser?.send('Browser.close').catch(() => {});
      } catch { /* already gone */ }
      if (!await exited(5)) {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
    }
    await exited(5);
    // The profile is a temporary folder. Removing it must not hold up the
    // result for long.
    const removed = await Promise.race([removeProfile(), sleep(25000).then(() => false)]);
    if (!removed) console.log(`The browser's temporary profile is still there: ${profile}`);
  };
  if (port === null) {
    await close();
    throw new Error('Chrome did not open its debugging port.');
  }
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((target) => target.type === 'page');
  if (!page) {
    await close();
    throw new Error('Chrome opened no page.');
  }
  return { pageSocket: page.webSocketDebuggerUrl, close };
}

// A connection that speaks the Chrome DevTools Protocol.
function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const waiting = new Map();
    const listeners = [];
    let last = 0;
    socket.onopen = () => resolve({
      send(method, params = {}) {
        const id = ++last;
        socket.send(JSON.stringify({ id, method, params }));
        return new Promise((done, failed) => waiting.set(id, { done, failed, method }));
      },
      on: (listener) => listeners.push(listener),
      close: () => socket.close(),
    });
    socket.onerror = (event) => reject(new Error(`No connection to the browser. ${event.message ?? ''}`));
    socket.onclose = () => {
      for (const { failed, method } of waiting.values()) failed(new Error(`The browser closed during ${method}.`));
      waiting.clear();
    };
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id === undefined) {
        for (const listener of listeners) listener(message);
        return;
      }
      const call = waiting.get(message.id);
      waiting.delete(message.id);
      if (!call) return;
      if (message.error) call.failed(new Error(`${call.method}: ${message.error.message}`));
      else call.done(message.result);
    };
  });
}

// ---- what runs in the page ------------------------------------------------
// These functions are sent to the page as text, so they use nothing from
// this file.

function pageState() {
  const $ = (id) => document.getElementById(id);
  const shown = (node) => Boolean(node) && !node.hidden;
  const figure = $('figure');
  const caption = $('caption')?.textContent ?? '';
  const drawn = shown($('preview')) && figure.complete && figure.naturalWidth > 0 && caption !== '';
  return {
    status: $('status')?.textContent ?? '',
    idle: $('draw') ? !$('draw').disabled : false,
    figure: drawn ? { width: figure.naturalWidth, height: figure.naturalHeight, caption } : null,
    problem: shown($('problem')) ? $('problem').textContent : '',
    advice: shown($('advice')) ? ($('advice').querySelector('p')?.textContent ?? '') : '',
    adviceButton: shown($('advice')) ? ($('advice').querySelector('button')?.textContent ?? '') : '',
    warnings: shown($('warnings')) ? [...$('warnings').children].map((item) => item.textContent) : [],
    downloadStatus: $('download-status')?.textContent ?? '',
    versions: $('versions')?.textContent ?? '',
    timings: window.metrodagDemo?.timings ?? {},
    saved: (window.pageCheckSaved ?? []).map((file) => file.name),
  };
}

// The page saves a file by clicking a link to it. Keep the link instead, so
// that no file dialog is needed.
function keepDownloads() {
  window.pageCheckSaved = [];
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.hasAttribute('download')) window.pageCheckSaved.push({ name: this.download, href: this.href });
    else click.call(this);
  };
}

function clickDownload(format) {
  const button = document.querySelector(`#downloads button[data-format="${format}"]`);
  if (!button || button.hidden || button.disabled) return false;
  button.click();
  return true;
}

async function readSaved(name) {
  const file = (window.pageCheckSaved ?? []).find((entry) => entry.name === name);
  if (!file) return null;
  const blob = await (await fetch(file.href)).blob();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const text = blob.type === 'image/svg+xml' ? new TextDecoder().decode(bytes) : '';
  return {
    type: blob.type,
    size: bytes.length,
    head: [...bytes.slice(0, 24)].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
    start: text.slice(0, 300),
    end: text.slice(-40),
  };
}

function drawAtWidth(mm) {
  const set = (id, value, event) => {
    const field = document.getElementById(id);
    field.value = value;
    field.dispatchEvent(new Event(event, { bubbles: true }));
  };
  set('width', 'custom', 'change');
  set('custom-width', String(mm), 'input');
  document.getElementById('draw').click();
}

function clickAdvice() {
  document.querySelector('#advice button').click();
}

// Puts a model together with the lists under the code box, the way a person
// would with clicks, and says what the page then holds.
function buildWithForm() {
  const $ = (id) => document.getElementById(id);
  const labelled = (selector, label) =>
    [...document.querySelectorAll(selector)].find((node) => node.getAttribute('aria-label') === label);
  const addVariable = (name) => {
    $('variable-name').value = name;
    $('add-variable').requestSubmit();
  };
  const setRole = (name, role) => {
    const menu = labelled('#variables select', `Role of ${name}`);
    menu.value = role;
    menu.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const addArrow = (from, to) => {
    $('arrow-from').value = from;
    $('arrow-to').value = to;
    $('add-arrow').requestSubmit();
  };
  window.confirm = () => true;   // "Remove everything" asks first
  $('clear-model').click();
  const emptied = $('code').value === '';
  for (const name of ['Smoking', 'Tar in the lungs', 'Lung cancer', 'Genotype', 'Mistake']) addVariable(name);
  setRole('Smoking', 'exposure');
  setRole('Lung cancer', 'outcome');
  setRole('Genotype', 'unobserved');
  addArrow('Smoking', 'Tar in the lungs');
  addArrow('Tar in the lungs', 'Lung cancer');
  addArrow('Genotype', 'Smoking');
  addArrow('Genotype', 'Lung cancer');
  addArrow('Mistake', 'Smoking');
  addArrow('Genotype', 'Genotype');
  const refused = $('builder-message').textContent;
  labelled('#variables button', 'Remove Mistake').click();
  return {
    emptied,
    refused,
    code: $('code').value,
    summary: $('code-summary').textContent,
    rows: [...document.querySelectorAll('#variables .name, #arrows .name')].map((node) => node.textContent),
  };
}

function drawAtPreset(width) {
  const menu = document.getElementById('width');
  menu.value = width;
  menu.dispatchEvent(new Event('change', { bubbles: true }));
  document.getElementById('draw').click();
}

function rMessages() {
  return (window.metrodagDemoLog ?? []).join('\n');
}

// ---- the checks -----------------------------------------------------------

// What is wrong with a downloaded file, or '' if it is a file of its kind.
function wrongFile(format, file, pixels) {
  if (file.type !== MIME[format]) return `it has the type ${file.type || '(none)'} and not ${MIME[format]}`;
  if (file.size < 1000) return `it has only ${file.size} bytes`;
  if (format === 'png') {
    if (!file.head.startsWith('89504e470d0a1a0a')) return 'it does not begin as a PNG file does';
    const width = parseInt(file.head.slice(32, 40), 16);
    if (Math.abs(width - pixels) > 3) return `it is ${width} pixels wide and not ${pixels}`;
  }
  if (format === 'tiff' && !/^(49492a00|4d4d002a)/.test(file.head)) return 'it does not begin as a TIFF file does';
  if (format === 'pdf' && !file.head.startsWith('255044462d')) return 'it does not begin as a PDF file does';
  if (format === 'svg') {
    if (!/^(<\?xml[^>]*>\s*)?<svg[\s>]/.test(file.start)) return 'it does not begin as an SVG file does';
    if (!/<\/svg>\s*$/.test(file.end)) return 'it does not end as an SVG file does';
  }
  return '';
}

async function check(pageUrl, expected) {
  const browser = await launchChrome();
  let cdp = null;
  const complaints = [];
  const inPage = async (run, ...args) => {
    const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
      expression: `(${run})(${args.map((arg) => JSON.stringify(arg)).join(', ')})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  // Looks at the page once a second until `done` says so.
  const until = async (what, seconds, done) => {
    const deadline = Date.now() + seconds * 1000;
    let state = null;
    for (;;) {
      try {
        state = await inPage(pageState);
        if (done(state)) return state;
      } catch (error) {
        state = { error: error.message };
      }
      if (Date.now() > deadline) {
        throw new Error(`Gave up on ${what} after ${seconds} s. The page then: ${oneLine(JSON.stringify(state))}`);
      }
      await sleep(1000);
    }
  };
  const settled = (state) => state.idle && Boolean(state.figure || state.problem);

  try {
    cdp = await connect(browser.pageSocket);
    cdp.on(({ method, params }) => {
      if (method === 'Runtime.exceptionThrown') {
        complaints.push(oneLine(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text));
      } else if (method === 'Log.entryAdded' && params.entry.level === 'error') {
        complaints.push(oneLine(`${params.entry.text} ${params.entry.url ?? ''}`));
      } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
        complaints.push(oneLine(params.args.map((arg) => arg.value ?? arg.description ?? '').join(' ')));
      }
    });
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: pageUrl });

    // 1. R starts and the page draws its example.
    let state = await until('R starting and the example being drawn', LIMIT.start,
      (now) => /could not start/.test(now.status) || (settled(now) && (now.problem || now.timings.figure !== undefined)));
    if (!state.figure) {
      bad(`The example was not drawn. The page says: ${oneLine(`${state.status} ${state.problem}`)}`);
      return;
    }
    ok(`R was ready after ${state.timings.ready} s and the example was on screen after ${state.timings.figure} s.`);
    expect(state.versions.includes(`metrodag ${expected} `), oneLine(state.versions),
      `demo.js names metrodag ${expected}, and the page says: ${oneLine(state.versions) || '(nothing)'}`);
    const pixels = Math.round((EXAMPLE_MM / 25.4) * PNG_DPI);
    expect(state.figure.caption.startsWith(`${EXAMPLE_MM} ×`) && Math.abs(state.figure.width - pixels) <= 3,
      `The example is ${state.figure.width} pixels wide. ${state.figure.caption}`,
      `The example should be ${EXAMPLE_MM} mm wide, ${pixels} pixels; it is ${state.figure.width}. ${state.figure.caption}`);
    if (state.warnings.length) note(`Shown with the example: ${state.warnings.map(oneLine).join(' | ')}`);

    // 2. Every format is written and is a file of its kind. The example has
    // an unobserved variable, which is what the PDF device is chosen for.
    await inPage(keepDownloads);
    for (const format of Object.keys(MIME)) {
      const name = `metrodag-figure.${format}`;
      const label = format.toUpperCase();
      if (!await inPage(clickDownload, format)) {
        bad(`${label}: the page offers no such download.`);
        continue;
      }
      state = await until(`writing ${label}`, LIMIT.format,
        (now) => now.idle && Boolean(now.saved.includes(name) || now.downloadStatus || now.problem));
      const file = await inPage(readSaved, name);
      if (!file) {
        bad(`${label} was not written. ${oneLine(`${state.downloadStatus} ${state.problem}`)}`);
        continue;
      }
      const wrong = wrongFile(format, file, pixels);
      expect(!wrong, `${label}: ${file.size.toLocaleString('en')} bytes.`, `${label}: ${wrong}.`);
    }

    // 3. A width that is too narrow: metrodag's message, the size that
    // diagnose_metro_dag() suggests, and a figure at that size.
    await inPage(drawAtWidth, TOO_NARROW_MM);
    state = await until(`drawing at ${TOO_NARROW_MM} mm`, LIMIT.draw, settled);
    if (state.figure && !state.problem) {
      note(`The example fits at ${TOO_NARROW_MM} mm, so what the page does with a figure that does not fit was not checked.`);
    } else {
      expect(state.problem !== '' && !/stopped unexpectedly/.test(state.problem),
        `At ${TOO_NARROW_MM} mm the page gives metrodag's message: ${oneLine(state.problem).slice(0, 160)}`,
        `At ${TOO_NARROW_MM} mm the page says: ${oneLine(state.problem) || '(nothing)'}`);
      const suggested = /^Draw at (\d+(?:\.\d+)?) mm$/.exec(state.adviceButton)?.[1];
      expect(Boolean(suggested), `It suggests a size: ${oneLine(state.advice)}`,
        `It suggests no width. The advice shown: ${oneLine(state.advice) || '(none)'}`);
      if (suggested) {
        await inPage(clickAdvice);
        state = await until(`drawing at the suggested ${suggested} mm`, LIMIT.draw, settled);
        expect(Boolean(state.figure) && state.figure.caption.startsWith(`${suggested} ×`),
          `At the suggested ${suggested} mm the figure is drawn. ${state.figure?.caption ?? ''}`,
          `At the suggested ${suggested} mm no figure was drawn. ${oneLine(state.problem)}`);
      }
    }

    // 4. A model put together with the lists: the code that results, and
    // its figure.
    const built = await inPage(buildWithForm);
    const model = ['dag {', '  Smoking [exposure]', '  "Tar in the lungs"', '  "Lung cancer" [outcome]', '  Genotype [latent]',
      '  Smoking -> "Tar in the lungs"', '  "Tar in the lungs" -> "Lung cancer"', '  Genotype -> Smoking',
      '  Genotype -> "Lung cancer"', '}'].join('\n');
    expect(built.emptied && built.code === model,
      `The lists write the model as code: ${oneLine(built.summary)}`,
      `The lists should have written ${oneLine(model)} and the code box holds ${oneLine(built.code) || '(nothing)'}`);
    expect(built.rows.length === 8 && /two different variables/.test(built.refused),
      `They show 4 variables and 4 arrows, and refuse an arrow from a variable to itself: ${oneLine(built.refused)}`,
      `They show ${built.rows.length} rows (${built.rows.join(' | ')}) and answered an arrow to itself with: ${oneLine(built.refused) || '(nothing)'}`);
    await inPage(drawAtPreset, '1.5');
    state = await until('drawing the model from the lists', LIMIT.draw, settled);
    expect(Boolean(state.figure) && !state.problem && state.figure.caption.startsWith(`${EXAMPLE_MM} ×`),
      `That model is drawn. ${state.figure?.caption ?? ''}`,
      `That model was not drawn. ${oneLine(state.problem)}`);
  } catch (error) {
    bad(error.message);
  } finally {
    for (const complaint of [...new Set(complaints)]) note(`In the browser's console: ${complaint.slice(0, 300)}`);
    if (failures && cdp) await keepEvidence(cdp, inPage).catch((error) => note(`No screenshot was kept: ${error.message}`));
    cdp?.close();
    await browser.close();
  }
}

async function keepEvidence(cdp, inPage) {
  const folder = new URL(`../page-check-output/${env('PAGE_URL') ? 'published' : 'this-folder'}/`, import.meta.url);
  await Deno.mkdir(folder, { recursive: true });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  await Deno.writeFile(new URL('page.png', folder), Uint8Array.from(atob(shot.data), (char) => char.charCodeAt(0)));
  await Deno.writeTextFile(new URL('r-messages.txt', folder), await inPage(rMessages));
  note('A screenshot and R\'s messages are in page-check-output/.');
}

// ---- run ------------------------------------------------------------------

const expected = /const METRODAG = \{\s*version: '([^']+)'/.exec(await Deno.readTextFile(new URL('demo.js', ROOT)))?.[1];
const server = env('PAGE_URL') ? null : await serveFolder();
const pageUrl = env('PAGE_URL') || server.url;
console.log(`Checking ${env('PAGE_URL') ? pageUrl : 'this folder'}, which should draw with metrodag ${expected}.`);

try {
  await check(pageUrl, expected);
} catch (error) {
  bad(error.message);
}
server?.close();
console.log(failures ? `${failures} failed.` : 'All passed.');

if (env('GITHUB_STEP_SUMMARY')) {
  const title = `Page check of ${env('PAGE_URL') ? pageUrl : 'this commit'}: ${failures ? `${failures} failed` : 'passed'}`;
  await Deno.writeTextFile(env('GITHUB_STEP_SUMMARY'), `### ${title}\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n\n`, { append: true });
}
Deno.exit(failures ? 1 : 0);
