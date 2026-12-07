import test from "node:test";
import assert from "node:assert/strict";
import { createDictation } from "./dictation.js";
import { PHASE } from "./view-model.js";
import { CODES, DictationError } from "./errors.js";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function harness(overrides = {}) {
  const events = [];
  const recording = deferred();
  let clock = 1000;
  const deps = {
    whisper: {
      status: async () => "ready",
      warmUp: async () => true,
      transcribe: async (wav) => {
        events.push(["transcribe", wav]);
        return " Olá Claude ";
      },
    },
    recorder: {
      wav: "/d/dictation.wav",
      record: () => {
        events.push(["record"]);
        return recording.promise;
      },
      stop: async () => {
        events.push(["stop"]);
        recording.resolve({ seconds: 2, heard: true });
        return true;
      },
      level: async () => 0.5,
      cleanup: async () => {
        events.push(["cleanup"]);
      },
    },
    paste: {
      prepare: async (text) => events.push(["prepare", text]),
      commit: () => {
        events.push(["commit"]);
        return Promise.resolve();
      },
    },
    sleep: async (ms) => events.push(["sleep", ms]),
    closeOverlay: () => events.push(["closeOverlay"]),
    report: (message) => events.push(["report", message]),
    log: () => {},
    now: () => clock,
    ...overrides,
  };
  const notifications = [];
  const notify = () => notifications.push(dictation.state().phase);
  const dictation = createDictation(deps);
  return {
    dictation,
    events,
    notifications,
    notify,
    recording,
    deps,
    advance: (ms) => {
      clock += ms;
    },
    names: () => events.map((event) => event[0]),
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("should dictate end to end and paste only after the overlay closes", async () => {
  const h = harness();
  const running = h.dictation.run(h.notify);
  await tick();
  assert.equal(h.dictation.state().phase, PHASE.RECORDING);
  assert.equal(h.dictation.state().startedAt, 1000);
  h.recording.resolve({ seconds: 4, heard: true });
  await running;
  assert.deepEqual(h.notifications, [PHASE.RECORDING, PHASE.TRANSCRIBING, PHASE.DONE]);
  assert.deepEqual(h.events, [
    ["record"],
    ["transcribe", "/d/dictation.wav"],
    ["cleanup"],
    ["prepare", "Olá Claude"],
    ["closeOverlay"],
  ]);
  await h.dictation.close();
  assert.deepEqual(h.events.slice(5), [["sleep", 50], ["commit"]]);
});

test("should stop recording on press and move to transcribing", async () => {
  const h = harness();
  const running = h.dictation.run(h.notify);
  await tick();
  await h.dictation.press(h.notify);
  assert.equal(h.dictation.state().phase, PHASE.TRANSCRIBING);
  await running;
  assert.equal(h.dictation.state().phase, PHASE.DONE);
  assert.ok(h.names().includes("stop"));
  assert.ok(h.names().includes("prepare"));
});

test("should ignore presses while transcribing or done", async () => {
  const h = harness();
  const running = h.dictation.run(h.notify);
  await tick();
  await h.dictation.press(h.notify);
  await h.dictation.press(h.notify);
  await running;
  await h.dictation.press(h.notify);
  assert.equal(h.names().filter((name) => name === "stop").length, 1);
  assert.equal(h.names().filter((name) => name === "closeOverlay").length, 1);
});

test("should show the missing whisper notice without recording", async () => {
  const h = harness({ whisper: { status: async () => "whisper_missing" } });
  await h.dictation.run(h.notify);
  assert.equal(h.dictation.state().phase, PHASE.WHISPER_MISSING);
  assert.deepEqual(h.events, []);
  await h.dictation.press(h.notify);
  assert.deepEqual(h.events, [["closeOverlay"]]);
});

test("should show the missing model notice", async () => {
  const h = harness({ whisper: { status: async () => "model_missing" } });
  await h.dictation.run(h.notify);
  assert.equal(h.dictation.state().phase, PHASE.MODEL_MISSING);
});

async function failedSession(h, result) {
  const running = h.dictation.run(h.notify);
  await tick();
  if (result instanceof Error) h.recording.reject(result);
  else h.recording.resolve(result);
  await running;
}

test("should report no speech when nothing was heard and dismiss after three seconds", async () => {
  const h = harness();
  await failedSession(h, { seconds: 3, heard: false });
  assert.deepEqual(h.dictation.state(), { ...h.dictation.state(), phase: PHASE.ERROR, error: CODES.NO_SPEECH });
  assert.equal(h.names().includes("transcribe"), false);
  assert.deepEqual(h.events.slice(-3), [["cleanup"], ["sleep", 3000], ["closeOverlay"]]);
});

test("should report no speech for a recording shorter than 0.3 seconds", async () => {
  const h = harness();
  await failedSession(h, { seconds: 0.2, heard: true });
  assert.equal(h.dictation.state().error, CODES.NO_SPEECH);
});

test("should report no speech when the transcript is only noise", async () => {
  const h = harness({
    whisper: { status: async () => "ready", warmUp: async () => true, transcribe: async () => "[BLANK_AUDIO]" },
  });
  await failedSession(h, { seconds: 3, heard: true });
  assert.equal(h.dictation.state().error, CODES.NO_SPEECH);
  assert.equal(h.names().includes("prepare"), false);
});

test("should report a microphone failure", async () => {
  const h = harness();
  await failedSession(h, new Error("no_audio"));
  assert.equal(h.dictation.state().error, CODES.MICROPHONE);
});

test("should report a transcription failure", async () => {
  const h = harness({
    whisper: {
      status: async () => "ready",
      warmUp: async () => true,
      transcribe: async () => {
        throw new Error("cli failed");
      },
    },
  });
  await failedSession(h, { seconds: 3, heard: true });
  assert.equal(h.dictation.state().error, CODES.TRANSCRIPTION);
});

test("should report a paste failure before closing the overlay", async () => {
  const h = harness({
    paste: {
      prepare: async () => {
        throw new Error("wl-copy failed");
      },
      commit: () => Promise.resolve(),
    },
  });
  await failedSession(h, { seconds: 3, heard: true });
  assert.equal(h.dictation.state().error, CODES.PASTE);
  assert.equal(h.names().filter((name) => name === "closeOverlay").length, 1);
});

test("should wait for the warm up before transcribing", async () => {
  const warm = deferred();
  const h = harness({
    whisper: {
      status: async () => "ready",
      warmUp: () => warm.promise,
      transcribe: async () => {
        h.events.push(["transcribe"]);
        return "ok";
      },
    },
  });
  const running = h.dictation.run(h.notify);
  await tick();
  h.recording.resolve({ seconds: 3, heard: true });
  await tick();
  await tick();
  assert.equal(h.names().includes("transcribe"), false);
  warm.resolve(true);
  await running;
  assert.ok(h.names().includes("transcribe"));
});

test("should not dismiss the error when the view was closed meanwhile", async () => {
  const h = harness({
    sleep: async () => {
      await h.dictation.close();
    },
  });
  await failedSession(h, { seconds: 3, heard: false });
  assert.equal(h.names().filter((name) => name === "closeOverlay").length, 0);
});

test("should close an error on press", async () => {
  const h = harness({ sleep: () => new Promise(() => {}) });
  const running = h.dictation.run(h.notify);
  await tick();
  h.recording.resolve({ seconds: 3, heard: false });
  await tick();
  await tick();
  assert.equal(h.dictation.state().phase, PHASE.ERROR);
  await h.dictation.press(h.notify);
  assert.deepEqual(h.events.at(-1), ["closeOverlay"]);
  void running;
});

test("should cancel a recording on close without pasting", async () => {
  const h = harness();
  const running = h.dictation.run(h.notify);
  await tick();
  await h.dictation.close();
  await running;
  assert.deepEqual(h.names(), ["record", "stop", "cleanup", "cleanup"]);
  assert.equal(h.names().includes("prepare"), false);
  assert.equal(h.names().includes("commit"), false);
});

test("should drop the result when closed while transcribing", async () => {
  const transcript = deferred();
  const h = harness({
    whisper: { status: async () => "ready", warmUp: async () => true, transcribe: () => transcript.promise },
  });
  const running = h.dictation.run(h.notify);
  await tick();
  h.recording.resolve({ seconds: 3, heard: true });
  await tick();
  await tick();
  await h.dictation.close();
  transcript.resolve("texto");
  await running;
  assert.equal(h.names().includes("prepare"), false);
  assert.equal(h.names().includes("commit"), false);
});

test("should drop the session when closed right after recording ends", async () => {
  const h = harness();
  const running = h.dictation.run(h.notify);
  await tick();
  h.deps.recorder.record = () => Promise.resolve();
  h.recording.resolve({ seconds: 3, heard: true });
  await h.dictation.close();
  await running;
  assert.equal(h.names().includes("transcribe"), false);
});

test("should drop the session when closed during detection", async () => {
  const status = deferred();
  const h = harness({ whisper: { status: () => status.promise } });
  const running = h.dictation.run(h.notify);
  await h.dictation.close();
  status.resolve("ready");
  await running;
  assert.equal(h.names().includes("record"), false);
});

test("should treat a press during detection as a request to stop", async () => {
  const status = deferred();
  const h = harness({ whisper: { status: () => status.promise, warmUp: async () => true } });
  const running = h.dictation.run(h.notify);
  await h.dictation.press(h.notify);
  status.resolve("ready");
  await running;
  assert.equal(h.dictation.state().error, CODES.NO_SPEECH);
  assert.equal(h.names().includes("record"), false);
});

test("should tell the user when the paste command fails after closing", async () => {
  const h = harness({
    paste: {
      prepare: async () => {},
      commit: () => {
        throw new Error("run failed");
      },
    },
  });
  await failedSession(h, { seconds: 3, heard: true });
  await h.dictation.close();
  assert.deepEqual(h.events.at(-1), ["report", "Não consegui inserir o texto."]);
});

test("should sample the level and the clock only while recording", async () => {
  const h = harness();
  await h.dictation.sample(h.notify);
  assert.deepEqual(h.notifications, []);
  const running = h.dictation.run(h.notify);
  await tick();
  h.notifications.length = 0;
  h.advance(7400);
  await h.dictation.sample(h.notify);
  assert.equal(h.dictation.state().clock, "00:07");
  assert.deepEqual(h.dictation.state().levels, [0, 0, 0, 0, 0.5]);
  assert.equal(h.notifications.length, 1);
  await h.dictation.sample(h.notify);
  assert.equal(h.notifications.length, 2);
  h.deps.recorder.level = async () => 0.5;
  await h.dictation.sample(h.notify);
  await h.dictation.sample(h.notify);
  await h.dictation.sample(h.notify);
  await h.dictation.sample(h.notify);
  const settled = h.notifications.length;
  await h.dictation.sample(h.notify);
  assert.equal(h.notifications.length, settled);
  await h.dictation.press(h.notify);
  await running;
});

test("should ignore a sample that finishes after recording ended", async () => {
  const level = deferred();
  const h = harness();
  const running = h.dictation.run(h.notify);
  await tick();
  h.deps.recorder.level = () => level.promise;
  const sampling = h.dictation.sample(h.notify);
  await h.dictation.press(h.notify);
  level.resolve(1);
  await sampling;
  assert.deepEqual(h.dictation.state().levels, [0, 0, 0, 0, 0]);
  await running;
});

test("should expose the dictation error type", () => {
  assert.ok(new DictationError(CODES.NO_SPEECH) instanceof Error);
});

test("should turn an unexpected cleanup failure into a transcription error", async () => {
  const h = harness();
  h.deps.recorder.cleanup = async () => {
    throw new Error("rm failed");
  };
  await failedSession(h, { seconds: 3, heard: true });
  assert.equal(h.dictation.state().error, CODES.TRANSCRIPTION);
});

test("should log the cause of a failure", async () => {
  const logs = [];
  const h = harness({ log: (message) => logs.push(message) });
  await failedSession(h, new Error("pw-record missing"));
  assert.match(logs[0], /microphone_unavailable: pw-record missing/);
});

test("should log a failure that has no cause", async () => {
  const logs = [];
  const h = harness({ log: (message) => logs.push(message) });
  await failedSession(h, { seconds: 0, heard: false });
  assert.match(logs[0], /no_speech: $/);
});

test("should not paste when closed while the clipboard is being prepared", async () => {
  const preparing = deferred();
  const h = harness({ paste: { prepare: () => preparing.promise, commit: () => Promise.resolve() } });
  const running = h.dictation.run(h.notify);
  await tick();
  h.recording.resolve({ seconds: 3, heard: true });
  await tick();
  await tick();
  await tick();
  await h.dictation.close();
  preparing.resolve();
  await running;
  assert.equal(h.names().includes("closeOverlay"), false);
  assert.equal(h.dictation.state().phase, PHASE.TRANSCRIBING);
});

test("should stay silent when the recording fails after the view was closed", async () => {
  const h = harness();
  h.deps.recorder.stop = async () => true;
  const running = h.dictation.run(h.notify);
  await tick();
  await h.dictation.close();
  h.recording.reject(new Error("killed"));
  await running;
  assert.equal(h.dictation.state().phase, PHASE.RECORDING);
  assert.equal(h.names().includes("closeOverlay"), false);
});
