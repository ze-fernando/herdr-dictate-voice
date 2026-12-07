import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGroq } from "./groq.js";
import { realExec, scriptedExec, isCommand, isScript } from "./testing.mjs";
import { GROQ_KEY_SCRIPT, GROQ_TRANSCRIBE_SCRIPT } from "./scripts.js";
import { transcriptionPattern } from "./whisper.js";
import { CODES } from "./errors.js";
import { PROMPT } from "./config.js";

const KEY = "gsk_TESTKEY_0123456789";
const silent = () => {};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "dv-groq-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const empty = join(root, "empty");
  mkdirSync(empty);
  return { root, bin, empty, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function executable(path, body) {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

function fakeSecretTool(box, body) {
  executable(join(box.bin, "secret-tool"), `printf '%s\\n' "$@" > "${box.root}/secret.args"\n${body}`);
}

function fakeCurl(box, { body = "", status = 200, exit = 0 } = {}) {
  executable(
    join(box.bin, "curl"),
    `cat > "${box.root}/curl.stdin"
printf '%s\\n' "$@" > "${box.root}/curl.args"
tr '\\0' ' ' < /proc/$$/cmdline > "${box.root}/curl.self"
tr '\\0' ' ' < /proc/$PPID/cmdline > "${box.root}/curl.parent"
printf '%s' '${body}'
printf '\\n${status}'
exit ${exit}`,
  );
}

const read = (box, name) => readFileSync(join(box.root, name), "utf8");
const groqFor = (box, log = silent) => createGroq({ exec: realExec({ PATH: `${box.bin}:/usr/bin:/bin` }), log });

test("should report the key as present when secret-tool prints it", async () => {
  const box = sandbox();
  try {
    fakeSecretTool(box, `printf %s "${KEY}"`);
    assert.equal(await groqFor(box).hasKey(), true);
    assert.deepEqual(read(box, "secret.args").trim().split("\n"), ["lookup", "service", "dictate-voice", "provider", "groq"]);
  } finally {
    box.cleanup();
  }
});

test("should report the key as absent when secret-tool finds nothing", async () => {
  const box = sandbox();
  try {
    fakeSecretTool(box, "exit 1");
    const logs = [];
    assert.equal(await groqFor(box, (message) => logs.push(message)).hasKey(), false);
    assert.deepEqual(logs, []);
  } finally {
    box.cleanup();
  }
});

test("should report the key as absent when secret-tool prints an empty value", async () => {
  const box = sandbox();
  try {
    fakeSecretTool(box, "exit 0");
    assert.equal(await groqFor(box).hasKey(), false);
  } finally {
    box.cleanup();
  }
});

test("should log and report no key when secret-tool is not installed", async () => {
  const box = sandbox();
  try {
    const logs = [];
    const groq = createGroq({ exec: realExec({ PATH: box.empty }), log: (message) => logs.push(message) });
    assert.equal(await groq.hasKey(), false);
    assert.equal(groq.secretToolMissing(), true);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /secret-tool/);
  } finally {
    box.cleanup();
  }
});

test("should log and report no key when the lookup cannot run", async () => {
  const logs = [];
  const { exec } = scriptedExec([[isScript(GROQ_KEY_SCRIPT), new Error("spawn failed")]]);
  const groq = createGroq({ exec, log: (message) => logs.push(message) });
  assert.equal(await groq.hasKey(), false);
  assert.equal(groq.secretToolMissing(), false);
  assert.match(logs[0], /spawn failed/);
});

test("should never print the key while checking for it", async () => {
  const box = sandbox();
  try {
    fakeSecretTool(box, `printf %s "${KEY}"`);
    const result = await realExec({ PATH: `${box.bin}:/usr/bin:/bin` })("/bin/sh", ["-c", GROQ_KEY_SCRIPT, "sh"]);
    assert.equal(result.code, 0);
    assert.equal(result.stdout + result.stderr, "");
  } finally {
    box.cleanup();
  }
});

test("should send the key only through stdin and keep it out of every command line", async () => {
  const box = sandbox();
  try {
    fakeSecretTool(box, `printf %s "${KEY}"`);
    fakeCurl(box, { body: '{"text":"olá mundo"}' });
    const calls = [];
    const base = realExec({ PATH: `${box.bin}:/usr/bin:/bin` });
    const groq = createGroq({
      exec: (command, args, options) => {
        calls.push({ command, args, options });
        return base(command, args, options);
      },
      log: silent,
    });
    const wav = "/d/dictation-s1.wav";
    assert.equal(await groq.transcribe(wav), "olá mundo");
    assert.equal(JSON.stringify(calls).includes(KEY), false);
    assert.equal(calls[0].options.timeout, 35000);
    assert.equal(read(box, "curl.stdin"), `header = "Authorization: Bearer ${KEY}"\n`);
    const args = read(box, "curl.args");
    for (const name of ["curl.args", "curl.self", "curl.parent"]) assert.equal(read(box, name).includes(KEY), false);
    assert.equal(args.includes("Authorization"), false);
    const list = args.trim().split("\n");
    assert.deepEqual(list.slice(0, 3), ["-q", "--config", "-"]);
    for (const expected of ["--proto", "=https", "--proto-redir", "--tlsv1.2", "--fail-with-body", "-m", "30"]) {
      assert.ok(list.includes(expected), expected);
    }
    assert.ok(list.includes("https://api.groq.com/openai/v1/audio/transcriptions"));
    assert.ok(list.includes(`file=@"${wav}"`));
    for (const field of ["model=whisper-large-v3-turbo", "language=pt", `prompt=${PROMPT}`, "response_format=json", "temperature=0"]) {
      assert.ok(list.includes(field), field);
    }
  } finally {
    box.cleanup();
  }
});

test("should escape quotes and backslashes and drop line breaks from the key in the header", async () => {
  const box = sandbox();
  try {
    fakeSecretTool(box, `printf '%s\\r\\n' 'a"b\\c'`);
    fakeCurl(box, { body: '{"text":"ok"}' });
    await groqFor(box).transcribe("/d/w.wav");
    assert.equal(read(box, "curl.stdin"), 'header = "Authorization: Bearer a\\"b\\\\c"\n');
  } finally {
    box.cleanup();
  }
});

test("should build the script with a verified https connection and no key", () => {
  for (const part of ["--proto =https", "--proto-redir =https", "--tlsv1.2", "--fail-with-body", "--config -", 'secret-tool lookup service dictate-voice provider groq']) {
    assert.ok(GROQ_TRANSCRIBE_SCRIPT.includes(part), part);
  }
  assert.equal(/gsk_/.test(GROQ_TRANSCRIBE_SCRIPT + GROQ_KEY_SCRIPT), false);
});

test("should quote the audio path so form separators stay literal", async () => {
  const { exec, calls } = scriptedExec([[isScript(GROQ_TRANSCRIBE_SCRIPT), { stdout: '{"text":"x"}\n200' }]]);
  await createGroq({ exec, log: silent }).transcribe('/d/we;ird"name.wav');
  assert.ok(calls[0].args.includes('file=@"/d/we;ird\\"name.wav"'));
});

const failures = [
  [401, 22, CODES.GROQ_KEY_INVALID],
  [403, 22, CODES.GROQ_KEY_INVALID],
  [429, 22, CODES.GROQ_RATE_LIMITED],
  [0, 6, CODES.GROQ_OFFLINE],
  [0, 28, CODES.GROQ_TIMEOUT],
  [500, 22, CODES.TRANSCRIPTION],
  [400, 22, CODES.TRANSCRIPTION],
];

for (const [status, exit, code] of failures) {
  test(`should fail with ${code} on http ${status} and curl exit ${exit} without leaking the key`, async () => {
    const box = sandbox();
    try {
      fakeSecretTool(box, `printf %s "${KEY}"`);
      fakeCurl(box, { body: `{"error":{"message":"Bearer ${KEY}"}}`, status: String(status).padStart(3, "0"), exit });
      const logs = [];
      await assert.rejects(groqFor(box, (message) => logs.push(message)).transcribe("/d/w.wav"), (error) => {
        assert.equal(error.code, code);
        assert.equal(`${error.message} ${error.cause?.message}`.includes(KEY), false);
        return true;
      });
      assert.equal(logs.join("").includes(KEY), false);
    } finally {
      box.cleanup();
    }
  });
}

test("should fail with a transcription error when the answer is not json", async () => {
  const { exec } = scriptedExec([[isScript(GROQ_TRANSCRIBE_SCRIPT), { stdout: "<html>\n200" }]]);
  await assert.rejects(createGroq({ exec, log: silent }).transcribe("/d/w.wav"), (error) => error.code === CODES.TRANSCRIPTION);
});

test("should fail with a transcription error when the json has no text", async () => {
  const { exec } = scriptedExec([[isScript(GROQ_TRANSCRIBE_SCRIPT), { stdout: '{"text":3}\n200' }]]);
  await assert.rejects(createGroq({ exec, log: silent }).transcribe("/d/w.wav"), (error) => error.code === CODES.TRANSCRIPTION);
});

test("should treat an answer without a status line as no connection", async () => {
  const { exec } = scriptedExec([[isScript(GROQ_TRANSCRIBE_SCRIPT), { stdout: "", code: 1 }]]);
  await assert.rejects(createGroq({ exec, log: silent }).transcribe("/d/w.wav"), (error) => error.code === CODES.GROQ_OFFLINE);
});

test("should not accept a 200 status when curl itself failed", async () => {
  const { exec } = scriptedExec([[isScript(GROQ_TRANSCRIBE_SCRIPT), { stdout: '{"text":"x"}\n200', code: 18 }]]);
  await assert.rejects(createGroq({ exec, log: silent }).transcribe("/d/w.wav"), (error) => error.code === CODES.TRANSCRIPTION);
});

test("should kill only the transcription of its wav on cancel", async () => {
  const { exec, calls } = scriptedExec([[isCommand("pkill"), { code: 0 }]]);
  await createGroq({ exec, log: silent }).cancel("/d/dictation-s1.wav");
  assert.deepEqual(calls[0].args, ["-TERM", "-f", transcriptionPattern("/d/dictation-s1.wav")]);
});

test("should refuse to transcribe once cancelled", async () => {
  const { exec, calls } = scriptedExec([[isCommand("pkill"), { code: 1 }]]);
  const groq = createGroq({ exec, log: silent });
  await groq.cancel("/d/w.wav");
  await assert.rejects(groq.transcribe("/d/w.wav"), (error) => error.code === CODES.TRANSCRIPTION);
  assert.equal(calls.length, 1);
});

test("should report a transcription error instead of an api error when cancelled mid-request", async () => {
  let groq;
  const { exec } = scriptedExec([
    [
      isScript(GROQ_TRANSCRIBE_SCRIPT),
      async () => {
        await groq.cancel("/d/w.wav");
        return { stdout: "", code: 143 };
      },
    ],
    [isCommand("pkill"), { code: 0 }],
  ]);
  groq = createGroq({ exec, log: silent });
  await assert.rejects(groq.transcribe("/d/w.wav"), (error) => error.code === CODES.TRANSCRIPTION);
});

test("should stop a real request of the cancelled wav and leave other sessions alone", async () => {
  const box = sandbox();
  try {
    fakeSecretTool(box, `printf %s "${KEY}"`);
    executable(join(box.bin, "curl"), `trap 'kill $!' TERM\nsleep 30 &\nwait`);
    const exec = realExec({ PATH: `${box.bin}:/usr/bin:/bin` });
    const mine = join(box.root, "dictation-mine.wav");
    const other = join(box.root, "dictation-other.wav");
    const groq = createGroq({ exec, log: silent });
    const sibling = createGroq({ exec, log: silent });
    const first = groq.transcribe(mine).catch((error) => error);
    const second = sibling.transcribe(other).catch((error) => error);
    await sleep(500);
    await groq.cancel(mine);
    assert.equal((await first).code, CODES.TRANSCRIPTION);
    const alive = await realExec()("pgrep", ["-f", transcriptionPattern(other)]);
    assert.equal(alive.code, 0);
    await sibling.cancel(other);
    assert.equal((await second).code, CODES.TRANSCRIPTION);
  } finally {
    box.cleanup();
  }
});
