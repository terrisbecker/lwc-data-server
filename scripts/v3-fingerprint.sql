-- v3 migration fingerprint: proves every row's data survived drizzle/0001_v3.sql,
-- not only the row counts.
--
-- Changes nothing (its temp view is rolled back). Run it once BEFORE and once AFTER
-- the migration, on the same database, and diff the two outputs: they must be
-- identical (apart from the first line, which names the shape).
--
--   psql "$DATABASE_URL" -X -q -f scripts/v3-fingerprint.sql > before.txt
--   (baseline + migrate)
--   psql "$DATABASE_URL" -X -q -f scripts/v3-fingerprint.sql > after.txt
--   diff before.txt after.txt && echo identical
--
-- It detects the schema (v2 while users.roles exists, else v3) and maps each row to
-- the same normalized JSON on both sides, then prints a count and an md5 per table.
-- The normalization is the v2 -> v3 mapping from CHANGELOG-v3.md §4, written
-- independently of the migration where it can be:
--   - PMN / phosphate times: v2 gives the local date + time; v3 gives
--     sampled_at / measured_at converted BACK to America/Los_Angeles local time. A
--     mismatch means the instant doesn't round-trip (e.g. a local time inside the
--     spring-forward DST gap).
--   - cyanobacteria genera: lower(trim()), blank -> null; upload.status: lower(trim()).
--   - photo arrays: null -> [], ids as lowercase UUIDs.
--   - role: admin if the user had the admin role, else volunteer.
--   - timestamps rounded to ms (v3 columns are timestamptz(3)), printed in UTC.
-- Only hashes are printed: no row data (password hashes included) leaves the DB.

\pset pager off
\pset footer off
SET TimeZone = 'UTC';
-- Not READ ONLY: that forbids even a temp view. Everything is rolled back.
BEGIN;

SELECT to_regclass('users.roles') IS NOT NULL AS is_v2 \gset

\if :is_v2
\echo 'shape: v2 (output must equal the v3 run)'
CREATE TEMP VIEW fp AS
WITH
pmn AS (
  SELECT id, (to_jsonb(t)
      - 'sample_date' - 'sample_time' - 'barometeric_pressure'
      - 'aphanizomenon' - 'dolichospermum' - 'microcystis'
      - 'planktothrix' - 'raphidiopsis' - 'woronichinia'
      - 'photos' - 'scum_photos')
    || jsonb_build_object(
      'sampled_on', sample_date,
      'sampled_local', CASE WHEN sample_date IS NOT NULL AND sample_time IS NOT NULL
                            THEN (sample_date + sample_time)::timestamp(3) END,
      'barometric_pressure', barometeric_pressure,
      'aphanizomenon',  lower(nullif(trim(aphanizomenon), '')),
      'dolichospermum', lower(nullif(trim(dolichospermum), '')),
      'microcystis',    lower(nullif(trim(microcystis), '')),
      'planktothrix',   lower(nullif(trim(planktothrix), '')),
      'raphidiopsis',   lower(nullif(trim(raphidiopsis), '')),
      'woronichinia',   lower(nullif(trim(woronichinia), '')),
      'photos',      to_jsonb(coalesce(photos, '{}')::uuid[]),
      'scum_photos', to_jsonb(coalesce(scum_photos, '{}')::uuid[])) AS j
  FROM pmn.pmn_combined_field_data t
),
phosphate AS (
  SELECT id, (to_jsonb(t) - 'loc_id' - 'measurement_date' - 'measurement_time' - 'photos')
    || jsonb_build_object(
      'location_id', loc_id,
      'measured_local', (measurement_date + measurement_time)::timestamp(3),
      'photos', to_jsonb(coalesce(photos, '{}')::uuid[])) AS j
  FROM watershed_field_data.phosphate_data t
),
locations AS (
  SELECT loc_id AS id, (to_jsonb(t) - 'loc_id' - 'loc_name')
    || jsonb_build_object('id', loc_id, 'name', loc_name) AS j
  FROM watershed_field_data.locations t
),
users_ AS (
  SELECT id, (to_jsonb(t) - 'created_at' - 'updated_at')
    || jsonb_build_object(
      'role', CASE WHEN EXISTS (
                SELECT 1 FROM users.user_roles ur JOIN users.roles r ON r.id = ur.role_id
                WHERE ur.user_id = t.id AND r.name = 'admin') THEN 'admin' ELSE 'volunteer' END,
      'created_at', created_at::timestamptz(3),
      'updated_at', updated_at::timestamptz(3)) AS j
  FROM users.users t
),
upload AS (
  SELECT id, (to_jsonb(t) - 'status' - 'created_at' - 'updated_at')
    || jsonb_build_object(
      'status', lower(trim(status)),
      'created_at', created_at::timestamptz(3),
      'updated_at', updated_at::timestamptz(3)) AS j
  FROM users.upload t
),
camas AS (
  SELECT id, to_jsonb(t) AS j FROM camas.camas_city_data t
)
SELECT 'pmn' AS tbl, id, j FROM pmn
UNION ALL SELECT 'phosphate', id, j FROM phosphate
UNION ALL SELECT 'locations', id, j FROM locations
UNION ALL SELECT 'users', id, j FROM users_
UNION ALL SELECT 'upload', id, j FROM upload
UNION ALL SELECT 'camas', id, j FROM camas;

\else
\echo 'shape: v3 (output must equal the v2 run)'
CREATE TEMP VIEW fp AS
WITH
pmn AS (
  SELECT id, (to_jsonb(t) - 'sampled_at')
    || jsonb_build_object(
      'sampled_local', (sampled_at AT TIME ZONE 'America/Los_Angeles')::timestamp(3)) AS j
  FROM pmn.pmn_combined_field_data t
),
phosphate AS (
  SELECT id, (to_jsonb(t) - 'measured_at')
    || jsonb_build_object(
      'measured_local', (measured_at AT TIME ZONE 'America/Los_Angeles')::timestamp(3)) AS j
  FROM watershed_field_data.phosphate_data t
),
locations AS (
  SELECT id, to_jsonb(t) AS j FROM watershed_field_data.locations t
),
users_ AS (
  SELECT id, to_jsonb(t) AS j FROM users.users t
),
upload AS (
  SELECT id, to_jsonb(t) AS j FROM users.upload t
),
camas AS (
  SELECT id, to_jsonb(t) AS j FROM camas.camas_city_data t
)
SELECT 'pmn' AS tbl, id, j FROM pmn
UNION ALL SELECT 'phosphate', id, j FROM phosphate
UNION ALL SELECT 'locations', id, j FROM locations
UNION ALL SELECT 'users', id, j FROM users_
UNION ALL SELECT 'upload', id, j FROM upload
UNION ALL SELECT 'camas', id, j FROM camas;
\endif

-- jsonb sorts keys, so column order doesn't matter; rows are hashed in id order.
SELECT tbl, count(*) AS rows, md5(string_agg(j::text, E'\n' ORDER BY id)) AS fingerprint
FROM fp
GROUP BY tbl
ORDER BY tbl;

-- Set V3_FP_ROWS=1 (psql -v V3_FP_ROWS=1) to also print one md5 per row, so a
-- mismatching table can be narrowed down to its rows with diff.
\if :{?V3_FP_ROWS}
SELECT tbl, id, md5(j::text) AS row_fingerprint FROM fp ORDER BY tbl, id;
\endif

ROLLBACK;
