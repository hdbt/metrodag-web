# R side of the metrodag browser demo. The page runs this file once in webR
# after the packages are installed, and then calls demo_setup(),
# demo_layout(), demo_render(), demo_export() and demo_advice() through
# demo_call(). Each returns a named list, with `ok` and, on failure,
# `message`.
#
# The page has already read the DAGitty code. R receives variable names,
# arrows and the roles written in the code, and passes them to metrodag
# unchanged: nothing is derived from the graph here.

demo <- new.env()
demo$layouts <- list()   # recent layouts, by variables, arrows and direction
demo$current <- NULL     # the figure on screen: plot, width, files written
demo$directory <- NULL

# The page calls every function through this, so that an R error comes back
# as a message instead of stopping the page.
demo_call <- function(f, ...) tryCatch(f(...),
  error = function(e) list(ok = FALSE, message = conditionMessage(e)))

demo_setup <- function() {
  library(metrodag)
  # webR 0.6.1 stops with "function signature mismatch" when a Cairo device
  # draws a dashed circle, which is how metrodag draws an unobserved variable.
  # Devices that do not use Cairo are unaffected: ragg for PNG and TIFF,
  # svglite for SVG, and pdf(). ggsave() and save_metro_dag() pick ragg and
  # svglite when they are installed, so they must be.
  for (package in c("ragg", "svglite"))
    if (!requireNamespace(package, quietly = TRUE))
      stop("The ", package, " package did not install, and without it figures cannot be drawn here.")
  # save_metro_dag() writes PDF with cairo_pdf() whenever Cairo is present and
  # has no argument to choose otherwise. Telling this copy of metrodag that
  # Cairo is absent makes it use pdf(), the fallback it already has. This
  # reaches into a private function of metrodag 0.3.0; if a later version has
  # no such function, the page does not offer PDF.
  pdf <- exists(".metro_cairo_available", envir = asNamespace("metrodag"), inherits = FALSE)
  if (pdf) utils::assignInNamespace(".metro_cairo_available", function() FALSE, ns = "metrodag")
  demo$directory <- tempfile("metrodag-demo-")
  dir.create(demo$directory)
  list(ok = TRUE, metrodag = as.character(utils::packageVersion("metrodag")),
    r = paste(R.version$major, R.version$minor, sep = "."), pdf = pdf)
}

.demo_field <- function(input, name) as.character(unlist(input[[name]], use.names = FALSE))

# "single", "1.5" and "double" are metrodag's own column presets; anything
# else is a width in millimetres.
.demo_width <- function(input) {
  width <- .demo_field(input, "width")
  if (width %in% c("single", "1.5", "double")) width else as.numeric(width)
}

# The fonts that webR carries cover Latin, Greek and Cyrillic text. A label
# in another script would be drawn as empty boxes without any warning, so
# such labels are refused here.
.demo_missing_glyphs <- function(labels) {
  characters <- unique(unlist(strsplit(labels, "", fixed = TRUE), use.names = FALSE))
  characters <- characters[!characters %in% c(" ", "")]
  if (!length(characters)) return(character())
  info <- systemfonts::glyph_info(characters, family = "sans")
  characters[is.na(info$index) | info$index == 0L]
}

# pdf() writes text in ISO Latin 1. In webR a character outside it becomes
# "*" in the file without a warning, so such labels are found here instead.
.demo_not_latin1 <- function(labels) {
  codes <- unique(unlist(lapply(labels, utf8ToInt), use.names = FALSE))
  outside <- codes[!((codes >= 32L & codes <= 126L) | (codes >= 160L & codes <= 255L))]
  if (length(outside)) intToUtf8(outside, multiple = TRUE) else character()
}

# Step 1: the layout, which is the slow part. It depends only on the
# variables, the arrows and the direction, so a layout is kept and used again
# when only roles, style or width change.
demo_layout <- function(input) {
  nodes <- .demo_field(input, "nodes")
  from <- .demo_field(input, "from")
  to <- .demo_field(input, "to")
  direction <- .demo_field(input, "direction")
  missing <- .demo_missing_glyphs(nodes)
  if (length(missing)) stop("The fonts available in the browser have no glyph for: ",
    paste(missing, collapse = " "), ". Draw this figure in R, where your own fonts are used.")
  key <- paste(c(direction, nodes, "", from, "", to), collapse = "\n")
  started <- Sys.time()
  stored <- !is.null(demo$layouts[[key]])
  if (!stored) {
    graph <- igraph::graph_from_data_frame(
      data.frame(from = from, to = to, stringsAsFactors = FALSE), directed = TRUE,
      vertices = data.frame(name = nodes, stringsAsFactors = FALSE))
    layout <- metrodag::layout_metro_dag(graph, direction = direction)
    demo$layouts <- utils::tail(c(demo$layouts, stats::setNames(list(layout), key)), 8L)
  }
  demo$key <- key
  demo$labels <- nodes
  list(ok = TRUE, stored = stored,
    seconds = as.numeric(difftime(Sys.time(), started, units = "secs")))
}

