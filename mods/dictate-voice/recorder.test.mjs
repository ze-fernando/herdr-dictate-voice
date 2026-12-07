import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRecorder, processPattern } from "./recorder.js";
import { realExec, scriptedExec, isCommand } from "./testing.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function recorderWith(rules, files = {}) {
  const { exec, calls } = scriptedExec(rules);
  const recorder = createRecorder({
    exec,
    readTextFile: async (path) => (path in files ? files[path] : null),
    dataDir: "/d",
    scriptPath: "/m/record.py",
  });
  return { recorder, calls };
}

test("should expose the wav path", () => {
  assert.equal(recorderWith([]).recorder.wav, "/d/dictation.wav");
});

test("should record for at most five minutes and parse the result", async () => {
  const { recorder, calls } = recorderWith([
    [isCommand("mkdir"), {}],
    [isCommand("python3"), { stdout: 'noise\n{"wav":"/d/dictation.wav","seconds":3.2,"heard":true}\n' }],
  ]);
  assert.deepEqual(await recorder.record(), { seconds: 3.2, heard: true });
  assert.deepEqual(calls[0].args, ["-p", "/d"]);
  assert.deepEqual(calls[1].args, ["/m/record.py", "/d/dictation.wav", "--max", "300"]);
  assert.equal(calls[1].options.timeout, 330000);
});

test("should fail when the recorder reports an error", async () => {
  const { recorder } = recorderWith([
    [isCommand("mkdir"), {}],
    [isCommand("python3"), { code: 1, stdout: '{"error":"no_audio"}\n' }],
  ]);
  await assert.rejects(recorder.record(), /no_audio/);
});

test("should fail when the recorder prints nothing useful", async () => {
  const { recorder } = recorderWith([
    [isCommand("mkdir"), {}],
    [isCommand("python3"), { code: 143, stdout: "", stderr: "Terminated" }],
  ]);
  await assert.rejects(recorder.record(), /recorder output/);
});

test("should read the level as a clamped number", async () => {
  const path = "/d/dictation.wav.level";
  assert.equal(await recorderWith([], { [path]: "0.420" }).recorder.level(), 0.42);
  assert.equal(await recorderWith([], { [path]: "7" }).recorder.level(), 1);
  assert.equal(await recorderWith([], { [path]: "-3" }).recorder.level(), 0);
  assert.equal(await recorderWith([], { [path]: "" }).recorder.level(), 0);
  assert.equal(await recorderWith([], { [path]: "abc" }).recorder.level(), 0);
  assert.equal(await recorderWith([], {}).recorder.level(), 0);
});

test("should build a pattern that does not match its own command line", () => {
  const pattern = processPattern("/m/record.py", "/d/dictation.wav");
  assert.equal(pattern, "[/]m/record\\.py /d/dictation\\.wav");
  const regex = new RegExp(pattern);
  assert.ok(regex.test("python3 /m/record.py /d/dictation.wav --max 300"));
  assert.equal(regex.test(pattern), false);
});

test("should signal the recorder with SIGTERM", async () => {
  const { recorder, calls } = recorderWith([[isCommand("pkill"), { code: 0 }]]);
  assert.equal(await recorder.stop(), true);
  assert.deepEqual(calls[0].args, ["-TERM", "-f", "[/]m/record\\.py /d/dictation\\.wav"]);
});

test("should report when there was nothing to signal", async () => {
  const { recorder } = recorderWith([[isCommand("pkill"), { code: 1 }]]);
  assert.equal(await recorder.stop(), false);
});

test("should wait for the recorder to leave and remove the audio files", async () => {
  const { recorder, calls } = recorderWith([[isCommand("/bin/sh"), {}]]);
  await recorder.cleanup();
  assert.deepEqual(calls[0].args.slice(2), ["sh", "[/]m/record\\.py /d/dictation\\.wav", "/d/dictation.wav"]);
});

test("should stop a real recorder process and remove its files", async () => {
  const root = mkdtempSync(join(tmpdir(), "dv-recorder-"));
  try {
    const data = join(root, "data");
    const bin = join(root, "bin");
    mkdirSync(bin);
    const script = join(root, "record.py");
    writeFileSync(
      join(bin, "python3"),
      `#!/bin/bash\ntrap 'kill \$!; echo "{\\"wav\\":\\"$2\\",\\"seconds\\":2,\\"heard\\":true}"; exit 0' TERM\nsleep 30 &\nwait\n`,
    );
    chmodSync(join(bin, "python3"), 0o755);
    const exec = realExec({ PATH: `${bin}:/usr/bin:/bin` });
    const recorder = createRecorder({ exec, readTextFile: async () => null, dataDir: data, scriptPath: script });
    const pending = recorder.record();
    await sleep(500);
    assert.equal(await recorder.stop(), true);
    assert.deepEqual(await pending, { seconds: 2, heard: true });
    writeFileSync(`${recorder.wav}`, "audio");
    writeFileSync(`${recorder.wav}.level`, "0.1");
    await recorder.cleanup();
    assert.equal(existsSync(recorder.wav), false);
    assert.equal(existsSync(`${recorder.wav}.level`), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
