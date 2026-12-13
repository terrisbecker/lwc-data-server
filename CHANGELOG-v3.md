# LWC Data API v3: what changes

> **Status: draft (2026-12-12).** Some details depend on the data pre-check
> (`scripts/v3-precheck.sql`) and on answers from LWC. Those are marked
> **[pending]**. Switchover date: **TBD**, agreed with you in advance.

## 1. Summary

v3 is a one-time breaking release. Right now there is a single API client, so this is
the cheapest the contract will ever be to change. Every naming, typing and structural
fix is therefore made at once, and later changes can stay additive.

The server is also being rebuilt (Hono + Zod + Drizzle). The spec is generated from
the code, so `/docs` and `/openapi.yaml` always match what the server does.

What doesn't change: the response envelope, the error shape and codes, auth via
`POST …/login` + `Bearer` token, rate limits, and the security behaviour in §6.

**Timeline**

1. This changelog → your review.
2. v3 is built and tested on a branch, and its `/docs` is shared ahead of time.
3. A short switchover window, agreed with you, during which no field data is entered.
4. v2 (`/api/...`) stops responding when v3 goes live. There is no overlap period.

## 2. Global changes

| Area | v2 | v3 |
| --- | --- | --- |
| Base path | `/api/...`, `/auth/...` | `/v1/...` (v3 is the first release under `/v1`). `/`, `/health`, `/openapi.yaml` and `/docs` stay unversioned |
| Naming | snake_case fields, but camelCase query params (`hasScum`), `meta` keys (`expiresInSeconds`) and upload bodies (`contentType`, `uploadIds`) | **snake_case everywhere**: fields, query params, `meta` keys, request bodies |
| Decimals | PMN decimals as strings (`"7.40"`); phosphate as numbers | **JSON numbers everywhere**, in requests and responses. Numeric strings are rejected |
| Dates | `DATE` → `2026-05-01T00:00:00.000Z`; `TIME` → `1970-01-01T08:30:00.000Z` | Date-only fields are `"YYYY-MM-DD"`. Instants are ISO-8601 with an offset (`2026-05-01T15:30:00Z`). No more 1970 placeholders |
| Lists | Every row, `meta.count` | Cursor pagination, see below |
| Free-text categories | Strings such as `"Yes"` / `"elevated"` | Enums with fixed lowercase values |
| Upload ids in arrays | `photos` unvalidated strings | `photos` and `scum_photos` must be UUIDs of existing uploads |
| Request bodies | A missing body could reach validation as `400` | POST/PATCH need `Content-Type: application/json`; without it (or with no body) → `415 UNSUPPORTED_MEDIA_TYPE`, after the auth check |
| Text fields | A NUL character (`\u0000`) caused a `500` | `400 INVALID_FIELD` ("… must not contain NUL characters") |

**Unchanged**

- Success body: `{ data, message?, meta? }`.
- Error body: `{ error: { message, code, details?, requestId } }`. `requestId` keeps
  its camelCase spelling: the error shape is deliberately frozen. Branch on
  `error.code`. Codes are append-only, so every v2 code keeps its meaning.
- `X-Request-Id` on every response. An inbound id is honoured if it matches
  `[A-Za-z0-9_-]{8,64}`.
- Rate limits: 100 requests / 15 min per IP on `/v1`, 10 / 15 min on login.
- Reads are public, and writes need a token. A present-but-invalid token is always a `401`.

### Pagination

Every list endpoint takes:

- `?limit=`: 1–1000, default 100.
- `?cursor=`: an opaque string. Pass back `meta.next_cursor` unchanged. Any other
  value (including an empty one) → `400 INVALID_FIELD` on `query.cursor`.

`meta.next_cursor` is `null` on the last page. `meta.count` is the number of items
**on this page**. Ordering is stable (documented per endpoint), so paging is
consistent while records are being added.

```
GET /v1/pmn-records?limit=100
→ { "data": [...], "meta": { "count": 100, "next_cursor": "eyJ..." } }
GET /v1/pmn-records?limit=100&cursor=eyJ...
→ { "data": [...], "meta": { "count": 37, "next_cursor": null } }
```

## 3. Endpoint map

All 22 v2 operations are listed. None are removed.

