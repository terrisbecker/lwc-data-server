import type { Storage } from "../../src/storage";

/**
 * A Storage that signs nothing: URLs are deterministic strings tests can assert on.
 * Pass `overrides` to make a method fail.
 */
export function stubStorage(overrides: Partial<Storage> = {}): Storage {
  return {
    presignPut: async (key, contentType) =>
      `https://s3.test/put/${key}?content-type=${encodeURIComponent(contentType)}`,
    presignGet: async (key, name) => `https://s3.test/${key}?filename=${encodeURIComponent(name)}`,
    ...overrides,
  };
}
