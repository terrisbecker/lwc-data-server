import { z } from "@hono/zod-openapi";
import { CYANO_LEVELS } from "../../db/schema";
import { paginationQuery } from "../../http/pagination";
import { boolQuery, dateOnly, decimal, text as textSchema, envelope, instant, listMeta, nullableInstantOut, uuidArray } from "../../schemas/common";

/** PMN records (CHANGELOG-v3.md §4 "PMN records"). */

const UNITS_UNKNOWN = "Unit not recorded; confirm with LWC.";

export const cyanoLevel = z
  .enum(CYANO_LEVELS)
  .openapi("CyanoLevel", { description: "Cyanobacteria genus abundance." });

const text = textSchema();

// Field descriptions, shared by the record and the input schema.
const describe = {
  sampled_on: "Pacific local date of the sample. Set whenever the date is known.",
  sampled_at:
    "When the sample was taken. Set only when both the date and the time were recorded, " +
    "so a date-only record never gets an invented time. Its Pacific date is `sampled_on`.",
  wind_direction: "Free text, e.g. `NW`.",
  wind_speed: "Free text, e.g. `5-10 mph`.",
  ph: "pH units.",
  salt_ppt: "Salinity, parts per thousand.",
  secchi: "Secchi-disk depth (water clarity). Unit not recorded; confirm with LWC.",
  photos: "Upload ids of general photos. Each must be an existing upload. Viewing them requires an account.",
  has_scum: "Surface scum (possible harmful algal bloom) observed. Always true when `scum_photos` is non-empty.",
  scum_photos:
    "Upload ids of scum photos: confirmed `image/*` uploads only. Publicly viewable via " +
    "`GET /v1/scum-photos/{id}/url`.",
} as const;

/** The record fields a client may write; every one optional in the input. */
const writable = {
  sampled_on: dateOnly.nullable().openapi({ description: describe.sampled_on }),
  sampled_at: instant.nullable().openapi({ description: describe.sampled_at }),
  sampling_site: text.nullable(),
  air_temperature: decimal.nullable().openapi({ description: UNITS_UNKNOWN }),
  weather: text.nullable(),
  wind_direction: text.nullable().openapi({ description: describe.wind_direction }),
  wind_speed: text.nullable().openapi({ description: describe.wind_speed }),
  barometric_pressure: decimal.nullable(),
  water_temperature: decimal.nullable().openapi({ description: UNITS_UNKNOWN }),
  ph: decimal.nullable().openapi({ description: describe.ph }),
  dissolved_oxygen: decimal.nullable().openapi({ description: UNITS_UNKNOWN }),
  conductivity: decimal.nullable().openapi({ description: UNITS_UNKNOWN }),
  total_dissolved_solids: decimal.nullable().openapi({ description: UNITS_UNKNOWN }),
  salt_ppt: decimal.nullable().openapi({ description: describe.salt_ppt }),
  aphanizomenon: cyanoLevel.nullable(),
  dolichospermum: cyanoLevel.nullable(),
  microcystis: cyanoLevel.nullable(),
  planktothrix: cyanoLevel.nullable(),
  raphidiopsis: cyanoLevel.nullable(),
  woronichinia: cyanoLevel.nullable(),
  secchi: decimal.nullable().openapi({ description: describe.secchi }),
  general_comments: text.nullable(),
  photos: uuidArray.openapi({ description: describe.photos }),
  has_scum: z.boolean().openapi({ description: describe.has_scum }),
  scum_photos: uuidArray.openapi({ description: describe.scum_photos }),
};

export const pmnRecord = z
  .object({
    id: z.uuid(),
    ...writable,
    sampled_at: nullableInstantOut.openapi({ description: describe.sampled_at }),
  })
  .openapi("PmnRecord", {
    description:
      "A PMN record. Every field except `id`, `photos`, `has_scum` and `scum_photos` is " +
      "nullable; null means the value wasn't collected. Units are not stored in this " +
      "dataset; confirm them with LWC before publishing derived figures.",
  });

export const pmnInput = z
  .strictObject(
    Object.fromEntries(Object.entries(writable).map(([k, v]) => [k, v.optional()])) as {
      [K in keyof typeof writable]: z.ZodOptional<(typeof writable)[K]>;
    },
  )
  .openapi("PmnInput", {
    description:
      "Body for create and partial update; every field is optional. Unknown fields, " +
      "including `id`, are rejected.\n\n" +
      "Dates: `sampled_at` without `sampled_on` sets `sampled_on` to its Pacific date. " +
      "Sending both with different Pacific dates, or a `sampled_at` with a null " +
      "`sampled_on`, is `400 INVALID_FIELD`. Checked against the merged record on PATCH.\n\n" +
      "Every `photos` id must be an existing upload (`400 INVALID_FIELD`).\n\n" +
      "Scum rules (checked against the merged record on PATCH; violations are " +
      "`400 PMN_SCUM_RULE_VIOLATION`):\n" +
      "- A non-empty `scum_photos` forces `has_scum` to `true`. Omit `has_scum` and the " +
      "server sets it; sending `false` alongside photos is rejected. To clear scum, " +
      'send `{ "has_scum": false, "scum_photos": [] }`.\n' +
      "- `has_scum: true` with no photos is fine (scum seen, no photo taken).\n" +
      "- An upload can't be in both `photos` and `scum_photos`.\n" +
      "- Every scum photo must be a confirmed `image/*` upload. Adding one makes that " +
      "image publicly viewable.",
  });

export type PmnRecordOut = z.input<typeof pmnRecord>;
export type PmnInput = z.infer<typeof pmnInput>;

export const listPmnQuery = paginationQuery.extend({
  has_scum: boolQuery.optional().openapi({
    description: "Keep only records with (`true`) or without (`false`) scum.",
  }),
});

export const pmnList = z.object({
  data: z.array(pmnRecord),
  message: z.string().optional(),
  meta: listMeta.extend({
    filters: z
      .object({ has_scum: z.boolean() })
      .optional()
      .openapi({ description: "Echoes `has_scum` when it was given." }),
  }),
});

export const pmnRecordEnvelope = z.object({
  ...envelope(pmnRecord).shape,
  meta: z.object({ id: z.uuid() }).openapi({ description: "The record id." }),
});
