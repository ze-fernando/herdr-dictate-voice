import test from "node:test";
import assert from "node:assert/strict";
import { createDictation } from "./dictation.js";
import { INSTALL_SECRET_TOOL_COMMAND, STORE_KEY_COMMAND } from "./config.js";
import { PHASE } from "./view-model.js";
import { CODES, DictationError } from "./errors.js";
import { createRecorder } from "./recorder.js";
import { scriptedExec, isCommand, isScript } from "./testing.mjs";
import { ACQUIRE_SESSION_SCRIPT, CLEANUP_SCRIPT, PREPARE_DIR_SCRIPT, RELEASE_SESSION_SCRIPT } from "./scripts.js";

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
  const base = {
    transcriber: {
      status: async () => "ready",
      warmUp: async () => true,
      transcribe: async (wav) => {
        events.push(["transcribe", wav]);
        return " Olá Claude ";
      },
      cancel: async (wav) => {
        events.push(["cancel", wav]);
      },
    },
    recorder: {
      wav: "/d/dictation.wav",
      acquire: async () => {
        events.push(["acquire"]);
        return true;
      },
      release: async () => {
        events.push(["release"]);
      },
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
      copyText: async (text) => events.push(["copyText", text]),
      restore: async () => events.push(["restore"]),
      discardStale: async () => events.push(["discardStale"]),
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
  };
  const deps = {
    ...base,
    ...overrides,
    transcriber: { ...base.transcriber, ...overrides.transcriber },
    paste: { ...base.paste, ...overrides.paste },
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
    ["acquire"],
    ["discardStale"],
    ["record"],
    ["transcribe", "/d/dictation.wav"],
    ["cleanup"],
    ["prepare", "Olá Claude"],
    ["closeOverlay"],
  ]);
  await h.dictation.close();
  assert.deepEqual(h.events.slice(7), [["sleep", 50], ["commit"], ["release"]]);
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

test("should show the missing groq key notice without recording", async () => {
  const h = harness({ transcriber: { status: async () => "groq_key_missing" } });
  await h.dictation.run(h.notify);
  assert.equal(h.dictation.state().phase, PHASE.GROQ_KEY_MISSING);
  assert.deepEqual(h.events, []);
});

test("should copy the key command, confirm it for 1.5 seconds and then close", async () => {
  const h = harness({ transcriber: { status: async () => "groq_key_missing" } });
  await h.dictation.run(h.notify);
  await h.dictation.press(h.notify);
  assert.deepEqual(h.events, [["copyText", STORE_KEY_COMMAND], ["sleep", 1500], ["closeOverlay"]]);
  assert.equal(h.dictation.state().phase, PHASE.COMMAND_COPIED);
  assert.deepEqual(h.notifications, [PHASE.GROQ_KEY_MISSING, PHASE.COMMAND_COPIED]);
  await h.dictation.press(h.notify);
  assert.equal(h.names().filter((name) => name === "closeOverlay").length, 1);
});

test("should copy the install command when secret-tool is missing", async () => {
  const h = harness({ transcriber: { status: async () => "secret_tool_missing" } });
  await h.dictation.run(h.notify);
  assert.equal(h.dictation.state().phase, PHASE.SECRET_TOOL_MISSING);
  await h.dictation.press(h.notify);
  assert.deepEqual(h.events, [["copyText", INSTALL_SECRET_TOOL_COMMAND], ["sleep", 1500], ["closeOverlay"]]);
});

test("should not close the confirmation when the view was closed meanwhile", async () => {
  const h = harness({
    transcriber: { status: async () => "groq_key_missing" },
    sleep: async () => {
      await h.dictation.close();
    },
  });
  await h.dictation.run(h.notify);
  await h.dictation.press(h.notify);
  assert.equal(h.names().includes("closeOverlay"), false);
});

test("should just close when the key command could not be copied", async () => {
  const logs = [];
  const h = harness({
    transcriber: { status: async () => "groq_key_missing" },
    log: (message) => logs.push(message),
  });
  h.deps.paste.copyText = async () => {
    throw new Error("wl-copy failed");
  };
  await h.dictation.run(h.notify);
  await h.dictation.press(h.notify);
  assert.equal(h.dictation.state().phase, PHASE.GROQ_KEY_MISSING);
  assert.deepEqual(h.events, [["closeOverlay"]]);
  assert.match(logs[0], /paste_failed: wl-copy failed/);
});

