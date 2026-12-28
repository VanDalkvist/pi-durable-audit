import { Effect } from "effect";
import { ERROR_CODES } from "./constants.mjs";
import { PiDurableReaderError, UnsupportedSchemaError, classifyReadError } from "./errors.mjs";
import { validateHarnessOptions } from "./options.mjs";
import { assembleResult, buildUnsupportedResult, readThreadsFromHarness, readThreadsFromHarnessPaged } from "./reading.mjs";

const SOURCE_KIND = "pi-durable-session";

function isHarnessLike(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof value.commit === "function" &&
    typeof value.conversation === "function" &&
    typeof value.snapshot === "function"
  );
}

async function importHarnessDeps() {
  const [durable, chordContext] = await Promise.all([
    import("@earendil-works/pi-durable"),
    import("@earendil-works/chord/context"),
  ]);
  return { UsageDoc: durable.UsageDoc, BACKGROUND_CONTEXT: chordContext.BACKGROUND_CONTEXT };
}

/**
 * Reads explicit allowlisted conversations from an already open public Durable Harness (live or readOnly).
 * Acquires no resources of its own and never closes the caller's Harness; reads only (no write commit).
 */
export async function readHarnessSnapshot(harness, options) {
  const normalized = validateHarnessOptions(options);
  if (!isHarnessLike(harness)) throw new PiDurableReaderError(ERROR_CODES.INVALID_HARNESS);

  let deps;
  try {
    deps = await importHarnessDeps();
  } catch (error) {
    throw new PiDurableReaderError(ERROR_CODES.PI_DURABLE_UNAVAILABLE, { cause: error });
  }

  const paged = normalized.paging !== undefined;
  const program = Effect.tryPromise({
    try: () => (paged
      ? readThreadsFromHarnessPaged(harness, deps.BACKGROUND_CONTEXT, normalized, deps.UsageDoc, null)
      : readThreadsFromHarness(harness, deps.BACKGROUND_CONTEXT, normalized, deps.UsageDoc)),
    catch: (error) => classifyReadError(error),
  }).pipe(
    Effect.map((read) =>
      assembleResult({
        normalized,
        source: {
          kind: SOURCE_KIND,
          inputFormatVersion: "pi-durable-1.12.0",
          storeSchemaVersion: "unknown",
          completeness: "complete",
          inputSha256: null,
        },
        threads: read.threads,
        issues: read.issues,
        ...(read.paging === undefined ? {} : { paging: read.paging }),
      }),
    ),
    Effect.catch((error) => {
      if (error instanceof UnsupportedSchemaError) {
        return Effect.succeed(buildUnsupportedResult(normalized, SOURCE_KIND, error.issueCode));
      }
      return Effect.fail(error);
    }),
  );

  try {
    return await Effect.runPromise(program);
  } catch (error) {
    if (error instanceof PiDurableReaderError) throw error;
    throw new PiDurableReaderError(ERROR_CODES.READ_FAILED, { cause: error });
  }
}
