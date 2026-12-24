// Looks on R-universe for a newer build of metrodag for WebAssembly than the
// one this page serves. If there is one, puts it in pkg/ and has demo.js
// load it.
//
// Run with Deno from the repository root:
//   deno run --allow-net --allow-read --allow-write --allow-env tools/update-metrodag.js
//
//   --dry-run        say what would change and change nothing
//   --notes <file>   also write what was found, as Markdown, to <file>
//
// The weekly workflow runs this and proposes the result; see the README.

const ROOT = new URL('../', import.meta.url);
// The R of the webR release that demo.js names (webR 0.6.1 is R 4.6.0).
// R-universe keeps one folder of WebAssembly builds for each R series.
const R_SERIES = '4.6';
const RECORD = 'https://cran.r-universe.dev/api/packages/metrodag';
const FOLDER = `https://cran.r-universe.dev/bin/emscripten/contrib/${R_SERIES}/`;
const NEWS = 'https://hdbt.github.io/metrodag/news/';
const VERSION = /^\d+(\.\d+){1,3}(-\d+)?$/;
// Where demo.js names the release, and the files in which a person may want
// to change the version by hand.
const PINNED = /const METRODAG = \{\s*version: '([^']+)',\s*url: new URL\('\.\/pkg\/([^']+)', import\.meta\.url\)/;
const TEXT_FILES = /\.(md|html|js|R|css)$/;

const dryRun = Deno.args.includes('--dry-run');
const notesAt = Deno.args.includes('--notes') ? Deno.args[Deno.args.indexOf('--notes') + 1] : '';

// Whether version `a` is later than version `b`.
function later(a, b) {
  const [x, y] = [a, b].map((version) => version.split(/[.-]/).map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

// For the workflow: values that later steps read.
async function output(values) {
  const file = Deno.env.get('GITHUB_OUTPUT');
  if (!file) return;
  const text = Object.entries(values).map(([name, value]) => `${name}=${String(value).replace(/\s+/g, ' ')}\n`).join('');
  await Deno.writeTextFile(file, text, { append: true });
}

async function finish(status, values, notes) {
  if (notesAt) await Deno.writeTextFile(notesAt, `${notes.join('\n')}\n`);
  await output({ status, ...values });
  Deno.exit(0);
}

// Lines outside pkg/ that still name a version, for a person to look at.
async function mentions(version, demo) {
  const found = [];
  // The version as a whole: not part of a longer one, but a full stop may follow.
  const token = new RegExp(`(?<![0-9.])${version.replaceAll('.', '\\.')}(?!\\.?[0-9])`);
  for (const folder of ['', 'tests/', 'tools/']) {
    for await (const entry of Deno.readDir(new URL(folder, ROOT))) {
      if (!entry.isFile || !TEXT_FILES.test(entry.name)) continue;
      const path = folder + entry.name;
      const text = path === 'demo.js' ? demo : await Deno.readTextFile(new URL(path, ROOT));
      text.split('\n').forEach((line, i) => {
        if (token.test(line)) found.push({ path, line: i + 1, text: line.trim().slice(0, 140) });
      });
    }
  }
  return found
    .sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
    .map(({ path, line, text }) => `\`${path}:${line}\`: ${text}`);
}

const demo = await Deno.readTextFile(new URL('demo.js', ROOT));
const pinned = PINNED.exec(demo);
if (!pinned) throw new Error('demo.js no longer names the metrodag release the way this script expects (const METRODAG).');
const [, current, currentFile] = pinned;

const response = await fetch(RECORD);
if (!response.ok) throw new Error(`R-universe answered ${response.status} for ${RECORD}.`);
const record = await response.json();
const onCran = String(record.Version ?? '');
const wasm = (record._binaries ?? []).filter((build) => build.os === 'wasm' && VERSION.test(String(build.version)));
const build = wasm
  .filter((candidate) => candidate.status === 'success' && String(candidate.r).startsWith(`${R_SERIES}.`))
  .sort((a, b) => (later(a.version, b.version) ? -1 : 1))[0];
const listed = wasm.map((candidate) => `${candidate.version} for R ${candidate.r} (${candidate.status})`).join(', ') || 'none';

console.log(`This page serves metrodag ${current}. R-universe has ${onCran || 'no version'} from CRAN; ` +
  `builds for WebAssembly: ${listed}.`);

if (!build || !later(build.version, current)) {
  if (VERSION.test(onCran) && later(onCran, current)) {
    // A release that this page cannot take as it is: most likely webR has
    // moved to a newer R, and R-universe builds for that one only.
    const title = `metrodag ${onCran} has no WebAssembly build for R ${R_SERIES}`;
    console.log(`${title}.`);
    await finish('no-build', { current, new: onCran, title }, [
      `CRAN has metrodag ${onCran}; this page serves ${current}.`,
      '',
      `R-universe has no successful WebAssembly build of ${onCran} for R ${R_SERIES}, the R of the webR release ` +
        `that \`demo.js\` loads. Its WebAssembly builds: ${listed}.`,
      '',
      'If the build only failed or is late, the weekly run will find it once it is there. If R-universe now builds ' +
        'for a newer R, the page has to move to the webR release with that R first: change `WEBR_VERSION` in ' +
        '`demo.js` and `R_SERIES` in `tools/update-metrodag.js`, then check every download, because `demo.R` ' +
        'works around a fault of webR 0.6.1.',
      '',
      `Record: ${RECORD}`,
    ]);
  }
  console.log('Nothing to update.');
  await finish('current', { current, new: current }, [`This page serves metrodag ${current}, the newest build there is.`]);
}

// A newer build: fetch it and compare it with what R-universe says it is.
const file = `metrodag_${build.version}.tgz`;
const source = FOLDER + file;
const download = await fetch(source);
if (!download.ok) throw new Error(`R-universe answered ${download.status} for ${source}.`);
const archive = new Uint8Array(await download.arrayBuffer());
if (archive[0] !== 0x1f || archive[1] !== 0x8b) throw new Error(`${source} is not a gzip archive.`);
if (archive.length < 50_000 || archive.length > 20_000_000) throw new Error(`${source} has ${archive.length} bytes, which cannot be right.`);
const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', archive))]
  .map((byte) => byte.toString(16).padStart(2, '0')).join('');
const stated = /([0-9a-f]{64})$/.exec(String(build.fileid ?? ''))?.[1];
if (stated && stated !== sha256) throw new Error(`${source} has sha256 ${sha256}; R-universe's record says ${stated}.`);

const updated = demo.replace(pinned[0], pinned[0].replace(`'${current}'`, `'${build.version}'`).replace(currentFile, file));
if (!dryRun) {
  await Deno.writeFile(new URL(`pkg/${file}`, ROOT), archive);
  if (currentFile !== file) await Deno.remove(new URL(`pkg/${currentFile}`, ROOT)).catch(() => {});
  await Deno.writeTextFile(new URL('demo.js', ROOT), updated);
}
console.log(`${dryRun ? 'Would put' : 'Put'} ${file} (${archive.length.toLocaleString('en')} bytes) in pkg/ ` +
  `and ${dryRun ? 'would change' : 'changed'} demo.js from ${current} to ${build.version}.`);

const left = await mentions(current, updated);
await finish('update', { current, new: build.version, title: `Update metrodag to ${build.version}` }, [
  `R-universe has built metrodag ${build.version} for WebAssembly (R ${build.r}, ${String(build.date ?? '').slice(0, 10)}). ` +
    `This puts that build in \`pkg/\` and has \`demo.js\` load it in place of ${current}.`,
  '',
  `- File: \`pkg/${file}\`, ${archive.length.toLocaleString('en')} bytes, sha256 \`${sha256}\`` +
    (stated ? ', which is the checksum in R-universe\'s record.' : '. R-universe\'s record gave no checksum to compare it with.'),
  `- From: ${source}`,
  ...(build.buildurl ? [`- Built in: ${build.buildurl}`] : []),
  '',
  'Merging this publishes the page with the new release. Before that:',
  '',
  `- [ ] Read what changed in metrodag: ${NEWS}`,
  '- [ ] `demo.R` turns Cairo off through metrodag\'s private `.metro_cairo_available()`. The page check below writes ' +
    'a PDF of a diagram with an unobserved variable, and fails if that no longer works.',
  '- [ ] `dagitty-parse.js` repeats the messages with which metrodag refuses a graph (`metrodagRefusal()`). ' +
    'Compare them with the new release; no check does.',
  ...(left.length
    ? [`- [ ] These lines still name ${current}; change the ones that describe the page as it now is:`, ...left.map((line) => `  - ${line}`)]
    : []),
]);
