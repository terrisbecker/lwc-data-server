-- v3 data pre-check (stack migration Step 2 → feeds Step 4's migration).
--
-- Read-only: everything runs inside a READ ONLY transaction that is rolled back.
-- Run against prod or a snapshot restore / local dump:
--
--   psql "$DATABASE_URL" -f scripts/v3-precheck.sql
--
-- Each section answers one question in CHANGELOG-v3.md. Paste the output into the
-- PR or the changelog's "Open questions" before finalizing enum values and the
-- sampled_on / sampled_at rule.

\pset pager off
\pset null '(null)'
BEGIN READ ONLY;

-- ---------------------------------------------------------------------------
-- 1. PMN sample date/time completeness → sampled_on / sampled_at null rule
-- ---------------------------------------------------------------------------
\echo '== 1. pmn: sample_date / sample_time completeness'
SELECT
  CASE
    WHEN sample_date IS NOT NULL AND sample_time IS NOT NULL THEN 'date + time'
    WHEN sample_date IS NOT NULL THEN 'date only'
    WHEN sample_time IS NOT NULL THEN 'time only'
    ELSE 'neither'
  END AS completeness,
  count(*) AS rows
FROM pmn.pmn_combined_field_data
GROUP BY 1
ORDER BY 1;

-- ---------------------------------------------------------------------------
-- 2. Free-text columns → enum candidates
-- ---------------------------------------------------------------------------
\echo '== 2a. pmn: cyanobacteria genera (target enum: no | yes | elevated)'
SELECT genus, value, count(*) AS rows
FROM pmn.pmn_combined_field_data,
LATERAL (VALUES
  ('aphanizomenon', aphanizomenon),
  ('dolichospermum', dolichospermum),
  ('microcystis', microcystis),
  ('planktothrix', planktothrix),
  ('raphidiopsis', raphidiopsis),
  ('woronichinia', woronichinia)
) AS g(genus, value)
GROUP BY genus, value
ORDER BY genus, rows DESC;

\echo '== 2b. pmn: wind_speed (numeric with a unit, or keep as text?)'
SELECT wind_speed, count(*) AS rows
FROM pmn.pmn_combined_field_data
GROUP BY wind_speed
ORDER BY rows DESC;

\echo '== 2c. pmn: wind_direction'
SELECT wind_direction, count(*) AS rows
FROM pmn.pmn_combined_field_data
GROUP BY wind_direction
ORDER BY rows DESC;

\echo '== 2d. pmn: weather'
SELECT weather, count(*) AS rows
FROM pmn.pmn_combined_field_data
GROUP BY weather
ORDER BY rows DESC;

\echo '== 2e. uploads: status (target enum: pending | confirmed)'
SELECT status, count(*) AS rows
FROM users.upload
GROUP BY status
ORDER BY rows DESC;

-- ---------------------------------------------------------------------------
-- 3. Photo id arrays → text[] to uuid[] cast
-- ---------------------------------------------------------------------------
\echo '== 3. photo ids that are not UUIDs, or that match no upload'
WITH ids AS (
  SELECT 'pmn.photos' AS source, id AS record_id, unnest(photos) AS upload_id
  FROM pmn.pmn_combined_field_data
  UNION ALL
  SELECT 'pmn.scum_photos', id, unnest(scum_photos)
  FROM pmn.pmn_combined_field_data
  UNION ALL
  SELECT 'phosphate.photos', id, unnest(photos)
  FROM watershed_field_data.phosphate_data
)
SELECT
  source,
  count(*) AS total_ids,
  count(*) FILTER (
    WHERE upload_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) AS not_uuid,
  count(*) FILTER (
    WHERE upload_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND NOT EXISTS (SELECT 1 FROM users.upload u WHERE u.id::text = lower(upload_id))
  ) AS no_matching_upload
FROM ids
GROUP BY source
ORDER BY source;

\echo '== 3b. the offending ids (if any)'
WITH ids AS (
  SELECT 'pmn.photos' AS source, id AS record_id, unnest(photos) AS upload_id
  FROM pmn.pmn_combined_field_data
  UNION ALL
  SELECT 'pmn.scum_photos', id, unnest(scum_photos)
  FROM pmn.pmn_combined_field_data
  UNION ALL
  SELECT 'phosphate.photos', id, unnest(photos)
  FROM watershed_field_data.phosphate_data
)
SELECT source, record_id, upload_id
FROM ids
WHERE upload_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   OR NOT EXISTS (SELECT 1 FROM users.upload u WHERE u.id::text = lower(upload_id))
ORDER BY source, record_id;

-- ---------------------------------------------------------------------------
-- 4. RBAC → single role column
-- ---------------------------------------------------------------------------
\echo '== 4. users by role count (0 roles has no backfill source; >1 means highest wins)'
SELECT role_count, count(*) AS users
FROM (
  SELECT u.id, count(ur.role_id) AS role_count
  FROM users.users u
  LEFT JOIN users.user_roles ur ON ur.user_id = u.id
  GROUP BY u.id
) t
GROUP BY role_count
ORDER BY role_count;

\echo '== 4b. role names in use (anything other than admin / volunteer needs a mapping)'
SELECT r.name, count(ur.user_id) AS users
FROM users.roles r
LEFT JOIN users.user_roles ur ON ur.role_id = r.id
GROUP BY r.name
ORDER BY r.name;

-- ---------------------------------------------------------------------------
-- 5. Phosphate measured_at sanity
-- ---------------------------------------------------------------------------
\echo '== 5. phosphate: measurement_time values (TIME column; expect all non-null)'
SELECT
  count(*) AS rows,
  count(*) FILTER (WHERE measurement_time IS NULL) AS null_time,
  count(*) FILTER (WHERE measurement_time = '00:00:00') AS midnight_time,
  min(measurement_date) AS earliest,
  max(measurement_date) AS latest
FROM watershed_field_data.phosphate_data;

-- ---------------------------------------------------------------------------
-- 6. Row counts (baseline for Step 4's before/after verification)
-- ---------------------------------------------------------------------------
\echo '== 6. row counts'
SELECT 'pmn.pmn_combined_field_data' AS tbl, count(*) FROM pmn.pmn_combined_field_data
UNION ALL SELECT 'watershed_field_data.phosphate_data', count(*) FROM watershed_field_data.phosphate_data
UNION ALL SELECT 'watershed_field_data.locations', count(*) FROM watershed_field_data.locations
UNION ALL SELECT 'users.users', count(*) FROM users.users
UNION ALL SELECT 'users.upload', count(*) FROM users.upload;

ROLLBACK;
