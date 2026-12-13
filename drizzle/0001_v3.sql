-- v3 data migration: v2 (Prisma) schema -> v3 (CHANGELOG-v3.md §4).
--
-- Hand-written; drizzle-kit can't infer renames or data transforms. It ends on
-- exactly what src/db/schema.ts declares (names included: see the FK renames), so
-- drizzle/meta/0001_snapshot.json is the v3 schema and later `drizzle-kit generate`
-- diffs start from it.
--
-- The drizzle migrator runs every pending migration in ONE transaction, so any
-- RAISE EXCEPTION below rolls the whole thing back and the v2 schema is untouched.
--
-- Rules:
--   - Columns are renamed (RENAME COLUMN), never dropped and re-added, so no data is lost.
--   - Every backfill/cast is followed by an assertion. A mismatch aborts.
--   - Values the mapping doesn't know abort with a list of them. They are not
--     guessed; extend the mapping after checking scripts/v3-precheck.sql output.
--   - timestamptz columns become precision 3 (ms): the API round-trips them through
--     JS Dates (keyset cursors). That rounds sub-millisecond parts of created_at /
--     updated_at only; field-data times come from TIME values with whole seconds.

-- ---------------------------------------------------------------------------
-- 0. Row-count baseline (compared at the end)
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE v3_counts ON COMMIT DROP AS
SELECT 'pmn' AS tbl, count(*) AS n FROM pmn.pmn_combined_field_data
UNION ALL SELECT 'phosphate', count(*) FROM watershed_field_data.phosphate_data
UNION ALL SELECT 'locations', count(*) FROM watershed_field_data.locations
UNION ALL SELECT 'users', count(*) FROM users.users
UNION ALL SELECT 'upload', count(*) FROM users.upload;

-- ---------------------------------------------------------------------------
-- 1. users: RBAC tables -> single role column (highest wins: admin > volunteer)
-- ---------------------------------------------------------------------------
CREATE TYPE users.role AS ENUM ('volunteer', 'admin');

DO $$
DECLARE bad text;
BEGIN
  -- A user with no admin/volunteer role has no safe backfill value: defaulting
  -- them to volunteer could grant write access they never had. Abort instead.
  SELECT string_agg(u.email, ', ') INTO bad
  FROM users.users u
  WHERE NOT EXISTS (
    SELECT 1 FROM users.user_roles ur JOIN users.roles r ON r.id = ur.role_id
    WHERE ur.user_id = u.id AND r.name IN ('admin', 'volunteer')
  );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'v3: users with no admin/volunteer role (assign one first): %', bad;
  END IF;
END $$;

ALTER TABLE users.users ADD COLUMN role users.role;
UPDATE users.users u
SET role = CASE
  WHEN EXISTS (
    SELECT 1 FROM users.user_roles ur JOIN users.roles r ON r.id = ur.role_id
    WHERE ur.user_id = u.id AND r.name = 'admin'
  ) THEN 'admin'::users.role
  ELSE 'volunteer'::users.role
END;
ALTER TABLE users.users
  ALTER COLUMN role SET DEFAULT 'volunteer',
  ALTER COLUMN role SET NOT NULL,
  -- Prisma generated these client-side; the database owns them in v3.
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ALTER COLUMN created_at TYPE timestamp(3) with time zone,
  ALTER COLUMN created_at SET DEFAULT now(),
  ALTER COLUMN updated_at TYPE timestamp(3) with time zone,
  ALTER COLUMN updated_at SET DEFAULT now();

DROP TABLE users.role_permissions;
DROP TABLE users.user_roles;
DROP TABLE users.permissions;
DROP TABLE users.roles;

CREATE INDEX users_list_idx ON users.users USING btree (created_at DESC NULLS LAST, id DESC NULLS LAST);

-- ---------------------------------------------------------------------------
-- 2. uploads: status enum, DB-side timestamps, FK name
-- ---------------------------------------------------------------------------
CREATE TYPE users.upload_status AS ENUM ('pending', 'confirmed');

DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(DISTINCT quote_literal(status), ', ') INTO bad
  FROM users.upload
  WHERE lower(trim(status)) NOT IN ('pending', 'confirmed');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'v3: unmapped upload.status values: %', bad;
  END IF;
END $$;

ALTER TABLE users.upload
  ALTER COLUMN status DROP DEFAULT,
  ALTER COLUMN status TYPE users.upload_status USING lower(trim(status))::users.upload_status,
  ALTER COLUMN status SET DEFAULT 'pending',
  ALTER COLUMN created_at TYPE timestamp(3) with time zone,
  ALTER COLUMN created_at SET DEFAULT now(),
  ALTER COLUMN updated_at TYPE timestamp(3) with time zone,
  ALTER COLUMN updated_at SET DEFAULT now();

