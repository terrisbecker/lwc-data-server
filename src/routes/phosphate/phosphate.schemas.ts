import { z } from "@hono/zod-openapi";
import { paginationQuery } from "../../http/pagination";
import { dateOnly, decimal, envelope, instant, instantOut, listEnvelope, uuidArray } from "../../schemas/common";

/** Phosphate records (CHANGELOG-v3.md §4 "Phosphate records"). */

export const location = z
  .object({
    id: z.uuid(),
    name: z.string(),
    latitude: z.number(),
    longitude: z.number(),
    description: z.string().nullable(),
  })
  .openapi("Location", { description: "A sampling site." });

const describe = {
  lab_case_file_number: "Lab case/file number.",
  location_id: "Sampling location. Must be an existing location (`400 PHOSPHATE_LOCATION_UNKNOWN`).",
  measured_at: "When the sample was taken. Recorded as Pacific local time, stored as an instant.",
  analysis_date: "Date the lab analysed the sample.",
  analyte_id: "Analyte code, e.g. `TOTAL-P`.",
  analyte_level: "Measured concentration, in `unit`.",
  unit: "Unit for `analyte_level`, e.g. `mg/L`.",
  photos: "Upload ids of photos. Each must be an existing upload. Viewing them requires an account.",
} as const;

const writable = {
  lab_case_file_number: z.int32().openapi({ description: describe.lab_case_file_number }),
  location_id: z.uuid().openapi({ description: describe.location_id }),
  measured_at: instant.openapi({ description: describe.measured_at }),
  analysis_date: dateOnly.openapi({ description: describe.analysis_date }),
  analyte_id: z.string().max(50).openapi({ description: describe.analyte_id }),
  analyte_level: decimal.openapi({ description: describe.analyte_level }),
  unit: z.string().max(50).openapi({ description: describe.unit }),
  notes: z.string().nullable(),
  photos: uuidArray.openapi({ description: describe.photos }),
};

export const phosphateRecord = z
  .object({
    id: z.uuid(),
    ...writable,
    measured_at: instantOut.openapi({ description: describe.measured_at }),
    location: location.openapi({ description: "The sampling site, joined in. Read-only; send `location_id` on writes." }),
  })
  .openapi("PhosphateRecord", {
    description: "A lab phosphate result. `notes` is the only nullable field.",
  });

export const phosphateCreate = z
  .strictObject({
    ...writable,
    notes: writable.notes.optional(),
    photos: writable.photos.optional(),
  })
  .openapi("PhosphateCreate", {
    description:
      "Unknown fields, including `id` and `location`, are rejected. Every `photos` id must " +
      "be an existing upload (`400 INVALID_FIELD`).",
  });

export const phosphateUpdate = z
  .strictObject(
    Object.fromEntries(Object.entries(writable).map(([k, v]) => [k, v.optional()])) as {
      [K in keyof typeof writable]: z.ZodOptional<(typeof writable)[K]>;
    },
  )
  .openapi("PhosphateUpdate", { description: "Partial update: the PhosphateCreate fields, all optional." });

export type PhosphateCreate = z.infer<typeof phosphateCreate>;
export type PhosphateUpdate = z.infer<typeof phosphateUpdate>;

export const listPhosphateQuery = paginationQuery;

export const phosphateList = listEnvelope(phosphateRecord);

export const phosphateRecordEnvelope = z.object({
  ...envelope(phosphateRecord).shape,
  meta: z.object({ id: z.uuid() }).openapi({ description: "The record id." }),
});
