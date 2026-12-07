import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRecorder, newSessionId, processPattern } from "./recorder.js";
import { ACQUIRE_SESSION_SCRIPT, CLEANUP_SCRIPT, PREPARE_DIR_SCRIPT, RELEASE_SESSION_SCRIPT } from "./scripts.js";
import { realExec, scriptedExec, isCommand, isScript } from "./testing.mjs";

const nap = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const WAIT_LIMIT_MS = 10000;
const WAIT_STEP_MS = 10;

async function waitFor(condition) {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "condition not met in time");
    await nap(WAIT_STEP_MS);
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const RESULT = '{"wav":"/d/dictation-s1.wav","seconds":3.2,"heard":true}\n';

function deferred() {
  let resolve;
  const promise = new Promise((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}

function recorderWith(rules, files = {}, overrides = {}) {
  const { exec, calls } = scriptedExec(rules);
  const recorder = createRecorder({
    exec,
    readTextFile: async (path) => (path in files ? files[path] : null),
    sleep: tick,
    dataDir: "/d",
    scriptPath: "/m/record.py",
    sessionId: "s1",
    ...overrides,
  });
  return { recorder, calls };
}

const pythonCalls = (calls) => calls.filter((call) => call.command === "python3");
const pkillCalls = (calls) => calls.filter((call) => call.command === "pkill");

test("should give every session its own wav next to a random suffix", () => {
  assert.equal(recorderWith([]).recorder.wav, "/d/dictation-s1.wav");
  const first = createRecorder({ exec: async () => ({}), dataDir: "/d", scriptPath: "/m/r.py" });
  const second = createRecorder({ exec: async () => ({}), dataDir: "/d", scriptPath: "/m/r.py" });
  assert.notEqual(first.wav, second.wav);
  assert.match(first.wav, /^\/d\/dictation-[a-z0-9]+\.wav$/);
  assert.match(newSessionId(), /^[a-z0-9]+$/);
});

test("should record for at most five minutes and parse the result", async () => {
  const { recorder, calls } = recorderWith([
    [isScript(PREPARE_DIR_SCRIPT), {}],
    [isCommand("python3"), { stdout: `noise\n${RESULT}` }],
  ]);
  assert.deepEqual(await recorder.record(), { seconds: 3.2, heard: true });
  assert.deepEqual(calls[0].args.slice(1), [PREPARE_DIR_SCRIPT, "sh", "/d"]);
  assert.deepEqual(calls[1].args, ["/m/record.py", "/d/dictation-s1.wav", "--max", "300"]);
  assert.equal(calls[1].options.timeout, 330000);
});

test("should fail when the recorder reports an error", async () => {
  const { recorder } = recorderWith([
    [isScript(PREPARE_DIR_SCRIPT), {}],
    [isCommand("python3"), { code: 1, stdout: '{"error":"no_audio"}\n' }],
  ]);
  await assert.rejects(recorder.record(), /no_audio/);
});

test("should fail when the recorder prints nothing useful", async () => {
  const { recorder } = recorderWith([
    [isScript(PREPARE_DIR_SCRIPT), {}],
    [isCommand("python3"), { code: 143, stdout: "", stderr: "Terminated" }],
  ]);
  await assert.rejects(recorder.record(), /recorder output/);
});

test("should propagate an exec failure while recording", async () => {
  const { recorder } = recorderWith([
    [isScript(PREPARE_DIR_SCRIPT), {}],
    [isCommand("python3"), new Error("spawn python3 ENOENT")],
  ]);
  await assert.rejects(recorder.record(), /ENOENT/);
});

test("should read the level as a clamped number from the session file", async () => {
  const path = "/d/dictation-s1.wav.level";
  assert.equal(await recorderWith([], { [path]: "0.420" }).recorder.level(), 0.42);
  assert.equal(await recorderWith([], { [path]: "7" }).recorder.level(), 1);
  assert.equal(await recorderWith([], { [path]: "-3" }).recorder.level(), 0);
  assert.equal(await recorderWith([], { [path]: "" }).recorder.level(), 0);
  assert.equal(await recorderWith([], { [path]: "abc" }).recorder.level(), 0);
  assert.equal(await recorderWith([], {}).recorder.level(), 0);
});

test("should build a pattern that does not match its own command line", () => {
  const pattern = processPattern("/m/record.py", "/d/dictation-s1.wav");
  assert.equal(pattern, "[/]m/record\\.py /d/dictation-s1\\.wav");
  const regex = new RegExp(pattern);
  assert.ok(regex.test("python3 /m/record.py /d/dictation-s1.wav --max 300"));
  assert.equal(regex.test("python3 /m/record.py /d/dictation-s2.wav --max 300"), false);
  assert.equal(regex.test(pattern), false);
});

test("should signal only the recorder of its own session", async () => {
  const { recorder, calls } = recorderWith([[isCommand("pkill"), { code: 0 }]]);
  assert.equal(await recorder.stop(), true);
  assert.deepEqual(calls[0].args, ["-TERM", "-f", "[/]m/record\\.py /d/dictation-s1\\.wav"]);
});

test("should report when there was nothing to signal", async () => {
  const { recorder } = recorderWith([[isCommand("pkill"), { code: 1 }]]);
  assert.equal(await recorder.stop(), false);
});

test("should not signal twice once the stop was delivered", async () => {
  const { recorder, calls } = recorderWith([[isCommand("pkill"), { code: 0 }]]);
  await recorder.stop();
  assert.equal(await recorder.stop(), true);
  assert.equal(pkillCalls(calls).length, 1);
});

test("should not even start the recorder when stop was requested before it", async () => {
  const { recorder, calls } = recorderWith([
    [isScript(PREPARE_DIR_SCRIPT), {}],
    [isCommand("pkill"), { code: 1 }],
    [isCommand("python3"), { stdout: RESULT }],
  ]);
  const recording = recorder.record();
  assert.equal(await recorder.stop(), false);
  assert.deepEqual(await recording, { seconds: 0, heard: false });
  assert.equal(pythonCalls(calls).length, 0);
});

test("should keep signalling until the recorder process shows up", async () => {
  const python = deferred();
  let attempts = 0;
  const { recorder, calls } = recorderWith([
    [isScript(PREPARE_DIR_SCRIPT), {}],
    [
      isCommand("pkill"),
      () => {
        attempts += 1;
        if (attempts === 4) python.resolve({ code: 0, stdout: RESULT, stderr: "" });
        return { code: attempts >= 4 ? 0 : 1 };
      },
    ],
    [isCommand("python3"), () => python.promise],
  ]);
  const recording = recorder.record();
  await tick();
  assert.equal(await recorder.stop(), false);
  assert.deepEqual(await recording, { seconds: 3.2, heard: true });
  assert.equal(attempts, 4);
  assert.equal(pkillCalls(calls).length, 4);
});

test("should report the stop as delivered when a concurrent signal found the process", async () => {
  const python = deferred();
  const gate = deferred();
  let attempts = 0;
  const { recorder } = recorderWith([
    [isScript(PREPARE_DIR_SCRIPT), {}],
    [
      isCommand("pkill"),
      async () => {
        attempts += 1;
        if (attempts === 1) {
          await gate.promise;
          return { code: 1 };
        }
        gate.resolve();
        python.resolve({ code: 0, stdout: RESULT, stderr: "" });
        return { code: 0 };
      },
    ],
    [isCommand("python3"), () => python.promise],
  ]);
  const recording = recorder.record();
  await tick();
  assert.equal(await recorder.stop(), true);
  assert.deepEqual(await recording, { seconds: 3.2, heard: true });
});

test("should stop resending once the recorder finished on its own", async () => {
  const python = deferred();
  const { recorder, calls } = recorderWith([
    [isScript(PREPARE_DIR_SCRIPT), {}],
    [
      isCommand("pkill"),
      () => {
        python.resolve({ code: 0, stdout: RESULT, stderr: "" });
        return { code: 1 };
      },
    ],
    [isCommand("python3"), () => python.promise],
  ]);
  const recording = recorder.record();
  await tick();
  await recorder.stop();
  assert.deepEqual(await recording, { seconds: 3.2, heard: true });
  const sent = pkillCalls(calls).length;
  await tick();
  await tick();
  assert.equal(pkillCalls(calls).length, sent);
  assert.ok(sent <= 2);
});

test("should treat a recorder killed before it could answer as an empty recording after a stop", async () => {
  const python = deferred();
  const { recorder } = recorderWith([
    [isScript(PREPARE_DIR_SCRIPT), {}],
    [isCommand("pkill"), () => ({ code: 0 })],
    [isCommand("python3"), () => python.promise],
  ]);
  const recording = recorder.record();
  await tick();
  await recorder.stop();
  python.resolve({ code: 143, stdout: "", stderr: "Terminated" });
  assert.deepEqual(await recording, { seconds: 0, heard: false });
});

test("should treat no audio after a stop as an empty recording", async () => {
  const python = deferred();
  const { recorder } = recorderWith([
    [isScript(PREPARE_DIR_SCRIPT), {}],
    [isCommand("pkill"), () => ({ code: 0 })],
    [isCommand("python3"), () => python.promise],
  ]);
  const recording = recorder.record();
  await tick();
  await recorder.stop();
  python.resolve({ code: 1, stdout: '{"error":"no_audio"}\n', stderr: "" });
  assert.deepEqual(await recording, { seconds: 0, heard: false });
});

test("should take the session lock only once and release it only when owned", async () => {
  const { recorder, calls } = recorderWith([
    [isScript(ACQUIRE_SESSION_SCRIPT), { code: 0 }],
    [isScript(RELEASE_SESSION_SCRIPT), {}],
  ]);
  await recorder.release();
  assert.equal(calls.length, 0);
  assert.equal(await recorder.acquire(), true);
  assert.deepEqual(calls[0].args.slice(1), [ACQUIRE_SESSION_SCRIPT, "sh", "/d", "s1", "600"]);
  await recorder.release();
  await recorder.release();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].args.slice(1), [RELEASE_SESSION_SCRIPT, "sh", "/d", "s1"]);
});