# save_metro_dag() with its warnings collected instead of printed.
.demo_save <- function(file, plot, width) {
  warnings <- character()
  error <- NULL
  withCallingHandlers(
    tryCatch(metrodag::save_metro_dag(file, plot, width = width), error = function(e) error <<- e),
    warning = function(w) {
      warnings <<- c(warnings, conditionMessage(w))
      invokeRestart("muffleWarning")
    })
  # The page says itself which device wrote the PDF.
  warnings <- unique(warnings[!grepl("^Cairo is not available", warnings)])
  list(error = error, warnings = warnings)
}

# Step 2: the figure for the layout of step 1, with the roles as written in
# the code, saved as PNG at the chosen width. The preview is that file.
demo_render <- function(input) {
  layout <- demo$layouts[[demo$key]]
  if (is.null(layout)) stop("There is no layout to draw. Draw the figure again.")
  roles <- lapply(stats::setNames(nm = c("exposure", "outcome", "adjusted", "unobserved", "selected")),
    function(role) .demo_field(input, role))
  roles <- roles[lengths(roles) > 0L]
  width <- .demo_width(input)
  started <- Sys.time()
  plot <- do.call(metrodag::metro_dag,
    c(list(graph = layout, style = .demo_field(input, "style")), roles))
  unlink(list.files(demo$directory, full.names = TRUE))
  demo$current <- list(plot = plot, width = width)
  file <- file.path(demo$directory, "figure.png")
  saved <- .demo_save(file, plot, width)
  seconds <- as.numeric(difftime(Sys.time(), started, units = "secs"))
  if (!is.null(saved$error)) return(list(ok = FALSE, message = conditionMessage(saved$error),
    too_small = inherits(saved$error, "metrodag_render_error"), warnings = saved$warnings,
    seconds = seconds))
  list(ok = TRUE, file = file, warnings = saved$warnings, seconds = seconds)
}

# The figure on screen in another format. Each format is drawn and checked
# on its own device, so one can fail where another succeeds.
demo_export <- function(input) {
  format <- .demo_field(input, "format")
  current <- demo$current
  if (is.null(current)) stop("There is no figure to export yet.")
  file <- file.path(demo$directory, paste0("figure.", format))
  if (file.exists(file)) return(list(ok = TRUE, file = file, warnings = character()))
  if (format == "pdf") {
    outside <- .demo_not_latin1(demo$labels)
    if (length(outside)) return(list(ok = FALSE, warnings = character(), message = paste0(
      "R's pdf() device writes Western European text only and cannot write: ",
      paste(outside, collapse = " "), ". Download SVG, PNG or TIFF instead, or write the PDF in R.")))
  }
  saved <- .demo_save(file, current$plot, current$width)
  if (!is.null(saved$error)) return(list(ok = FALSE, message = conditionMessage(saved$error),
    warnings = saved$warnings))
  if (format == "pdf") {
    # Where R does warn that it replaced a character, the file is not offered.
    lost <- grepl("conversion failure|mbcsToSbcs|font (metrics|width) unknown", saved$warnings)
    if (any(lost)) {
      unlink(file)
      return(list(ok = FALSE, warnings = saved$warnings[!lost], message = paste(
        "R's pdf() device cannot write every character of these labels.",
        "Download SVG, PNG or TIFF instead, or write the PDF in R.")))
    }
  }
  if (format == "svg") {
    # svglite names the font it measured with, which is the Noto Sans that
    # webR carries. Few computers have it, and without a fallback the text
    # would be shown in a serif font. Positions and widths are unchanged.
    lines <- readLines(file, warn = FALSE, encoding = "UTF-8")
    lines <- gsub("font-family: \"Noto Sans\";",
      "font-family: \"Noto Sans\", Arial, Helvetica, sans-serif;", lines, fixed = TRUE)
    writeLines(enc2utf8(lines), file, useBytes = TRUE)
  }
  list(ok = TRUE, file = file, warnings = saved$warnings)
}

# For a figure that does not fit: the size diagnose_metro_dag() suggests, in
# the words of its print method. It draws the figure several times.
demo_advice <- function() {
  current <- demo$current
  if (is.null(current)) stop("There is no figure to check.")
  diagnostics <- metrodag::diagnose_metro_dag(current$plot, width = current$width, device = "png")
  printed <- utils::capture.output(print(diagnostics))
  size <- diagnostics$min_size
  pick <- function(name) if (name %in% names(size)) size[[name]] else NA_real_
  list(ok = TRUE, fits = isTRUE(diagnostics$ok),
    text = paste(grep("^Needs about", printed, value = TRUE), collapse = " "),
    width = pick("width"), height = pick("height"))
}
