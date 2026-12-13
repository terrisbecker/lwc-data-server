import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/** Lifetime of a presigned download URL (`meta.expires_in_seconds`). */
export const GET_EXPIRY_SECONDS = 900; // 15 min

/**
 * Object storage as the v3 routes use it. createApp takes one, like `db`, so tests
 * can pass a stub instead of signing against S3. The uploads feature adds the
 * presigned PUT here.
 */
export interface Storage {
  /** A presigned GET for `objectKey`, served inline as `filename`. */
  presignGet(objectKey: string, filename: string): Promise<string>;
}

/**
 * The S3-backed Storage. Like v2's src/s3.ts it fails closed: createApp calls this
 * at startup when no Storage is passed, so a missing AWS_REGION or S3_BUCKET_NAME
 * stops the server rather than failing the first download.
 */
export function s3Storage(env: NodeJS.ProcessEnv = process.env): Storage {
  const region = env.AWS_REGION;
  const bucket = env.S3_BUCKET_NAME;
  if (!region) {
    throw new Error("AWS_REGION is not set. Refusing to start — configure AWS_REGION in the environment.");
  }
  if (!bucket) {
    throw new Error(
      "S3_BUCKET_NAME is not set. Refusing to start — configure S3_BUCKET_NAME in the environment.",
    );
  }
  const s3 = new S3Client({ region });
  return {
    presignGet(objectKey, filename) {
      const command = new GetObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        ResponseContentDisposition: `inline; filename="${filename}"`,
      });
      return getSignedUrl(s3, command, { expiresIn: GET_EXPIRY_SECONDS });
    },
  };
}
