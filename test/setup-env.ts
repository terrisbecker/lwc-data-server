import { inject } from "vitest";

// Runs before each test file's imports are evaluated, so modules that read env at
// init (src/db, jwt middleware, s3) see test values. src/db's shared client points
// at the container's default database; tests that need isolation use
// helpers/db.ts freshDatabase().
process.env.DATABASE_URL = inject("pgAdminUrl");
process.env.DATABASE_SSL = "false";
process.env.JWT_SECRET ??= "test-secret-not-for-production-0123456789";
process.env.AWS_REGION ??= "us-east-1";
process.env.S3_BUCKET_NAME ??= "lwc-test-bucket";
