-- v2 baseline: the schema produced by prisma/migrations (all 6), taken verbatim
-- from `pg_dump --schema-only --no-owner --no-privileges` of the four app schemas
-- (session SETs stripped).
--
-- Fresh databases (tests, CI, a new local DB) run this normally. Databases that
-- already ran the Prisma migrations (prod, an existing local DB) must NOT run it:
-- `npm run db:baseline` records it as applied instead (scripts/baseline.ts).
CREATE SCHEMA camas;
CREATE SCHEMA pmn;
CREATE SCHEMA users;
CREATE SCHEMA watershed_field_data;
CREATE TABLE camas.camas_city_data (
    id uuid NOT NULL,
    location character varying(255),
    date date,
    "time" time(6) without time zone,
    depth numeric,
    temp_c numeric,
    do_percent numeric,
    do_mg_l numeric,
    spc_us_cm numeric,
    c_us_cm numeric,
    tds_mg_l numeric,
    ph numeric,
    chl_a_rfu numeric,
    phyc_rfu numeric,
    turbidity numeric
);
CREATE TABLE pmn.pmn_combined_field_data (
    sample_date date,
    sample_time time(6) without time zone,
    sampling_site text,
    air_temperature numeric,
    weather text,
    wind_direction text,
    wind_speed text,
    barometeric_pressure numeric,
    water_temperature numeric,
    ph numeric,
    dissolved_oxygen numeric,
    conductivity numeric,
    total_dissolved_solids numeric,
    salt_ppt numeric,
    aphanizomenon text,
    dolichospermum text,
    microcystis text,
    planktothrix text,
    raphidiopsis text,
    woronichinia text,
    general_comments text,
    secchi numeric,
    photos text[] DEFAULT ARRAY[]::text[],
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    has_scum boolean DEFAULT false NOT NULL,
    scum_photos text[] DEFAULT ARRAY[]::text[]
);
CREATE TABLE users.permissions (
    id uuid NOT NULL,
    name text NOT NULL,
    description text
);
CREATE TABLE users.role_permissions (
    role_id uuid NOT NULL,
    permission_id uuid NOT NULL
);
CREATE TABLE users.roles (
    id uuid NOT NULL,
    name text NOT NULL,
    description text
);
CREATE TABLE users.upload (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    original_name text NOT NULL,
    object_key text NOT NULL,
    content_type text NOT NULL,
    size_bytes integer NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp(6) with time zone NOT NULL
);
CREATE TABLE users.user_roles (
    user_id uuid NOT NULL,
    role_id uuid NOT NULL,
    assigned_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE TABLE users.users (
    id uuid NOT NULL,
    email text NOT NULL,
    password_hash text NOT NULL,
    name text,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp(6) with time zone NOT NULL
);
CREATE TABLE watershed_field_data.locations (
    loc_id uuid NOT NULL,
    loc_name text NOT NULL,
    latitude double precision NOT NULL,
    longitude double precision NOT NULL,
    description text
);
CREATE TABLE watershed_field_data.phosphate_data (
    id uuid NOT NULL,
    lab_case_file_number integer NOT NULL,
    loc_id uuid NOT NULL,
    measurement_date date NOT NULL,
    measurement_time time(6) without time zone NOT NULL,
    analysis_date date NOT NULL,
    analyte_id character varying(50) NOT NULL,
    analyte_level double precision NOT NULL,
    unit character varying(50) NOT NULL,
    notes text,
    photos text[] DEFAULT ARRAY[]::text[]
);
ALTER TABLE ONLY camas.camas_city_data
    ADD CONSTRAINT camas_city_data_pkey PRIMARY KEY (id);
ALTER TABLE ONLY pmn.pmn_combined_field_data
    ADD CONSTRAINT pmn_combined_field_data_pkey PRIMARY KEY (id);
ALTER TABLE ONLY users.permissions
    ADD CONSTRAINT permissions_pkey PRIMARY KEY (id);
ALTER TABLE ONLY users.role_permissions
    ADD CONSTRAINT role_permissions_pkey PRIMARY KEY (role_id, permission_id);
ALTER TABLE ONLY users.roles
    ADD CONSTRAINT roles_pkey PRIMARY KEY (id);
ALTER TABLE ONLY users.upload
    ADD CONSTRAINT upload_pkey PRIMARY KEY (id);
ALTER TABLE ONLY users.user_roles
    ADD CONSTRAINT user_roles_pkey PRIMARY KEY (user_id, role_id);
ALTER TABLE ONLY users.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);
ALTER TABLE ONLY watershed_field_data.locations
    ADD CONSTRAINT locations_pkey PRIMARY KEY (loc_id);
ALTER TABLE ONLY watershed_field_data.phosphate_data
    ADD CONSTRAINT phosphate_data_pkey PRIMARY KEY (id);
CREATE UNIQUE INDEX permissions_name_key ON users.permissions USING btree (name);
CREATE UNIQUE INDEX roles_name_key ON users.roles USING btree (name);
CREATE UNIQUE INDEX upload_object_key_key ON users.upload USING btree (object_key);
CREATE UNIQUE INDEX users_email_key ON users.users USING btree (email);
ALTER TABLE ONLY users.role_permissions
    ADD CONSTRAINT role_permissions_permission_id_fkey FOREIGN KEY (permission_id) REFERENCES users.permissions(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE ONLY users.role_permissions
    ADD CONSTRAINT role_permissions_role_id_fkey FOREIGN KEY (role_id) REFERENCES users.roles(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE ONLY users.upload
    ADD CONSTRAINT upload_user_id_fkey FOREIGN KEY (user_id) REFERENCES users.users(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE ONLY users.user_roles
    ADD CONSTRAINT user_roles_role_id_fkey FOREIGN KEY (role_id) REFERENCES users.roles(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE ONLY users.user_roles
    ADD CONSTRAINT user_roles_user_id_fkey FOREIGN KEY (user_id) REFERENCES users.users(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE ONLY watershed_field_data.phosphate_data
    ADD CONSTRAINT phosphate_data_loc_id_fkey FOREIGN KEY (loc_id) REFERENCES watershed_field_data.locations(loc_id);
