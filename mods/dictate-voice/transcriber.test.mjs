import test from "node:test";
import assert from "node:assert/strict";
import { createTranscriber } from "./transcriber.js";
import { CODES, DictationError } from "./errors.js";
import { PHASE } from "./view-model.js";

function harness({ key = false, local = "ready", groqError = null, toolMissing = false } = {}) {
  const events = [];
  const groq = {
    hasKey: async () => key,
    secretToolMissing: () => toolMissing,
    transcribe: async (wav) => {
      events.push(["groq.transcribe", wav]);
      if (groqError) throw groqError;
      return "groq text";
    },
    cancel: async (wav) => events.push(["groq.cancel", wav]),
  };
  const whisper = {
    status: async () => local,
    warmUp: async () => {
      events.push(["whisper.warmUp"]);
      return true;
    },
    transcribe: async (wav) => {
      events.push(["whisper.transcribe", wav]);
      return "local text";
    },
    cancel: async (wav) => events.push(["whisper.cancel", wav]),
  };
  return { events, transcriber: createTranscriber({ groq, whisper }) };
}

test("should prefer groq whenever a key exists, even without a local whisper", async () => {
  const h = harness({ key: true, local: "whisper_missing" });
  assert.equal(await h.transcriber.status(), "ready");
  assert.equal(await h.transcriber.warmUp(), false);
  assert.equal(await h.transcriber.transcribe("/d/w.wav"), "groq text");
  assert.deepEqual(h.events, [["groq.transcribe", "/d/w.wav"]]);
});

test("should use the local whisper when there is no key and it is ready", async () => {
  const h = harness({ key: false, local: "ready" });
  assert.equal(await h.transcriber.status(), "ready");
  assert.equal(await h.transcriber.warmUp(), true);
  assert.equal(await h.transcriber.transcribe("/d/w.wav"), "local text");
  assert.deepEqual(h.events, [["whisper.warmUp"], ["whisper.transcribe", "/d/w.wav"]]);
});

test("should ask for the groq key when there is no key and no whisper", async () => {
  const h = harness({ key: false, local: "whisper_missing" });
  assert.equal(await h.transcriber.status(), PHASE.GROQ_KEY_MISSING);
});

test("should ask for the groq key when there is no key and the local model is missing", async () => {
  const h = harness({ key: false, local: "model_missing" });
  assert.equal(await h.transcriber.status(), PHASE.GROQ_KEY_MISSING);
});

for (const code of [CODES.GROQ_RATE_LIMITED, CODES.GROQ_OFFLINE, CODES.GROQ_TIMEOUT]) {
  test(`should fall back to the local whisper when groq fails with ${code}`, async () => {
    const h = harness({ key: true, local: "ready", groqError: new DictationError(code) });
    await h.transcriber.status();
    assert.equal(await h.transcriber.transcribe("/d/w.wav"), "local text");
    assert.deepEqual(h.events, [["groq.transcribe", "/d/w.wav"], ["whisper.transcribe", "/d/w.wav"]]);
  });

  test(`should show the groq error ${code} when the local whisper is not ready`, async () => {
    const error = new DictationError(code);
    const h = harness({ key: true, local: "model_missing", groqError: error });
    await h.transcriber.status();
    await assert.rejects(h.transcriber.transcribe("/d/w.wav"), (thrown) => thrown === error);
    assert.deepEqual(h.events, [["groq.transcribe", "/d/w.wav"]]);
  });
}

for (const code of [CODES.GROQ_KEY_INVALID, CODES.TRANSCRIPTION]) {
  test(`should not fall back when groq fails with ${code}`, async () => {
    const error = new DictationError(code);
    const h = harness({ key: true, local: "ready", groqError: error });
    await h.transcriber.status();
    await assert.rejects(h.transcriber.transcribe("/d/w.wav"), (thrown) => thrown === error);
    assert.deepEqual(h.events, [["groq.transcribe", "/d/w.wav"]]);
  });
}

test("should report a missing secret-tool when there is no key and no usable local whisper", async () => {
  const h = harness({ key: false, local: "whisper_missing", toolMissing: true });
  assert.equal(await h.transcriber.status(), PHASE.SECRET_TOOL_MISSING);
});

test("should keep using the local whisper when secret-tool is missing", async () => {
  const h = harness({ key: false, local: "ready", toolMissing: true });
  assert.equal(await h.transcriber.status(), "ready");
});

test("should cancel both backends", async () => {
  const h = harness();
  await h.transcriber.cancel("/d/w.wav");
  assert.deepEqual(h.events.map((event) => event[0]).sort(), ["groq.cancel", "whisper.cancel"]);
});