test("should refuse the session when another one holds the lock", async () => {
  const { recorder, calls } = recorderWith([[isScript(ACQUIRE_SESSION_SCRIPT), { code: 1 }]]);
  assert.equal(await recorder.acquire(), false);
  await recorder.release();
  assert.equal(calls.length, 1);
});

test("should wait for the recorder to leave and remove the audio files", async () => {
  const { recorder, calls } = recorderWith([[isScript(CLEANUP_SCRIPT), {}]]);
  await recorder.cleanup();
  assert.deepEqual(calls[0].args.slice(2), ["sh", "[/]m/record\\.py /d/dictation-s1\\.wav", "/d/dictation-s1.wav", "50"]);
});

test("should wait for a running recording before cleaning up, but not forever", async () => {
  const python = deferred();
  let release;
  const gate = new Promise((ok) => {
    release = ok;
  });
  const { recorder, calls } = recorderWith(
    [
      [isScript(PREPARE_DIR_SCRIPT), {}],
      [isScript(CLEANUP_SCRIPT), {}],
      [isCommand("python3"), () => python.promise],
    ],
    {},
    { sleep: (ms) => (ms === 5000 ? gate : tick()) },
  );
  const recording = recorder.record();
  await tick();
  let cleaned = false;
  const cleaning = recorder.cleanup().then(() => {
    cleaned = true;
  });
  await tick();
  await tick();
  assert.equal(cleaned, false);
  python.resolve({ code: 0, stdout: RESULT, stderr: "" });
  await recording;
  await cleaning;
  assert.ok(calls.some((call) => call.args[1] === CLEANUP_SCRIPT));

  const stuck = deferred();
  const second = recorderWith(
    [
      [isScript(PREPARE_DIR_SCRIPT), {}],
      [isScript(CLEANUP_SCRIPT), {}],
      [isCommand("python3"), () => stuck.promise],
    ],
    {},
    { sleep: (ms) => (ms === 5000 ? Promise.resolve() : new Promise(() => {})) },
  );
  void second.recorder.record();
  await tick();
  await second.recorder.cleanup();
  assert.ok(second.calls.some((call) => call.args[1] === CLEANUP_SCRIPT));
  release();
});

