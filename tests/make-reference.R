# Writes tests/dagitty-reference.json: what the dagitty package returns for
# each input in tests/probes.json. Run in desktop R with dagitty installed:
#   Rscript --no-init-file browser-demo/tests/make-reference.R browser-demo/tests
# The parser tests compare the demo's own reader with these results.
directory <- commandArgs(trailingOnly = TRUE)[1]
probes <- jsonlite::fromJSON(file.path(directory, "probes.json"))

# dagitty has no accessor for selected variables; read them from its own
# rendering of the graph, as metrodag does (R/dagitty.R).
selected <- function(graph) {
  lines <- strsplit(as.character(graph), "\n", fixed = TRUE)[[1L]]
  pattern <- '^\\s*("(?:[^"\\\\]|\\\\.)*"|[^\\s\\[;{}]+)\\s*\\[(.*)\\]\\s*;?\\s*$'
  found <- character()
  for (hit in regmatches(lines, regexec(pattern, lines, perl = TRUE))) if (length(hit) == 3L) {
    attributes <- gsub('"([^"\\\\]|\\\\.)*"', '""', hit[3L], perl = TRUE)
    if (!grepl("(^|,)\\s*selected\\s*(,|$)", attributes, perl = TRUE)) next
    id <- hit[2L]
    if (startsWith(id, '"')) id <- gsub('\\\\(.)', "\\1", substring(id, 2L, nchar(id) - 1L), perl = TRUE)
    found <- c(found, id)
  }
  found
}

describe <- function(code) tryCatch({
  graph <- dagitty::dagitty(code)
  edges <- dagitty::edges(graph)
  one <- jsonlite::unbox
  list(type = one(dagitty::graphType(graph)),
    nodes = as.character(unlist(names(graph), use.names = FALSE)),
    edges = if (nrow(edges)) lapply(seq_len(nrow(edges)), function(i)
      list(from = one(as.character(edges$v[i])), operator = one(as.character(edges$e[i])),
        to = one(as.character(edges$w[i])))) else list(),
    exposure = dagitty::exposures(graph), outcome = dagitty::outcomes(graph),
    adjusted = dagitty::adjustedNodes(graph), unobserved = dagitty::latents(graph),
    selected = selected(graph))
}, error = function(e) list(error = jsonlite::unbox(conditionMessage(e))))

reference <- list(dagitty = jsonlite::unbox(as.character(utils::packageVersion("dagitty"))),
  results = lapply(probes, function(code) list(code = jsonlite::unbox(code), result = describe(code))))
writeLines(jsonlite::toJSON(reference, pretty = TRUE), file.path(directory, "dagitty-reference.json"),
  useBytes = TRUE)
cat(length(probes), "inputs,", sum(vapply(reference$results, function(r) is.null(r$result$error), logical(1))), "accepted by dagitty",
  as.character(utils::packageVersion("dagitty")), "\n")
