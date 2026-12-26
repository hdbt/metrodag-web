# Writes tests/dagitty-reference.json: what the dagitty package returns for
# each input in tests/probes.json. Run in desktop R with dagitty installed:
#   Rscript --no-init-file tests/make-reference.R tests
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
    # A backslash stands for itself, except before a double quote.
    if (startsWith(id, '"')) id <- gsub('\\"', '"', substring(id, 2L, nchar(id) - 1L), fixed = TRUE)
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
output <- file(file.path(directory, "dagitty-reference.json"), "wb")   # so that Windows adds no carriage returns
writeLines(jsonlite::toJSON(reference, pretty = TRUE), output, useBytes = TRUE)
close(output)
cat(length(probes), "inputs,", sum(vapply(reference$results, function(r) is.null(r$result$error), logical(1))), "accepted by dagitty",
  as.character(utils::packageVersion("dagitty")), "\n")
