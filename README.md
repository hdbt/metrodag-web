# metrodag in the browser

**<https://hdbt.github.io/metrodag-web/>**

Paste DAGitty model code, or put the model together from lists of variables
and arrows, see the causal diagram drawn by the R package
[metrodag](https://hdbt.github.io/metrodag/), and download it at a journal
column width. R runs in the visitor's browser through
[webR](https://docs.r-wasm.org/webr/latest/); there is no server, and the
pasted code is not sent anywhere.

To use metrodag in R instead:

```r
install.packages("metrodag")
```

## Run it locally

Serve the folder with any static file server and open it:

```sh
python -m http.server 4391 --bind 127.0.0.1
```

Then open `http://localhost:4391/`. The page needs the internet for R and its
packages. Opening `index.html` from disk does not work, because browsers do
not load JavaScript modules from `file:` addresses.

## How it works

| File | What it does |
|:--|:--|
| `index.html`, `demo.css` | The page. |
| `dagitty-parse.js` | Reads the DAGitty code: variables, arrows and the roles in square brackets. Also writes it. |
| `model-edit.js` | The changes the lists under the code box make: a variable, a role, an arrow. |
| `demo.js` | Starts R, sends it the graph, shows the figure and the messages, offers the downloads. |
| `demo.R` | The R functions the page calls: layout, figure, other formats, size advice. |
| `pkg/` | metrodag 0.3.0 as built for WebAssembly by R-universe. |
| `tests/` | Tests of the reader against the dagitty package, and a check of the whole page in Chrome. |
| `tools/` | The script that fetches a new metrodag release. |
| `.github/workflows/page.yml` | Runs the tests on GitHub and looks for a new release every week; see [Automation](#automation). |

1. `demo.js` loads webR 0.6.1 (R 4.6.0) from `webr.r-wasm.org` and installs
   igraph, ggplot2, gtable, ragg and svglite from `repo.r-wasm.org`, webR's
   own package repository. That repository has no metrodag, so the page
   carries the CRAN release 0.3.0 itself, in `pkg/`: the WebAssembly build
   that R-universe makes of every CRAN package (`cran.r-universe.dev`). The
   page stops if the version it finds is not 0.3.0.
2. The page reads the code itself. The dagitty R package has a WebAssembly
   build, but it runs DAGitty's JavaScript through the V8 package, which needs
   a cross-origin isolated page; GitHub Pages cannot send the two HTTP headers
   for that. `dagitty-parse.js` is an independent reader of the same syntax
   and contains no DAGitty code.
3. The lists under the code box show what the reader found, and the code box
   stays the one place where the model is kept. A change made in the lists
   is applied to the graph that was read, written back as code and read once
   more before it replaces the code, so the lists never hold anything the
   code does not. The code they write has one variable or arrow on each
   line. Positions (`pos`) and settings of the graph (`bb`) from dagitty.net
   are kept; attributes of arrows are not. The lists are off while the code
   cannot be read, or holds what they cannot show: another graph type, an
   undirected or bidirected edge, two roles on one variable.
4. R gets the variable names, the arrows and the declared roles, builds an
   igraph, and calls `layout_metro_dag()` and then `metro_dag()` with
   `exposure`, `outcome`, `adjusted`, `unobserved` and `selected`. They are
   passed in the order in which dagitty lists them, so the figure is the one
   that `metro_dag(dagitty::dagitty(code))` draws in R.
5. `save_metro_dag()` writes a PNG at the chosen width, and that file is the
   preview. SVG, PDF and TIFF are written when their button is pressed, each
   checked by metrodag on its own device.
6. A layout is kept for the session, so changing the width, the style or the
   roles redraws without laying out again.

### Nothing causal is inferred

Roles come only from the attributes in the code, whether they were typed or
chosen in the lists. The page checks no adjustment set and derives nothing
from the graph. `estimand` and `unadjusted` are never set. The lists do not
look for cycles either: an arrow that closes one is written like any other,
and metrodag refuses the graph in its own words when it is drawn.

### Failing loudly

When a figure does not fit, the page shows the message of `save_metro_dag()`
and then the size that `diagnose_metro_dag()` suggests, with a button to draw
at that width. Drawing warnings (a label over an arrow, for example) are
listed under the figure. A graph that metrodag would refuse from a dagitty
object is refused in metrodag's own words. Four of those checks live in
`dagitty-parse.js` (`metrodagRefusal()`), because the page does not go through
metrodag's dagitty importer: the graph type, bidirected arcs, an empty graph,
and two roles on one variable. Cycles and self-loops are refused by metrodag
itself.

The reader is stricter than dagitty where a slip would change the graph
without a word. Without double quotes, dagitty reads `lung-cancer` as two
variables, and `A -B` as `A` and an extra variable `-B`. In
`my dag { A -> B }` and in `dag { A -> B };` it finds a variable called `dag`.
The page refuses all of these, and says where the slip is and how to put it
right. dagitty also passes over a role that it does not know, such as
`[Exposure]`, and over a role given after an arrow. The page draws such a
graph, and names what was ignored under the code box. metrodag's own reader,
added after release 0.3.0, does the same.

### Devices

webR 0.6.1 stops with "function signature mismatch" when a Cairo device draws
a dashed or dotted circle:

```r
grDevices::cairo_pdf(tempfile()); grid::grid.circle(gp = grid::gpar(lty = "dashed"))
```

metrodag draws an unobserved variable as a dashed circle, so every DAG with a
latent variable would crash `cairo_pdf()`, `svg()`, `png()` and `tiff()`, and
after such a crash the R session is no longer usable. The page therefore uses
no Cairo device:

- PNG and TIFF are written by ragg, which `ggsave()` picks when it is installed.
- SVG is written by svglite, which `save_metro_dag()` picks when it is installed.
- PDF is written by `pdf()`. `save_metro_dag()` chooses `cairo_pdf()` whenever
  Cairo is present and has no argument for the device, so `demo.R` sets the
  private function `.metro_cairo_available()` of metrodag 0.3.0 to return
  `FALSE`. If a version has no such function, the page does not offer PDF.
- EPS is not offered: `postscript()` fails with "family 'sans' not included".

## Limits

- **Speed.** Layout is the slow step, and R in the browser ran it 2 to 6
  times slower than desktop R on the same computer. The figures below are
  from 24 December 2026, taken on the published page on a four-core laptop
  with nothing else running; the page was in a browser pane that was not on
  screen, which can slow it. The six gallery DAGs were written as DAGitty
  code with their labels as names and drawn at 180 mm (the sixth without its
  ranks, which the code cannot express). Desktop R was timed straight
  afterwards, from the same code:

  | Gallery DAG | Variables | Arrows | Layout in the browser | Layout in desktop R | Drawing in the browser |
  |:--|--:|--:|--:|--:|--:|
  | 01 alcohol | 7 | 11 | 12 s | 3 s | 10 s |
  | 02 air pollution | 9 | 13 | 25 s | 9 s | 11 s |
  | 03 sugary drinks | 9 | 13 | 57 s | 32 s | 12 s |
  | 04 statin | 11 | 15 | 59 s | 12 s | 12 s |
  | 05 obesity | 7 | 12 | 14 s | 4 s | 14 s |
  | 06 longitudinal | 9 | 14 | 31 s | 5 s | 7 s |

  Drawing is the PNG written by `save_metro_dag()`, which desktop R did in 2
  to 5 s. The page's own example (5 variables, 6 arrows) took 2 to 3 s to
  lay out and 4 to 6 s to draw, and every further format 2 to 5 s. On three
  visits R was ready after 20 to 27 s and the example on screen after 27 to
  36 s; on a fast connection the first visit, which had to download
  everything, was no slower than the later ones. So a DAG of up to seven
  variables is drawn in under half a minute, and one of nine to eleven
  variables in half a minute to a little over one. For the example at 45 mm,
  the refusal came after 10 s and the size from `diagnose_metro_dag()` 24 s
  later. Other work on the computer slows all of this a great deal: with the
  processors fully occupied by other R jobs, the same six layouts took 44 to
  285 s in the browser.
- **Download.** The first visit fetches about 60 MB, going by the sizes of
  the files: webR's main files (15.5 MB), 28 packages (43 MB, of which stringi
  is 14 MB) and metrodag (0.5 MB). The parts of base R that webR fetches when
  they are first used come on top and were not measured. ragg and svglite,
  which are only there to avoid Cairo, bring 18 MB of the 43 with the packages
  they need. Browsers keep these files, so later visits start faster.
- **No drawing by hand.** The lists add and remove variables and arrows;
  nothing is dragged, and the figure cannot be clicked. A change of an arrow
  needs a new layout when the figure is drawn again, which is the slow step,
  and metrodag may then arrange the whole diagram differently. A change of a
  role keeps the layout.
- **Names are the labels.** DAGitty code has no separate labels, and metrodag
  breaks ties in a layout by variable name. The alcohol DAG with its labels as
  names is therefore laid out differently from the gallery figure, which uses
  short names and separate labels. Both are drawings of the same graph.
- **Not available here:** ranks and alignment for repeated measures, a figure
  height, `estimand`, comparisons, and style options beyond the three presets.
- **Bidirected arcs** (`A <-> B`) are refused. metrodag can draw them as
  unobserved common causes (`bidirected = "latent"`), but only when it reads
  a dagitty object.
- **DAGitty's old format** (a list of variables, a blank line, then adjacency
  lists) is not read.
- **Fonts.** webR carries Noto Sans, which covers Latin, Greek and Cyrillic.
  Labels with other characters are refused, because they would be drawn as
  empty boxes. The SVG names Noto Sans with Arial and Helvetica as fallbacks
  (added by `demo.R`, since svglite names only the font it measured with);
  where Noto Sans is missing, text keeps its position and width but its
  letters are slightly stretched. The PDF has Helvetica, not embedded, and
  takes Western European text only.
- **Stopping.** R cannot be interrupted on a page without cross-origin
  isolation. The Stop button closes R and starts it again, which takes as long
  as a second visit and loses the kept layouts.
- **Two other sites.** The page depends on `webr.r-wasm.org` and
  `repo.r-wasm.org` being reachable. The packages from `repo.r-wasm.org` are
  whatever versions it holds for R 4.6 on the day, so they can change under
  the page. The weekly check (see [Automation](#automation)) is there to
  notice when that breaks it.
- **Console messages.** While packages download, the browser console fills
  with "Refused to get unsafe header" errors. They come from webR reading
  response headers and do no harm.

## What was checked

By hand on 24 December 2026, in a Chromium browser, with the folder served by
`python -m http.server` and no extra HTTP headers (`crossOriginIsolated` was
`false`). On the published page the same day: the example, the four
downloads, the size advice at 45 mm and the six gallery DAGs. Since then the
reader, the four downloads of the example and the size advice are checked
again on every change and every week; see [Automation](#automation).

- The reader agrees with dagitty 0.3.4 on all 231 test inputs: 154 are read
  identically and listed in the same order; both refuse 51; the reader alone
  refuses 26, which are listed in `tests/parser-tests.js` (the slips under
  [Failing loudly](#failing-loudly), an empty name, DAGitty's old format, and
  inputs for which dagitty returns an empty graph).
- On 26 December 2026 the page, dagitty 0.3.4 and metrodag's own reader
  (development version 0.3.1.9000) also read 4,500 random inputs, most of them
  with slips. The page accepts 1,690, and metrodag's reader gives the same graph
  for each. So does dagitty for 1,674; at the other 16 it stops, because a
  position is not a pair of numbers.
- For the gallery's alcohol DAG, written as DAGitty code with the labels as
  variable names, the layout in the browser is identical to the layout in
  desktop R 4.5.1 with metrodag 0.3.0: every node position and all 118 route
  segments. The figures differ in the font (Noto Sans in the browser, Arial on
  that Windows desktop) and in what follows from it: labels sit slightly
  differently and the PNG is 2 pixels taller.
- In desktop R, giving metrodag the graph the way the page does produces the
  same PNG and SVG, byte for byte, as `metro_dag(dagitty::dagitty(code))`, and
  the same PDF apart from its date.
- PNG, SVG, PDF and TIFF were taken from the page for the example and for the
  alcohol DAG, and opened: PNG and TIFF have 600 dpi, the right size in
  millimetres and the same pixels; the SVG was opened in Chrome on a computer
  without Noto Sans; the PDF in the browser's PDF viewer.
- A figure too narrow for its arrows (the example at 45 mm) shows metrodag's
  message, then "Needs about 50 mm width at these node and line sizes" from
  `diagnose_metro_dag()`, and draws at 50 mm.
- Refusals and messages: a syntax error, a bidirected arc, a `digraph`, two
  roles on one variable, a cycle, a self-loop, a label in Chinese, a Greek
  label in the PDF.
- The slips and the ignored roles under [Failing loudly](#failing-loudly), and
  one-letter roles such as `[e]` in the lists and in a figure, by hand on
  26 December 2026, the messages also on a screen 375 pixels wide.
- The lists, by hand at 432 and 1280 pixels: adding a variable with Enter,
  choosing a role, adding and removing arrows, removing a variable with its
  arrows, the refusals (no name, a name twice, `graph`, an arrow twice or to
  itself), where the keyboard is after each change, code that cannot be
  read or shown, code with positions, and "Remove everything". A figure was
  drawn from a model changed that way, and again after a change of role
  with the layout kept.
- The three styles and the four directions (`"publication"` to the right,
  `"metro"` down, `"monochrome"` up and to the left), the Stop button, and a
  screen 375 pixels wide.
- The six gallery DAGs, as DAGitty code, all draw at 180 mm (times above).

Not checked: Firefox, Safari, a phone or other touch screen, a screen reader
(also not for the lists), and the browser's save dialog (the files were taken from the page's download links instead).

## Open points

- Firefox, Safari, phones and screen readers are untested.
- The timings above are from one laptop and one browser.
- The PDF depends on a private function of metrodag and has no embedded
  fonts. An argument or option in metrodag to choose the device would remove
  the dependency.
- The Cairo crash has not been reported to webR. Once it is fixed, ragg and
  svglite can go, the download shrinks by 18 MB, and `cairo_pdf()` embeds
  fonts.

## Tests

Both need [Deno](https://deno.com/); the second also needs Chrome.

```sh
deno run --allow-read tests/parser-tests.js
deno run --allow-all tests/page-check.js
```

The first tests the reader against dagitty's own results, and the writer and
the changes of the lists: every plain DAG among the inputs must read back
the same after it is written. It also runs in a browser: open
`tests/index.html` from the local server.
`tests/make-reference.R` rebuilds `tests/dagitty-reference.json` from
`tests/probes.json` in desktop R with the dagitty package.

The second serves this folder, opens it in Chrome without a window, and
checks what a visitor would do:

- R starts and the example is drawn at 120 mm, by the metrodag version that
  `demo.js` names.
- PNG, SVG, PDF and TIFF are written and each is a file of its kind. The
  example has an unobserved variable, so the PDF fails if metrodag's private
  `.metro_cairo_available()` is gone (see [Devices](#devices)).
- At 40 mm the page shows metrodag's message and the width that
  `diagnose_metro_dag()` suggests, and the figure is drawn at that width.
- A model of four variables and four arrows is put together with the lists.
  The code box must then hold exactly that model, and it is drawn.

It takes about three minutes. With `PAGE_URL` set it checks a page that is
already served, such as the published one, and `CHROME` names another
browser. After a failure, a screenshot and R's messages are in
`page-check-output/`. It does not look at the figures, try other DAGs, styles
or directions, or use any browser but Chrome.

## Automation

`.github/workflows/page.yml` runs on GitHub Actions: on every push to `main`,
on pull requests, every Monday at 05:23 UTC, and when started by hand from
the Actions tab.

**The check** runs both tests above on the commit. On Mondays, and when
started by hand, it also runs the page check on the published page. That is
the run that notices when `webr.r-wasm.org` or `repo.r-wasm.org` no longer
serve what the page needs. GitHub emails the repository's owner when a run
fails, and the screenshot is attached to the run.

**The update** runs on Mondays and when started by hand. It asks R-universe
which WebAssembly build of metrodag it has for R 4.6. If that is newer than
the one in `pkg/`, `tools/update-metrodag.js` fetches it, compares its
checksum with R-universe's record, swaps the file and changes `demo.js`. The
workflow then runs the page check with the new build and pushes the result as
a branch `metrodag-<version>` with a pull request that carries the outcome of
the check and a list of what a person should still look at. Nothing is
published until that pull request is merged.

- This repository does not let workflows open pull requests (Settings,
  Actions, General, "Allow GitHub Actions to create and approve pull
  requests"). While that is off, the workflow opens an issue instead, with a
  link that opens the pull request.
- A release is proposed once. As long as its branch exists, later runs leave
  it alone; delete the branch without merging and it is proposed again.
- If CRAN has a release for which R-universe has no build for R 4.6, the
  workflow opens an issue, once for each release. That is what happens when
  webR moves to a newer R: the page then has to move to that webR release
  first, by hand.
- GitHub switches scheduled workflows off in a public repository after 60
  days without a commit. It sends an email first, and "Enable workflow" on
  the Actions tab turns them back on.

## Updating to a new metrodag release

The weekly run proposes it. By hand:

1. Run the update script. It puts the new build in `pkg/`, removes the old
   one and changes `METRODAG` at the top of `demo.js`:

   ```sh
   deno run --allow-net --allow-read --allow-write --allow-env tools/update-metrodag.js
   ```

2. Run the page check (see [Tests](#tests)). If the PDF fails, `demo.R` no
   longer finds `.metro_cairo_available()`; see whether metrodag now offers
   another way to write PDF without Cairo.
3. Compare the messages in `metrodagRefusal()` (`dagitty-parse.js`) with the
   ones the new release gives. No test does that.
4. Change the version where this README and the page name it.

When the webR release in `demo.js` changes to one with another R, change
`R_SERIES` in `tools/update-metrodag.js` to match.

## Licence

MIT, as metrodag itself; see `LICENSE`. `pkg/` holds metrodag, also MIT. webR
and the other R packages are downloaded by the visitor's browser from their
own sites and are not part of this repository.