| v2 | v3 | Notes |
| --- | --- | --- |
| `GET /` | `GET /` | unchanged |
| `GET /health` | `GET /health` | unchanged, not enveloped |
| `GET /openapi.yaml` | `GET /openapi.yaml` | now the v3 spec (`info.version: 3.0.0`) |
| `GET /docs` | `GET /docs` | unchanged |
| `POST /auth/login` | `POST /v1/auth/login` | `data.user.roles[]` → `data.user.role` |
| `GET /api/pmn/combined-field-data` | `GET /v1/pmn-records` | `?hasScum` → `?has_scum`; paginated |
| `POST /api/pmn/combined-field-data` | `POST /v1/pmn-records` | |
| `PATCH /api/pmn/combined-field-data/{id}` | `PATCH /v1/pmn-records/{id}` | |
| `DELETE /api/pmn/combined-field-data/{id}` | `DELETE /v1/pmn-records/{id}` | |
| `GET /api/pmn/scum-photos/{uploadId}/url` | `GET /v1/scum-photos/{id}/url` | public; same rules |
| `GET /api/phosphate-data` | `GET /v1/phosphate-records` | paginated |
| `POST /api/phosphate-data` | `POST /v1/phosphate-records` | |
| `PATCH /api/phosphate-data/{id}` | `PATCH /v1/phosphate-records/{id}` | |
| `DELETE /api/phosphate-data/{id}` | `DELETE /v1/phosphate-records/{id}` | |
| `GET /api/uploads` | `GET /v1/uploads` | paginated |
| `POST /api/uploads/presigned-urls` | `POST /v1/uploads/presigned-urls` | body/response keys → snake_case |
| `POST /api/uploads/confirm` | `POST /v1/uploads/confirm` | `uploadIds` → `upload_ids` |
| `GET /api/uploads/{id}/url` | `GET /v1/uploads/{id}/url` | response keys → snake_case |
| `GET /api/users` | `GET /v1/users` | paginated; each user now includes `role` |
| `POST /api/users` | `POST /v1/users` | |
| `PATCH /api/users/{id}` | `PATCH /v1/users/{id}` | |
| `DELETE /api/users/{id}` | `DELETE /v1/users/{id}` | |

`meta` keys: `expiresInSeconds` → `expires_in_seconds`. `requested` / `confirmed` /
`skipped` / `count` / `id` / `filters` are unchanged (already single words).
`meta.next_cursor` is new.

## 4. Field changes

### PMN records (`/v1/pmn-records`)

| v2 | v3 | Type | Notes |
| --- | --- | --- | --- |
| `sample_date` + `sample_time` | `sampled_on` + `sampled_at` | `"YYYY-MM-DD"` \| null, instant \| null | `sampled_on` is the Pacific local date, set whenever the date is known. `sampled_at` is set only when both date and time were recorded, so a date-only record never gets an invented time |
| `barometeric_pressure` | `barometric_pressure` | number \| null | typo fixed |
| `air_temperature`, `water_temperature`, `dissolved_oxygen`, `conductivity`, `total_dissolved_solids`, `secchi` | same names for now | number \| null | Once units are confirmed, names gain a unit suffix (e.g. `air_temperature_c`) |
| `ph`, `salt_ppt` | unchanged | number \| null | was string |
| `aphanizomenon`, `dolichospermum`, `microcystis`, `planktothrix`, `raphidiopsis`, `woronichinia` | unchanged names | `"no"` \| `"yes"` \| `"elevated"` \| null | Existing values ("Yes", "No", "Elevated") are mapped case-insensitively, and any others are listed in the migration |
| `wind_speed` | unchanged | | `wind_speed_mph` stays as a string |
| `wind_direction`, `weather`, `sampling_site`, `general_comments` | unchanged | string \| null | |
| `photos` | unchanged | uuid[] | must reference existing uploads |
| `has_scum`, `scum_photos` | unchanged | | scum rules unchanged (`PMN_SCUM_RULE_VIOLATION`), with one fix: a PATCH that sends non-empty `scum_photos` without `has_scum` now sets `has_scum` to `true`, as POST always did (v2 returned a 400 when the record had `has_scum: false`) |

### Phosphate records (`/v1/phosphate-records`)

