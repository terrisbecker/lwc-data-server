import "dotenv/config";
import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { db, pool } from "./db/index";

/**
 * Production entry point. `import "dotenv/config"` must stay first: src/db/index
 * and the JWT middleware read the environment when they load, and fail closed
 * (DATABASE_URL, DATABASE_SSL_CA, JWT_SECRET; AWS_REGION and S3_BUCKET_NAME when
 * createApp builds the S3 storage; openapi.yaml when it reads the spec).
 */
const port = Number(process.env.PORT) || 3000;

const server = serve({ fetch: createApp({ db }).fetch, port }, (info) => {
  console.log(`Server listening on port ${info.port}`);
});

// `docker stop` sends SIGTERM. Stop accepting connections, let in-flight requests
// finish, close the pool, then exit; Docker kills the process after 10s regardless.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    console.log(`${signal}: shutting down`);
    server.close(() => {
      pool.end().finally(() => process.exit(0));
    });
  });
}