ALTER TABLE users.upload RENAME CONSTRAINT upload_user_id_fkey TO upload_user_id_users_id_fk;

CREATE INDEX upload_list_idx ON users.upload USING btree (user_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

-- ---------------------------------------------------------------------------
-- 3. pmn
-- ---------------------------------------------------------------------------
ALTER TABLE pmn.pmn_combined_field_data RENAME COLUMN barometeric_pressure TO barometric_pressure;

-- 3a. sample_date + sample_time -> sampled_on + sampled_at
DO $$
DECLARE n bigint;
BEGIN
  -- A time without a date can't be placed on an instant, and sampled_on would be
  -- null, so the time would be silently lost. Abort and decide per record.
  SELECT count(*) INTO n FROM pmn.pmn_combined_field_data
  WHERE sample_time IS NOT NULL AND sample_date IS NULL;
  IF n > 0 THEN
    RAISE EXCEPTION 'v3: % pmn rows have sample_time but no sample_date', n;
  END IF;
END $$;

ALTER TABLE pmn.pmn_combined_field_data
  ADD COLUMN sampled_on date,
  ADD COLUMN sampled_at timestamp(3) with time zone;

-- date + time is a local timestamp; AT TIME ZONE reads it as Pacific local time
-- (DST-aware) and yields the instant.
UPDATE pmn.pmn_combined_field_data
SET sampled_on = sample_date,
    sampled_at = CASE
      WHEN sample_date IS NOT NULL AND sample_time IS NOT NULL
      THEN (sample_date + sample_time) AT TIME ZONE 'America/Los_Angeles'
    END;

DO $$
DECLARE dates bigint; both_parts bigint; ons bigint; ats bigint;
BEGIN
  SELECT count(sample_date), count(*) FILTER (WHERE sample_date IS NOT NULL AND sample_time IS NOT NULL),
         count(sampled_on), count(sampled_at)
  INTO dates, both_parts, ons, ats
  FROM pmn.pmn_combined_field_data;
  IF ons <> dates OR ats <> both_parts THEN
    RAISE EXCEPTION 'v3: pmn date backfill mismatch: sampled_on %/% sampled_at %/%', ons, dates, ats, both_parts;
  END IF;
END $$;

ALTER TABLE pmn.pmn_combined_field_data
  DROP COLUMN sample_date,
  DROP COLUMN sample_time;

-- 3b. cyanobacteria genera -> pmn.cyano_level. Case-insensitive; blank -> null.
CREATE TYPE pmn.cyano_level AS ENUM ('no', 'yes', 'elevated');

DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(DISTINCT genus || '=' || quote_literal(value), ', ') INTO bad
  FROM pmn.pmn_combined_field_data,
  LATERAL (VALUES
    ('aphanizomenon', aphanizomenon),
    ('dolichospermum', dolichospermum),
    ('microcystis', microcystis),
    ('planktothrix', planktothrix),
    ('raphidiopsis', raphidiopsis),
    ('woronichinia', woronichinia)
  ) AS g(genus, value)
  WHERE nullif(trim(value), '') IS NOT NULL
    AND lower(trim(value)) NOT IN ('no', 'yes', 'elevated');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'v3: unmapped cyanobacteria values (extend the mapping or fix the rows): %', bad;
  END IF;
END $$;

ALTER TABLE pmn.pmn_combined_field_data
  ALTER COLUMN aphanizomenon  TYPE pmn.cyano_level USING lower(nullif(trim(aphanizomenon), ''))::pmn.cyano_level,
  ALTER COLUMN dolichospermum TYPE pmn.cyano_level USING lower(nullif(trim(dolichospermum), ''))::pmn.cyano_level,
  ALTER COLUMN microcystis    TYPE pmn.cyano_level USING lower(nullif(trim(microcystis), ''))::pmn.cyano_level,
  ALTER COLUMN planktothrix   TYPE pmn.cyano_level USING lower(nullif(trim(planktothrix), ''))::pmn.cyano_level,
  ALTER COLUMN raphidiopsis   TYPE pmn.cyano_level USING lower(nullif(trim(raphidiopsis), ''))::pmn.cyano_level,
  ALTER COLUMN woronichinia   TYPE pmn.cyano_level USING lower(nullif(trim(woronichinia), ''))::pmn.cyano_level;

-- 3c. photo arrays: text[] (nullable) -> uuid[] NOT NULL. A non-UUID id makes the
-- cast itself fail (pre-check §3 must show zero first).
ALTER TABLE pmn.pmn_combined_field_data
  ALTER COLUMN photos DROP DEFAULT,
  ALTER COLUMN photos TYPE uuid[] USING coalesce(photos, '{}')::uuid[],
  ALTER COLUMN photos SET DEFAULT '{}'::uuid[],
  ALTER COLUMN photos SET NOT NULL,
  ALTER COLUMN scum_photos DROP DEFAULT,
  ALTER COLUMN scum_photos TYPE uuid[] USING coalesce(scum_photos, '{}')::uuid[],
  ALTER COLUMN scum_photos SET DEFAULT '{}'::uuid[],
  ALTER COLUMN scum_photos SET NOT NULL;

CREATE INDEX pmn_records_list_idx ON pmn.pmn_combined_field_data USING btree (sampled_on DESC NULLS LAST, id DESC NULLS LAST);

-- ---------------------------------------------------------------------------
-- 4. watershed_field_data
-- ---------------------------------------------------------------------------
-- 4a. locations: loc_id / loc_name -> id / name (the FK follows the rename)
ALTER TABLE watershed_field_data.locations RENAME COLUMN loc_id TO id;
ALTER TABLE watershed_field_data.locations RENAME COLUMN loc_name TO name;
ALTER TABLE watershed_field_data.locations ALTER COLUMN id SET DEFAULT gen_random_uuid();

-- 4b. phosphate_data
ALTER TABLE watershed_field_data.phosphate_data RENAME COLUMN loc_id TO location_id;
ALTER TABLE watershed_field_data.phosphate_data
  RENAME CONSTRAINT phosphate_data_loc_id_fkey TO phosphate_data_location_id_locations_id_fk;
ALTER TABLE watershed_field_data.phosphate_data ALTER COLUMN id SET DEFAULT gen_random_uuid();

ALTER TABLE watershed_field_data.phosphate_data ADD COLUMN measured_at timestamp(3) with time zone;
UPDATE watershed_field_data.phosphate_data
SET measured_at = (measurement_date + measurement_time) AT TIME ZONE 'America/Los_Angeles';

DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM watershed_field_data.phosphate_data WHERE measured_at IS NULL;
  IF n > 0 THEN
    RAISE EXCEPTION 'v3: % phosphate rows have no measured_at after backfill', n;
  END IF;
END $$;

ALTER TABLE watershed_field_data.phosphate_data
  ALTER COLUMN measured_at SET NOT NULL,
  DROP COLUMN measurement_date,
  DROP COLUMN measurement_time,
  ALTER COLUMN photos DROP DEFAULT,
  ALTER COLUMN photos TYPE uuid[] USING coalesce(photos, '{}')::uuid[],
  ALTER COLUMN photos SET DEFAULT '{}'::uuid[],
  ALTER COLUMN photos SET NOT NULL;

CREATE INDEX phosphate_records_list_idx ON watershed_field_data.phosphate_data USING btree (measured_at DESC NULLS LAST, id DESC NULLS LAST);

-- ---------------------------------------------------------------------------
-- 5. Photo ids that reference no upload. Not fatal: the API checks existence on
-- write, and the scum-photo endpoint 404s an orphan anyway. Reported so the
-- rehearsal log shows them.
-- ---------------------------------------------------------------------------
DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM (
    SELECT unnest(photos) AS id FROM pmn.pmn_combined_field_data
    UNION ALL SELECT unnest(scum_photos) FROM pmn.pmn_combined_field_data
    UNION ALL SELECT unnest(photos) FROM watershed_field_data.phosphate_data
  ) ids
  WHERE NOT EXISTS (SELECT 1 FROM users.upload u WHERE u.id = ids.id);
  IF n > 0 THEN
    RAISE NOTICE 'v3: % photo ids reference no upload (left in place)', n;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Row counts unchanged
-- ---------------------------------------------------------------------------
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(c.tbl || ' ' || c.n || '->' || a.n, ', ') INTO bad
  FROM v3_counts c
  JOIN (
    SELECT 'pmn' AS tbl, count(*) AS n FROM pmn.pmn_combined_field_data
    UNION ALL SELECT 'phosphate', count(*) FROM watershed_field_data.phosphate_data
    UNION ALL SELECT 'locations', count(*) FROM watershed_field_data.locations
    UNION ALL SELECT 'users', count(*) FROM users.users
    UNION ALL SELECT 'upload', count(*) FROM users.upload
  ) a USING (tbl)
  WHERE a.n <> c.n;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'v3: row counts changed: %', bad;
  END IF;
END $$;
