# LWC Data Server

**Version:** 3.0.0

The HTTP/JSON API behind the Lacamas Watershed Council's (LWC) field-monitoring
data. It publishes the observations LWC volunteers and staff collect on Lacamas
Lake and its tributaries, and accepts new records from authorized contributors.

- **PMN records:** the phytoplankton monitoring network dataset: water-quality
  readings (temperature, pH, dissolved oxygen, conductivity, Secchi depth and more),
  the observed abundance of six cyanobacteria genera, a scum (harmful-algal-bloom)
  flag and photographs.
- **Phosphate records:** laboratory phosphate results joined to the sampling
  location (name, latitude, longitude).

Reading data is **open to the public** (rate limited to 100 requests per 15 minutes
per IP address). An account is only needed to *submit* data.

---

# Part 1: Using the data

| Dataset | URL |
| --- | --- |
| PMN records | <https://api.lacamaswatershed.org/v1/pmn-records> |
| Phosphate lab results | <https://api.lacamaswatershed.org/v1/phosphate-records> |

Open either one in a browser to see the newest records as JSON. The rows are under
**`data`**, newest first:

```json
{
  "data": [ { …record… }, { …record… } ],
  "message": "Retrieved PMN records.",
  "meta": { "count": 100, "next_cursor": "eyJrIjoiMjAyNi0wOS0xNyIs…" }
}
```

**Records come in pages** of up to 100 (`?limit=1000` for up to 1,000). When there
are more, request the same URL with `&cursor=<meta.next_cursor>` and repeat until
`next_cursor` is `null`.

### Python

```python
import pandas as pd
import requests

BASE = "https://api.lacamaswatershed.org"

def fetch_all(path):
    """Every record from a list endpoint, following the pages."""
    rows, params = [], {"limit": 1000}
    while True:
        body = requests.get(f"{BASE}{path}", params=params).json()
        rows += body["data"]
        if body["meta"]["next_cursor"] is None:
            return rows
        params["cursor"] = body["meta"]["next_cursor"]

pmn = pd.DataFrame(fetch_all("/v1/pmn-records"))
phos = pd.json_normalize(fetch_all("/v1/phosphate-records"))  # → location.name, …
```

### R

```r
library(jsonlite)

fetch_all <- function(path) {
  url <- paste0("https://api.lacamaswatershed.org", path, "?limit=1000")
  pages <- list(); cursor <- NULL
  repeat {
    res <- fromJSON(if (is.null(cursor)) url else paste0(url, "&cursor=", cursor))
    pages[[length(pages) + 1]] <- res$data
    cursor <- res$meta$next_cursor
    if (is.null(cursor)) break
  }
  rbind_pages(pages)
}

pmn <- fetch_all("/v1/pmn-records")
phosphate <- flatten(fetch_all("/v1/phosphate-records"))
```

### Excel (Power Query)

**Data → Get Data → From Other Sources → Blank Query → Advanced Editor**, paste the
following, then **Close & Load** (use `v1/phosphate-records` for phosphate):

```
let
    Page = (cursor) => Json.Document(Web.Contents(
        "https://api.lacamaswatershed.org",
        [RelativePath = "v1/pmn-records",
         Query = [limit = "1000"] & (if cursor = null then [] else [cursor = cursor])])),
    Pages = List.Generate(
        () => Page(null),
        each _ <> null,
        each if _[meta][next_cursor] = null then null else Page(_[meta][next_cursor])),
    Records = Table.FromRecords(List.Combine(List.Transform(Pages, each _[data])))
in
    Records
```

## Reading the values

- **Dates:** `sampled_on` is the sample date (`"2026-05-01"`); `sampled_at` is the
  exact moment in UTC, or `null` when no time was recorded. Phosphate records carry
  `measured_at` (UTC) and `analysis_date`.
- **Empty values:** almost every PMN field can be `null`, meaning it wasn't collected.
- **Cyanobacteria genera** (`aphanizomenon`, `dolichospermum`, `microcystis`,
  `planktothrix`, `raphidiopsis`, `woronichinia`) are `"no"`, `"yes"` or
  `"elevated"`: a categorized microscope count, where `"no"` means not enough to be
  worrisome, not none.
- **Units** for temperature, dissolved oxygen, conductivity, TDS and Secchi depth
  aren't recorded yet; confirm them with LWC before publishing derived figures.
- **Scum photos** are public: `GET /v1/scum-photos/<id>/url` (an id from
  `scum_photos`) returns an image link that expires after 15 minutes.

These are volunteer- and staff-collected field observations, published as recorded
and corrected over time. Please contact LWC before using them in a regulatory or
public-health determination, and note the date you downloaded them.

**Submitting data** requires an account created by an LWC administrator (no
self-service signup). **Reporting a problem:** every error response carries an
`error.requestId`; include it.

---

# API documentation

The full reference is browsable at
**[api.lacamaswatershed.org/docs](https://api.lacamaswatershed.org/docs)**: every
endpoint, field, request and response shape, error code, and how to log in and
write data. The raw OpenAPI 3.1 contract is at
[`/openapi.yaml`](https://api.lacamaswatershed.org/openapi.yaml) if you want to
generate a client.

## License

MIT; see [LICENSE](./LICENSE).
