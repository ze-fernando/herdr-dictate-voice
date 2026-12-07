import test from "node:test";
import assert from "node:assert/strict";
import { CODES, DictationError, guard } from "./errors.js";

test("should carry the code and the cause", () => {
  const cause = new Error("boom");
  const error = new DictationError(CODES.PASTE, cause);
  assert.equal(error.code, "paste_failed");
  assert.equal(error.name, "DictationError");
  assert.equal(error.cause, cause);
  assert.ok(error instanceof Error);
});

test("should return the result when the work succeeds", async () => {
  assert.equal(await guard(CODES.PASTE, async () => 7), 7);
});

test("should wrap an unknown failure with the given code", async () => {
  const cause = new Error("raw");
  await assert.rejects(
    guard(CODES.MICROPHONE, async () => {
      throw cause;
    }),
    (error) => error.code === "microphone_unavailable" && error.cause === cause,
  );
});

test("should keep a dictation error untouched", async () => {
  const original = new DictationError(CODES.NO_SPEECH);
  await assert.rejects(
    guard(CODES.PASTE, async () => {
      throw original;
    }),
    (error) => error === original,
  );
});
