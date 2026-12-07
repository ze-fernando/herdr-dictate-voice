import test from "node:test";
import assert from "node:assert/strict";
import { createTranscriber } from "./transcriber.js";
import { PHASE } from "./view-model.js";

function harness({ key = false, local = "ready" } = {}) {
  const events = [];
  const groq = {
    hasKey: async () => key,
    transcribe: async (wav) => {
      events.push(["groq.transcribe", wav]);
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

test("should keep reporting a missing model when whisper exists without one", async () => {
  const h = harness({ key: false, local: "model_missing" });
  assert.equal(await h.transcriber.status(), "model_missing");
});

test("should cancel both backends", async () => {
  const h = harness();
  await h.transcriber.cancel("/d/w.wav");
  assert.deepEqual(h.events.map((event) => event[0]).sort(), ["groq.cancel", "whisper.cancel"]);
});