| v2 | v3 | Type | Notes |
| --- | --- | --- | --- |
| `measurement_date` + `measurement_time` | `measured_at` | instant | interpreted as Pacific local time, stored as an instant |
| `analysis_date` | unchanged | `"YYYY-MM-DD"` | was a midnight timestamp |
| `loc_id` | `location_id` | uuid | sent flat on writes; unknown → `400 PHOSPHATE_LOCATION_UNKNOWN` (unchanged) |
| `locations` (nested object) | `location` | object | read-only |
| `locations.loc_id`, `locations.loc_name` | `location.id`, `location.name` | | `latitude`, `longitude`, `description` unchanged |
| `photos` | unchanged | uuid[] | must reference existing uploads |
| `lab_case_file_number`, `analyte_id`, `analyte_level`, `unit`, `notes` | unchanged | | |

### Uploads (`/v1/uploads`)

| v2 | v3 |
| --- | --- |
| Request `files[].contentType`, `files[].sizeBytes` | `files[].content_type`, `files[].size_bytes` |
| Response `uploadId`, `presignedUrl`, `objectKey` | `upload_id`, `presigned_url`, `object_key` |
| Confirm body `uploadIds` | `upload_ids` |
| Presigned GET `contentType`, `originalName` | `content_type`, `original_name` |
| `status`: string | `"pending"` \| `"confirmed"` |

### Users (`/v1/users`) and login

| v2 | v3 |
| --- | --- |
| Login `data.user.roles: string[]` | `data.user.role: "volunteer" \| "admin"` |
| JWT payload `roles: string[]` | `role: "volunteer" \| "admin"` |
| User objects: no role | `role` included |
| `POST` body `role` (optional, default `volunteer`) | unchanged |
| `PATCH` can't change role | `PATCH` accepts `role` (a single column makes this a simple update) |

A user has exactly one role. If an account had several, the highest one is kept
(`admin` > `volunteer`).

## 5. Open questions

| # | Question | For | Proposed default |
| --- | --- | --- | --- |
| 1 | Units for `air_temperature`, `water_temperature`, `dissolved_oxygen`, `conductivity`, `total_dissolved_solids`, `secchi` | LWC | °C, °C, ppm, µS/cm, ppm, cm, encoded as name suffixes |
| 2 | `wind_speed` format | LWC + pre-check | keep as string |
| 3 | Date-only PMN records | pre-check | `sampled_on` + nullable `sampled_at` |
| 4 | Cyanobacteria values outside no/yes/elevated | pre-check | map in the migration; list any that can't be mapped |
| 5 | Allow `role` in `PATCH /v1/users/{id}` | you | yes |

## 6. Security behaviour that deliberately stays the same

- The login `401 INVALID_CREDENTIALS` is identical for an unknown email and a wrong password.
- The scum-photo `404 PMN_SCUM_PHOTO_NOT_FOUND` is identical for an unknown upload and a
  non-scum upload, with no `details`.
- `X-Request-Id` values that don't match `[A-Za-z0-9_-]{8,64}` are replaced, not echoed.
- Tokens, connection strings, AWS keys and presigned signatures are redacted from logs.
- An invalid or expired token is always `401` (`TOKEN_INVALID` / `TOKEN_EXPIRED`),
  never treated as a guest.

## 7. Client checklist

- [x] Change the base path: `/api/...` → `/v1/...`, and `/auth/login` → `/v1/auth/login`.
- [x] Update renamed paths: `pmn-records`, `phosphate-records`, `scum-photos/{id}/url`.
- [x] Read `data.user.role` (a string) instead of `data.user.roles` (an array).
- [x] Send and read snake_case everywhere: `?has_scum=`, `upload_ids`,
      `content_type`, `size_bytes`, `meta.expires_in_seconds`.
- [x] Parse decimals as numbers, not strings. Send numbers.
- [x] PMN: use `sampled_on` / `sampled_at` instead of `sample_date` / `sample_time`.
      Phosphate: use `measured_at`, `location_id`, `location`.
- [x] Rename `barometeric_pressure` → `barometric_pressure`.
- [x] Send cyanobacteria values as `no` / `yes` / `elevated`.
- [x] Follow `meta.next_cursor` until it's `null` when you need every record.
- [x] Error handling needs no changes (same shape, same codes).