function fakePython(bin, body) {
  writeFileSync(join(bin, "python3"), `#!/bin/bash\n${body}\n`);
  chmodSync(join(bin, "python3"), 0o755);
}

function realRecorder(root, extra = {}) {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const exec = realExec({ PATH: `${bin}:/usr/bin:/bin` });
  return {
    bin,
    data: join(root, "data"),
    make: () =>
      createRecorder({
        exec,
        readTextFile: async () => null,
        sleep: nap,
        dataDir: join(root, "data"),
        scriptPath: join(root, "record.py"),
        sessionId: "real",
        ...extra,
      }),
  };
}

test("should stop a real recorder process and remove its files", async () => {
  const root = mkdtempSync(join(tmpdir(), "dv-recorder-"));
  try {
    const box = realRecorder(root);
    const ready = join(root, "ready");
    fakePython(
      box.bin,
      `trap 'kill \$!; echo "{\\"wav\\":\\"$2\\",\\"seconds\\":2,\\"heard\\":true}"; exit 0' TERM\nsleep 30 &\ntouch ${ready}\nwait`,
    );
    const recorder = box.make();
    assert.equal(await recorder.acquire(), true);
    const pending = recorder.record();
    await waitFor(() => existsSync(ready));
    assert.equal(statSync(box.data).mode & 0o077, 0);
    assert.equal(await recorder.stop(), true);
    assert.deepEqual(await pending, { seconds: 2, heard: true });
    writeFileSync(recorder.wav, "audio");
    writeFileSync(`${recorder.wav}.level`, "0.1");
    await recorder.cleanup();
    assert.equal(existsSync(recorder.wav), false);
    assert.equal(existsSync(`${recorder.wav}.level`), false);
    await recorder.release();
    assert.equal(existsSync(join(box.data, "session.lock")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("should abort with an empty recording when stopped before the recorder could install its handler", async () => {
  const root = mkdtempSync(join(tmpdir(), "dv-recorder-"));
  try {
    const box = realRecorder(root);
    const ready = join(root, "ready");
    fakePython(box.bin, `touch ${ready}\nsleep 30 >/dev/null 2>&1 &\nwait`);
    const recorder = box.make();
    const pending = recorder.record();
    await waitFor(() => existsSync(ready));
    assert.equal(await recorder.stop(), true);
    assert.deepEqual(await pending, { seconds: 0, heard: false });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("should stop a recording requested before the directory even existed", async () => {
  const root = mkdtempSync(join(tmpdir(), "dv-recorder-"));
  try {
    const box = realRecorder(root);
    fakePython(box.bin, "sleep 30");
    const recorder = box.make();
    const pending = recorder.record();
    await recorder.stop();
    assert.deepEqual(await pending, { seconds: 0, heard: false });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("should keep two sessions apart and let only one hold the lock", async () => {
  const root = mkdtempSync(join(tmpdir(), "dv-recorder-"));
  try {
    const box = realRecorder(root);
    const first = box.make();
    const second = realRecorder(root, { sessionId: "other" }).make();
    assert.notEqual(first.wav, second.wav);
    assert.equal(await first.acquire(), true);
    assert.equal(await second.acquire(), false);
    await second.release();
    assert.equal(existsSync(join(box.data, "session.lock")), true);
    writeFileSync(join(box.data, "dictation-old.wav"), "x");
    await first.release();
    assert.equal(await second.acquire(), true);
    assert.equal(existsSync(join(box.data, "dictation-old.wav")), false);
    await second.release();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("should reclaim a lock whose owner is gone or too old", async () => {
  const root = mkdtempSync(join(tmpdir(), "dv-recorder-"));
  try {
    const box = realRecorder(root);
    const lock = join(box.data, "session.lock");
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "owner"), "999999 ghost\n");
    const recorder = box.make();
    assert.equal(await recorder.acquire(), true);
    await recorder.release();

    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "owner"), `${process.pid} alive\n`);
    assert.equal(await box.make().acquire(), false);

    const old = new Date(Date.now() - 3600 * 1000);
    const { utimesSync } = await import("node:fs");
    utimesSync(lock, old, old);
    const reclaimed = box.make();
    assert.equal(await reclaimed.acquire(), true);
    await reclaimed.release();

    mkdirSync(lock, { recursive: true });
    assert.equal(await box.make().acquire(), false);
    utimesSync(lock, old, old);
    const afterHalfBuilt = box.make();
    assert.equal(await afterHalfBuilt.acquire(), true);
    await afterHalfBuilt.release();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("should not release a lock that belongs to another session", async () => {
  const root = mkdtempSync(join(tmpdir(), "dv-recorder-"));
  try {
    const box = realRecorder(root);
    const mine = box.make();
    assert.equal(await mine.acquire(), true);
    const lock = join(box.data, "session.lock");
    writeFileSync(join(lock, "owner"), `${process.pid} someone-else\n`);
    await mine.release();
    assert.equal(existsSync(lock), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("should kill a recorder that ignores the polite signal during cleanup", async () => {
  const root = mkdtempSync(join(tmpdir(), "dv-recorder-"));
  try {
    const box = realRecorder(root, { settleMs: 200, cleanupTries: 5 });
    const script = join(root, "record.py");
    const ready = join(root, "ready");
    fakePython(box.bin, `exec -a x /bin/bash -c 'trap "" TERM; touch ${ready}; while :; do sleep 0.2; done' ${script} ${join(box.data, "dictation-real.wav")}`);
    const recorder = box.make();
    const pending = recorder.record().catch(() => undefined);
    await waitFor(() => existsSync(ready));
    await recorder.cleanup();
    await pending;
    const probe = await realExec()("pgrep", ["-f", processPattern(script, recorder.wav)]);
    assert.equal(probe.code, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