test("should show the missing model notice", async () => {
  const h = harness({ transcriber: { status: async () => "model_missing" } });
  await h.dictation.run(h.notify);
  assert.equal(h.dictation.state().phase, PHASE.MODEL_MISSING);
  await h.dictation.press(h.notify);
  assert.deepEqual(h.events, [["closeOverlay"]]);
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
    transcriber: { status: async () => "ready", warmUp: async () => true, transcribe: async () => "[BLANK_AUDIO]" },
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
    transcriber: {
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
    transcriber: {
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
  assert.deepEqual(h.names(), ["acquire", "discardStale", "record", "stop", "cancel", "cleanup", "cleanup", "release"]);
  assert.equal(h.names().includes("prepare"), false);
  assert.equal(h.names().includes("commit"), false);
});

test("should drop the result when closed while transcribing", async () => {
  const transcript = deferred();
  const h = harness({
    transcriber: { status: async () => "ready", warmUp: async () => true, transcribe: () => transcript.promise },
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
  const h = harness({ transcriber: { status: () => status.promise } });
  const running = h.dictation.run(h.notify);
  await h.dictation.close();
  status.resolve("ready");
  await running;
  assert.equal(h.names().includes("record"), false);
});

test("should treat a press during detection as a request to stop", async () => {
  const status = deferred();
  const h = harness({ transcriber: { status: () => status.promise, warmUp: async () => true, cancel: async () => {} } });
  h.deps.recorder.stop = async () => {
    h.events.push(["stop"]);
    return false;
  };
  const running = h.dictation.run(h.notify);
  await h.dictation.press(h.notify);
  assert.equal(h.dictation.state().phase, PHASE.RECORDING);
  status.resolve("ready");
  await running;
  assert.equal(h.dictation.state().error, CODES.NO_SPEECH);
  assert.equal(h.names().includes("record"), false);
  assert.ok(h.names().includes("release") === false);
});

test("should stay on recording after a press until the recorder process really exists", async () => {
  const h = harness();
  const stops = [];
  h.deps.recorder.stop = async () => {
    stops.push(1);
    return false;
  };
  const running = h.dictation.run(h.notify);
  await tick();
  await h.dictation.press(h.notify);
  assert.equal(h.dictation.state().phase, PHASE.RECORDING);
  await h.dictation.press(h.notify);
  assert.equal(stops.length, 2);
  h.recording.resolve({ seconds: 0, heard: false });
  await running;
  assert.equal(h.dictation.state().error, CODES.NO_SPEECH);
  assert.equal(h.names().includes("transcribe"), false);
});

test("should refuse a second simultaneous session", async () => {
  const h = harness();
  h.deps.recorder.acquire = async () => {
    h.events.push(["acquire"]);
    return false;
  };
  await h.dictation.run(h.notify);
  assert.equal(h.dictation.state().phase, PHASE.ERROR);
  assert.equal(h.dictation.state().error, CODES.SESSION_BUSY);
  assert.equal(h.names().includes("record"), false);
  assert.equal(h.names().includes("discardStale"), false);
  assert.deepEqual(h.events.slice(-2), [["sleep", 3000], ["closeOverlay"]]);
});

test("should give the lock back when closed while acquiring it", async () => {
  const lock = deferred();
  const h = harness();
  h.deps.recorder.acquire = () => lock.promise;
  const running = h.dictation.run(h.notify);
  await tick();
  await h.dictation.close();
  lock.resolve(true);
  await running;
  assert.equal(h.names().filter((name) => name === "release").length, 2);
  assert.equal(h.names().includes("record"), false);
  assert.equal(h.names().includes("discardStale"), false);
});

test("should discard the stale clipboard stash before recording", async () => {
  const h = harness();
  const running = h.dictation.run(h.notify);
  await tick();
  assert.deepEqual(h.names().slice(0, 3), ["acquire", "discardStale", "record"]);
  h.recording.resolve({ seconds: 3, heard: true });
  await running;
});

test("should cancel the transcription of its own wav when closed while transcribing", async () => {
  const transcript = deferred();
  const h = harness({
    transcriber: {
      status: async () => "ready",
      warmUp: async () => true,
      transcribe: () => transcript.promise,
      cancel: async (wav) => {
        h.events.push(["cancel", wav]);
        transcript.reject(new Error("killed"));
      },
    },
  });
  const running = h.dictation.run(h.notify);
  await tick();
  h.recording.resolve({ seconds: 3, heard: true });
  await tick();
  await tick();
  await h.dictation.close();
  await running;
  assert.deepEqual(h.events.find((event) => event[0] === "cancel"), ["cancel", "/d/dictation.wav"]);
  assert.equal(h.dictation.state().phase, PHASE.TRANSCRIBING);
  assert.equal(h.names().includes("closeOverlay"), false);
});

test("should still clean up and release the lock when stopping fails on close", async () => {
  const h = harness();
  h.deps.recorder.stop = async () => {
    throw new Error("pkill missing");
  };
  const running = h.dictation.run(h.notify);
  await tick();
  await assert.rejects(h.dictation.close(), /pkill missing/);
  assert.deepEqual(h.names().slice(-2), ["cleanup", "release"]);
  h.recording.resolve({ seconds: 0, heard: false });
  await running;
});

test("should release the lock even when cleaning up fails on close", async () => {
  const h = harness();
  h.deps.recorder.cleanup = async () => {
    throw new Error("rm failed");
  };
  const running = h.dictation.run(h.notify);
  await tick();
  await assert.rejects(h.dictation.close(), /rm failed/);
  assert.equal(h.names().at(-1), "release");
  await running;
});

test("should release the lock on close after a successful paste even if the paste command throws", async () => {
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
  assert.equal(h.names().at(-1), "release");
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
  assert.deepEqual(h.events.at(-2), ["report", "Não consegui inserir o texto."]);
  assert.deepEqual(h.events.at(-1), ["release"]);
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

test("should restore the clipboard right away when closed while it is being prepared", async () => {
  const preparing = deferred();
  const h = harness();
  h.deps.paste.prepare = async () => {
    h.events.push(["prepare"]);
    await preparing.promise;
  };
  const running = h.dictation.run(h.notify);
  await tick();
  h.recording.resolve({ seconds: 3, heard: true });
  await tick();
  await tick();
  await tick();
  const closing = h.dictation.close();
  await tick();
  assert.equal(h.names().includes("restore"), false);
  preparing.resolve();
  await closing;
  await running;
  assert.equal(h.names().includes("closeOverlay"), false);
  assert.equal(h.names().includes("commit"), false);
  assert.equal(h.dictation.state().phase, PHASE.TRANSCRIBING);
  assert.ok(h.names().indexOf("restore") > h.names().indexOf("prepare"));
  assert.ok(h.names().indexOf("restore") < h.names().lastIndexOf("cleanup"));
});

test("should also restore the clipboard when the preparation failed before the close", async () => {
  const preparing = deferred();
  const h = harness();
  h.deps.paste.prepare = () => preparing.promise;
  const running = h.dictation.run(h.notify);
  await tick();
  h.recording.resolve({ seconds: 3, heard: true });
  await tick();
  await tick();
  await tick();
  const closing = h.dictation.close();
  preparing.reject(new Error("wl-copy failed"));
  await closing;
  await running;
  assert.ok(h.names().includes("restore"));
});

test("should not touch the clipboard when closed before anything was prepared", async () => {
  const h = harness();
  const running = h.dictation.run(h.notify);
  await tick();
  await h.dictation.close();
  await running;
  assert.equal(h.names().includes("restore"), false);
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


function integration({ pkillCodes = [0], pythonResult } = {}) {
  const events = [];
  const python = deferred();
  let kills = 0;
  const { exec, calls } = scriptedExec([
    [isScript(ACQUIRE_SESSION_SCRIPT), () => ({ code: 0 })],
    [isScript(PREPARE_DIR_SCRIPT), () => ({})],
    [isScript(RELEASE_SESSION_SCRIPT), () => ({})],
    [
      isScript(CLEANUP_SCRIPT),
      () => {
        events.push("cleanup-script");
        return {};
      },
    ],
    [
      isCommand("pkill"),
      () => {
        const code = pkillCodes[Math.min(kills, pkillCodes.length - 1)];
        kills += 1;
        events.push(`pkill:${code}`);
        if (code === 0 && pythonResult) setImmediate(() => python.resolve(pythonResult));
        return { code };
      },
    ],
    [
      isCommand("python3"),
      () => {
        events.push("python-spawned");
        return python.promise;
      },
    ],
  ]);
  const recorder = createRecorder({
    exec,
    readTextFile: async () => "0",
    sleep: tick,
    dataDir: "/d",
    scriptPath: "/m/record.py",
    sessionId: "s1",
  });
  const transcriberEvents = [];
  const dictation = createDictation({
    transcriber: {
      status: async () => "ready",
      warmUp: async () => true,
      transcribe: async () => {
        transcriberEvents.push("transcribe");
        return "texto ditado";
      },
      cancel: async () => {
        transcriberEvents.push("cancel");
      },
    },
    recorder,
    paste: {
      prepare: async () => {
        transcriberEvents.push("prepare");
      },
      restore: async () => {},
      discardStale: async () => {},
      commit: () => Promise.resolve(),
    },
    sleep: async () => {},
    closeOverlay: () => {
      transcriberEvents.push("closeOverlay");
    },
    report: () => {},
    log: () => {},
    now: () => 1000,
  });
  return { dictation, recorder, python, events, calls, transcriberEvents, notify: () => {} };
}

const SPOKEN = { code: 0, stdout: '{"wav":"/d/dictation-s1.wav","seconds":2,"heard":true}\n', stderr: "" };

test("should finish the dictation when stop arrives before record.py exists and the signal is resent", async () => {
  const h = integration({ pkillCodes: [1, 1, 1, 0], pythonResult: SPOKEN });
  const running = h.dictation.run(h.notify);
  await tick();
  await h.dictation.press(h.notify);
  assert.equal(h.dictation.state().phase, PHASE.RECORDING);
  await running;
  assert.equal(h.dictation.state().phase, PHASE.DONE);
  assert.deepEqual(h.transcriberEvents, ["transcribe", "prepare", "closeOverlay"]);
  assert.deepEqual(h.events.filter((event) => event.startsWith("pkill")), ["pkill:1", "pkill:1", "pkill:1", "pkill:0"]);
});

test("should end with no speech when the stop killed record.py before it could answer", async () => {
  const h = integration({ pkillCodes: [1, 0], pythonResult: { code: 143, stdout: "", stderr: "Terminated" } });
  const running = h.dictation.run(h.notify);
  await tick();
  await h.dictation.press(h.notify);
  await running;
  assert.equal(h.dictation.state().error, CODES.NO_SPEECH);
  assert.equal(h.transcriberEvents.includes("transcribe"), false);
});

test("should go straight to transcribing when the stop reaches a running record.py", async () => {
  const h = integration({ pkillCodes: [0], pythonResult: SPOKEN });
  const running = h.dictation.run(h.notify);
  await tick();
  await h.dictation.press(h.notify);
  assert.equal(h.dictation.state().phase, PHASE.TRANSCRIBING);
  await running;
  assert.equal(h.dictation.state().phase, PHASE.DONE);
});

test("should not leave a recorder behind when closed before record.py exists", async () => {
  const h = integration({ pkillCodes: [1, 1, 0], pythonResult: SPOKEN });
  const running = h.dictation.run(h.notify);
  await tick();
  await h.dictation.close();
  await running;
  const order = h.events;
  assert.ok(order.indexOf("pkill:0") === -1 || order.indexOf("pkill:0") < order.lastIndexOf("cleanup-script"));
  assert.ok(order.includes("cleanup-script"));
  assert.equal(h.transcriberEvents.includes("transcribe"), false);
  assert.equal(h.transcriberEvents.includes("closeOverlay"), false);
});

test("should wait for the signalled recorder to finish before cleaning up on close", async () => {
  const h = integration({ pkillCodes: [0], pythonResult: SPOKEN });
  const running = h.dictation.run(h.notify);
  await tick();
  await tick();
  assert.ok(h.events.includes("python-spawned"));
  await h.dictation.close();
  await running;
  assert.ok(h.events.indexOf("pkill:0") < h.events.indexOf("cleanup-script"));
});
