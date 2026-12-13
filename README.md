# LWC Data Server

**Version:** 3.0.0 ([what changed from v2](./CHANGELOG-v3.md))

The HTTP/JSON API behind the Lacamas Watershed Council's (LWC) field-monitoring
data. It publishes the observations LWC volunteers and staff collect on Lacamas
Lake and its tributaries, and accepts new records from authorized contributors.

Two datasets are served today:

- **PMN records:** the phytoplankton monitoring network dataset: water-quality
  readings (temperature, pH, dissolved oxygen, conductivity, Secchi depth and more)
  alongside the observed abundance of six **cyanobacteria genera**, plus a scum
  (harmful-algal-bloom) flag and photographs.
- **Phosphate records:** laboratory phosphate results joined to the sampling
  location where each sample was taken (name, latitude, longitude).

**Production API:** `https://api.lacamaswatershed.org`

Reading data is **open to the public.** Requests are rate limited (100 per 15
minutes per IP address) to keep bots from congesting the server. An account is only
needed to *submit* data.

### Which part of this document do I want?

| You are… | Read |
| --- | --- |
| A scientist, agency staffer, or analyst who wants the data | [Part 1: Using the data](#part-1-using-the-data) |
| A developer who wants to run or improve the server | [Part 2: Contributing](#part-2-contributing) |
| Anyone who needs exact request/response shapes | [Part 3: API reference](#part-3-api-reference) |

---

# Part 1: Using the data

This part assumes no programming background beyond a willingness to paste a
command into a terminal or a query into a spreadsheet. Everything here uses the
production server at `https://api.lacamaswatershed.org`.

## The two primary endpoints

| Dataset | URL |
| --- | --- |
| PMN records | <https://api.lacamaswatershed.org/v1/pmn-records> |
| Phosphate lab results | <https://api.lacamaswatershed.org/v1/phosphate-records> |

You can open either one in a web browser and see the newest records as JSON.
Firefox and Chrome both render JSON in a collapsible viewer, which is often clean
enough for a quick look at the data shape.

Each response is a small wrapper around the rows:

```json
{
  "data": [ { …record… }, { …record… } ],
  "message": "Retrieved PMN records.",
  "meta": { "count": 100, "next_cursor": "eyJrIjoiMjAyNi0wOS0xNyIs…" }
}
```

The rows you want are under **`data`**, newest first.

**Records come in pages.** One request returns up to 100 records (add
`?limit=1000` for up to 1,000). When there are more, `meta.next_cursor` holds a
code for the next page: request the same URL with `&cursor=<that code>` added, and
repeat until `next_cursor` is `null`. The recipes below do this for you.

## Getting the data into a tool you use

### Excel (Power Query)

1. **Data → Get Data → From Other Sources → Blank Query**, then **Advanced Editor**.
2. Paste this, which follows the pages and returns every record:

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

3. **Done**, then **Close & Load.** Refreshing the sheet later re-pulls the current data.

For phosphate, change `v1/pmn-records` to `v1/phosphate-records`, then expand the
nested **`location`** column (the ⇔ icon) to get `name`, `latitude` and `longitude`
as their own columns.

### R

```r
library(jsonlite)

# Every record from a list endpoint, following the pages.
fetch_all <- function(path) {
  url <- paste0("https://api.lacamaswatershed.org", path, "?limit=1000")
  pages <- list()
  cursor <- NULL
  repeat {
    res <- fromJSON(if (is.null(cursor)) url else paste0(url, "&cursor=", cursor))
    pages[[length(pages) + 1]] <- res$data
    cursor <- res$meta$next_cursor
    if (is.null(cursor)) break
  }
  rbind_pages(pages)
}

pmn <- fetch_all("/v1/pmn-records")
phosphate <- flatten(fetch_all("/v1/phosphate-records"))  # → location.name, location.latitude, …

pmn$sampled_on <- as.Date(pmn$sampled_on)
pmn$sampled_at <- as.POSIXct(pmn$sampled_at, format = "%Y-%m-%dT%H:%M:%OS", tz = "UTC")
```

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
pmn["sampled_on"] = pd.to_datetime(pmn["sampled_on"]).dt.date
pmn["sampled_at"] = pd.to_datetime(pmn["sampled_at"], utc=True).dt.tz_convert("America/Los_Angeles")

phos = pd.json_normalize(fetch_all("/v1/phosphate-records"))
# → columns include location.name, location.latitude, location.longitude
```

### Command line

```bash
# The newest 1,000 PMN records, pretty-printed (requires jq)
curl -s 'https://api.lacamaswatershed.org/v1/pmn-records?limit=1000' | jq '.data'

# Every PMN record, following the pages, as CSV (requires jq)
url='https://api.lacamaswatershed.org/v1/pmn-records?limit=1000'
cursor=''
: > pmn.ndjson
while :; do
  page=$(curl -s "$url${cursor:+&cursor=$cursor}")
  printf '%s' "$page" | jq -c '.data[]' >> pmn.ndjson
  cursor=$(printf '%s' "$page" | jq -r '.meta.next_cursor // empty')
  [ -z "$cursor" ] && break
done
jq -rs '(.[0] | keys_unsorted) as $k | $k, map([.[$k[]] | if type == "array" then join(";") else . end])[] | @csv' \
  pmn.ndjson > pmn.csv
```

## Reading the values correctly

Some useful tips if this is your first time accessing the data:

1. **Numbers are plain numbers**: `"ph": 7.4`. (Before v3 they arrived as quoted
   text.)
2. **Dates.** `sampled_on` is the date the sample was taken, as `"2026-05-01"`.
   `sampled_at` is the exact moment, in UTC: `"2026-05-01T15:30:00.000Z"` is 8:30
   in the morning Pacific Daylight Time. Some records have a date but no recorded
   time; for those `sampled_at` is `null` rather than an invented time. Phosphate
   records carry `measured_at` (a UTC moment) and `analysis_date` (a date).
3. **Almost every PMN field can be empty (`null`).** Volunteers record what
   conditions and equipment allow. Only `id`, `photos`, `has_scum` and
   `scum_photos` are always present. `null` means the value wasn't collected.
4. **The cyanobacteria genus fields hold one of three values.** `aphanizomenon`,
   `dolichospermum`, `microcystis`, `planktothrix`, `raphidiopsis` and
   `woronichinia` are each `"no"`, `"yes"` or `"elevated"`. Volunteers count
   cyanobacteria on a microscope slide and categorize their abundance; `"no"` does
   not mean there were none of that genus, just not enough to be worrisome.
5. **Units** for temperatures, dissolved oxygen, conductivity, total dissolved
   solids and Secchi depth aren't recorded in the dataset yet. Confirm them with LWC
   before publishing derived figures.

The [API docs](https://api.lacamaswatershed.org/docs) describe every field and its
type (open a `PmnRecord` or `PhosphateRecord` schema).

## Scum observations and photographs

`has_scum` marks a record where surface scum (the visible sign of a possible
harmful algal bloom) was observed. When a photograph was taken, `scum_photos`
holds one or more identifiers.

Scum photos are **public**: no account is needed to view them. Exchange an
identifier for a viewable image link:

```bash
curl https://api.lacamaswatershed.org/v1/scum-photos/<id>/url
```

```json
{
  "data": {
    "url": "https://….s3.us-east-1.amazonaws.com/…",
    "content_type": "image/jpeg",
    "original_name": "scum.jpg"
  },
  "message": "Scum photo URL issued.",
  "meta": { "expires_in_seconds": 900 }
}
```

Open the `url` in a browser to see the photo. **It expires after 15 minutes**, so
request a fresh one rather than saving or emailing the link. All other photos
(`photos` on either dataset) require an account.

## Citing and caveats

These are **volunteer- and staff-collected field observations**, published as
recorded. They are not laboratory-certified except where the phosphate dataset
carries a `lab_case_file_number`. Cyanobacteria genus entries are visual field
identifications, not cell counts. Please contact LWC before using the data in a
regulatory or public-health determination, and note the date you downloaded it.
Records are corrected and added over time, and the API always serves the current
state with no version history.

## Getting an account to submit data

Submitting, editing, or deleting records requires an account, which an LWC
administrator creates for you. There is no self-service signup. Two levels exist:

- **Volunteer**: may add new PMN and phosphate records and upload photos.
- **Administrator**: may also edit and delete records and manage accounts.

Once you have credentials, exchange them for a token (valid 8 hours) with
`POST /v1/auth/login` and send it as `Authorization: Bearer <token>` on each write.
The [API docs](https://api.lacamaswatershed.org/docs) give the exact calls.

## When something goes wrong

Errors come back in a consistent shape:

```json
{
  "error": {
    "message": "query.has_scum must be one of: \"true\", \"false\"",
    "code": "INVALID_FIELD",
    "details": { "field": "query.has_scum", "errors": [ … ] },
    "requestId": "a3f9c1e2-5b7d-4e01-9f2a-1c8e44b6d0a7"
  }
}
```

`message` says what to fix. If you report a problem to LWC, **include the
`requestId`**, because it identifies the exact request in the server logs. The
[API docs](https://api.lacamaswatershed.org/docs) list every error code each
endpoint can return.

---

# Part 2: Contributing

`api.lacamaswatershed.org` runs a deployment of this repository. Contributions go
through the usual fork/branch → pull request against `main`. Please contact
terris@lacamaswatershed.org if you would like to contribute to the repository.

## Tech stack

- **Runtime:** Node.js 22 LTS (the production Docker image is `node:22-slim`),
  TypeScript (CommonJS, ES2020 target).
- **Framework:** [Hono](https://hono.dev) on `@hono/node-server`, with
  `@hono/zod-openapi`: routes are declared with Zod schemas, which both validate
  requests and generate the OpenAPI contract (`openapi.yaml`).
- **Data:** Drizzle ORM over `pg`, against PostgreSQL (local Docker in development,
  AWS RDS in production, with the server certificate verified). Migrations are SQL
  files in `drizzle/`.
- **Security:** secure headers, CORS allowlist, per-IP rate limiting, JWT auth
  (`jsonwebtoken`, HS256) with `bcryptjs` hashing and two roles.
- **Storage:** AWS S3 via `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`.
  Files move directly between client and S3 through short-lived presigned URLs and
  are never proxied through this server.
- **Tests:** Vitest against a real Postgres (Testcontainers), plus Schemathesis in CI.

## Prerequisites

- Node.js 22 with npm.
- Docker: for the local Postgres, and for the test suite (Testcontainers starts its
  own Postgres).
- `AWS_REGION` and `S3_BUCKET_NAME` set. The server **refuses to start without
  them**, even if you never touch an upload endpoint. Presigning happens locally, so
  reads and most development work without real AWS credentials.

## Running locally

```bash
npm install
cp .env.example .env           # then fill in the blanks (JWT_SECRET, ADMIN_SEED_*, …)

docker compose up -d           # local Postgres; the app itself runs on the host
npm run db:migrate             # create the schema (drizzle/ migrations)
npm run seed                   # the admin user and the PMN sample data (idempotent)
npm run seed:locations         # the phosphate sampling locations (idempotent)
npm run dev                    # tsx watch on src/
```

`.env.example` already points at the Docker container; the two lines that matter are:

```bash
DATABASE_URL=postgresql://lwc:lwc@localhost:5432/lwc_data
DATABASE_SSL=false
```

Before opening a pull request:

```bash
npm run typecheck
npm test                       # needs Docker running
npm run contract               # re-emits openapi.yaml from the routes and lints it; commit the result
```

---

# Part 3: API reference

**The full reference is the OpenAPI contract, browsable at
[api.lacamaswatershed.org/docs](https://api.lacamaswatershed.org/docs).** It lists
every endpoint, request body, response shape, field description and error code. The
raw OpenAPI 3.1 file is at
[`/openapi.yaml`](https://api.lacamaswatershed.org/openapi.yaml), so you can
generate a client from it rather than hand-writing request types. The contract is
generated from the code and enforced: a request that doesn't match it is rejected
with `400`.

## License

MIT; see [LICENSE](./LICENSE). Author: Terris Becker.
