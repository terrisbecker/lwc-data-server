import "dotenv/config";
import { defineConfig } from "drizzle-kit";

// drizzle-kit only (generate / pull). The app and scripts/migrate.ts apply
// migrations with drizzle-orm's migrator, so drizzle-kit never ships at runtime.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  schemaFilter: ["camas", "pmn", "users", "watershed_field_data"],
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgresql://lwc:lwc@localhost:5432/lwc_data",
    ssl: process.env.DATABASE_SSL === "false" ? false : undefined,
  },
});
