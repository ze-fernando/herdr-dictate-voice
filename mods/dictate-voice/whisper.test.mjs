import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWhisper, parseDetect, transcriptionPattern } from "./whisper.js";
import { realExec, scriptedExec, isCommand, isScript, detectOutput } from "./testing.mjs";
import { DETECT_SCRIPT, OWN_SERVER_SCRIPT, START_SERVER_SCRIPT, WAIT_SERVER_SCRIPT } from "./scripts.js";
import { CODES } from "./errors.js";
import { PROMPT } from "./config.js";

const silent = () => {};

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "dv-whisper-"));
  const data = join(root, "data");
  mkdirSync(join(data, "bin"), { recursive: true });
  mkdirSync(join(data, "models"), { recursive: true });
  return { root, data, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function executable(path, body) {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("should parse the detection output", () => {
  assert.deepEqual(parseDetect(detectOutput({ server: "/a/s", cli: "/a/c", model: "/m/ggml-small.bin" })), {
    server: "/a/s",
    cli: "/a/c",
    model: "/m/ggml-small.bin",
  });
  assert.deepEqual(parseDetect("junk\nwhisper-cli=\n=x\n"), { server: null, cli: null, model: null });
});

test("should detect binaries in the data folder and the small model", async () => {
  const box = sandbox();
  try {
    executable(join(box.data, "bin", "whisper-cli"), "exit 0");
    writeFileSync(join(box.data, "models", "ggml-small.bin"), "x");
    writeFileSync(join(box.data, "models", "ggml-base.bin"), "x");
    const whisper = createWhisper({ exec: realExec({ PATH: "/usr/bin:/bin" }), dataDir: box.data, log: silent });
    assert.deepEqual(await whisper.detect(), {
      server: null,
      cli: join(box.data, "bin", "whisper-cli"),
      model: join(box.data, "models", "ggml-small.bin"),
    });
    assert.equal(await whisper.status(), "ready");
  } finally {
    box.cleanup();
  }
});

test("should detect binaries on the PATH and fall back to another model", async () => {
  const box = sandbox();
  try {
    const pathDir = join(box.root, "path");
    mkdirSync(pathDir);
    executable(join(pathDir, "whisper-server"), "exit 0");
    writeFileSync(join(box.data, "models", "ggml-base.bin"), "x");
    const whisper = createWhisper({ exec: realExec({ PATH: `${pathDir}:/usr/bin:/bin` }), dataDir: box.data, log: silent });
    const found = await whisper.detect();
    assert.equal(found.server, join(pathDir, "whisper-server"));
    assert.equal(found.cli, null);
    assert.equal(found.model, join(box.data, "models", "ggml-base.bin"));
  } finally {
    box.cleanup();
  }
});

test("should never pick an english-only or tiny model as a fallback", async () => {
  const box = sandbox();
  try {
    executable(join(box.data, "bin", "whisper-cli"), "exit 0");
    for (const name of ["ggml-tiny.bin", "ggml-tiny.en.bin", "ggml-base.en.bin", "ggml-tiny-q5_1.bin"]) {
      writeFileSync(join(box.data, "models", name), "x");
    }
    const whisper = createWhisper({ exec: realExec({ PATH: "/usr/bin:/bin" }), dataDir: box.data, log: silent });
    assert.equal((await whisper.detect()).model, null);
    assert.equal(await whisper.status(), "model_missing");
    writeFileSync(join(box.data, "models", "ggml-medium.bin"), "x");
    assert.equal((await whisper.detect(true)).model, join(box.data, "models", "ggml-medium.bin"));
  } finally {
    box.cleanup();
  }
});

test("should not be fooled by tiny or .en in the folder name", async () => {
  const box = sandbox();
  try {
    const odd = join(box.root, "tiny.en", "data");
    mkdirSync(join(odd, "models"), { recursive: true });
    writeFileSync(join(odd, "models", "ggml-base.bin"), "x");
    executable(join(box.root, "whisper-cli"), "exit 0");
    const whisper = createWhisper({ exec: realExec({ PATH: `${box.root}:/usr/bin:/bin` }), dataDir: odd, log: silent });
    assert.equal((await whisper.detect()).model, join(odd, "models", "ggml-base.bin"));
  } finally {
    box.cleanup();
  }
});

test("should prefer the small model over any other", async () => {
  const box = sandbox();
  try {
    executable(join(box.data, "bin", "whisper-cli"), "exit 0");
    writeFileSync(join(box.data, "models", "ggml-base.bin"), "x");
    writeFileSync(join(box.data, "models", "ggml-small.bin"), "x");
    const whisper = createWhisper({ exec: realExec({ PATH: "/usr/bin:/bin" }), dataDir: box.data, log: silent });
    assert.equal((await whisper.detect()).model, join(box.data, "models", "ggml-small.bin"));
  } finally {
    box.cleanup();
  }
});

test("should report whisper as missing before the model", async () => {
  const box = sandbox();
  try {
    const whisper = createWhisper({ exec: realExec({ PATH: "/usr/bin:/bin" }), dataDir: box.data, log: silent });
    assert.equal(await whisper.status(), "whisper_missing");
  } finally {
    box.cleanup();
  }
});

test("should report a missing model when whisper exists", async () => {
  const box = sandbox();
  try {
    executable(join(box.data, "bin", "whisper-cli"), "exit 0");
    const whisper = createWhisper({ exec: realExec({ PATH: "/usr/bin:/bin" }), dataDir: box.data, log: silent });
    assert.equal(await whisper.status(), "model_missing");
  } finally {
    box.cleanup();
  }
});

test("should cache the detection for a minute and refresh afterwards", async () => {
  let clock = 1000;
  const { exec, calls } = scriptedExec([[isScript(DETECT_SCRIPT), { stdout: detectOutput({ cli: "/c", model: "/m" }) }]]);
  const whisper = createWhisper({ exec, dataDir: "/d", now: () => clock, log: silent });
  await whisper.detect();
  await whisper.detect();
  assert.equal(calls.length, 1);
  clock += 60000;
  await whisper.detect();
  assert.equal(calls.length, 2);
});

test("should treat a failing detection as missing whisper", async () => {
  const whisper = createWhisper({
    exec: async () => {
      throw new Error("no shell");
    },
    dataDir: "/d",
    log: silent,
  });
  assert.equal(await whisper.status(), "whisper_missing");
});

const SERVER_ENV = { cli: "/bin/wc", server: "/bin/ws", model: "/m/ggml-small.bin" };
const detectRule = (env = SERVER_ENV) => [isScript(DETECT_SCRIPT), { stdout: detectOutput(env) }];
const ownRule = (own) => [isScript(OWN_SERVER_SCRIPT), { code: own ? 0 : 1 }];
const upRule = (up) => [
  (command, args) => command === "curl" && args.includes("%{http_code}"),
  up ? { stdout: "200" } : { stdout: "000", code: 7 },
];

test("should do nothing on warm up without server binary or model", async () => {
  const { exec, calls } = scriptedExec([detectRule({ cli: "/c", model: "/m" })]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.warmUp(), false);
  assert.equal(calls.length, 1);
});

test("should only touch the idle marker when our own server is already up", async () => {
  const { exec, calls } = scriptedExec([detectRule(), ownRule(true), upRule(true), [isCommand("touch"), {}]]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.warmUp(), true);
  assert.deepEqual(calls.map((call) => call.command), ["/bin/sh", "/bin/sh", "curl", "touch"]);
  assert.deepEqual(calls[3].args, ["/d/server.last"]);
  assert.deepEqual(calls[1].args.slice(1), [OWN_SERVER_SCRIPT, "sh", "/d", "47493"]);
});

test("should not start a server nor use it when another process owns the port", async () => {
  const logs = [];
  const { exec, calls } = scriptedExec([detectRule(), ownRule(false), upRule(true)]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: (message) => logs.push(message) });
  assert.equal(await whisper.warmUp(), false);
  assert.equal(calls.some((call) => call.args.includes(START_SERVER_SCRIPT)), false);
  assert.match(logs[0], /47493 is used by another process/);
});

test("should start the server and wait until it answers", async () => {
  const { exec, calls } = scriptedExec([
    detectRule(),
    ownRule(false),
    upRule(false),
    [isScript(START_SERVER_SCRIPT), {}],
    [isScript(WAIT_SERVER_SCRIPT), { code: 0 }],
  ]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.warmUp(), true);
  const start = calls.find((call) => call.args[1] === START_SERVER_SCRIPT);
  assert.deepEqual(start.args.slice(2), ["sh", "/bin/ws", "/m/ggml-small.bin", "pt", "47493", "/d", "600", "30"]);
  const wait = calls.find((call) => call.args[1] === WAIT_SERVER_SCRIPT);
  assert.deepEqual(wait.args.slice(2), ["sh", "http://127.0.0.1:47493/", "60", "/d"]);
});

test("should wait for our own server that is still loading instead of starting another", async () => {
  const { exec, calls } = scriptedExec([detectRule(), ownRule(true), upRule(false), [isScript(WAIT_SERVER_SCRIPT), { code: 0 }]]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.warmUp(), true);
  assert.equal(calls.some((call) => call.args[1] === START_SERVER_SCRIPT), false);
});

test("should report failure when the server never answers", async () => {
  const { exec } = scriptedExec([
    detectRule(),
    ownRule(false),
    upRule(false),
    [isScript(START_SERVER_SCRIPT), {}],
    [isScript(WAIT_SERVER_SCRIPT), { code: 1 }],
  ]);
  const logs = [];
  const whisper = createWhisper({ exec, dataDir: "/d", log: (message) => logs.push(message) });
  assert.equal(await whisper.warmUp(), false);
  assert.match(logs[0], /did not answer in time/);
});

test("should report a server that died while starting, such as a failed bind", async () => {
  const { exec } = scriptedExec([
    detectRule(),
    ownRule(false),
    upRule(false),
    [isScript(START_SERVER_SCRIPT), {}],
    [isScript(WAIT_SERVER_SCRIPT), { code: 2 }],
  ]);
  const logs = [];
  const whisper = createWhisper({ exec, dataDir: "/d", log: (message) => logs.push(message) });
  assert.equal(await whisper.warmUp(), false);
  assert.match(logs[0], /exited before answering/);
});

test("should not reject on warm up when exec fails", async () => {
  const { exec } = scriptedExec([
    detectRule({ server: "/s", model: "/m" }),
    ownRule(false),
    [isCommand("curl"), new Error("spawn curl ENOENT")],
  ]);
  const logs = [];
  const whisper = createWhisper({ exec, dataDir: "/d", log: (message) => logs.push(message) });
  assert.equal(await whisper.warmUp(), false);
  assert.match(logs[0], /warm up/);
});

const inferenceRule = (outcome) => [(command, args) => command === "curl" && args.includes("--form-string"), outcome];
const serverFlow = (...rest) => [detectRule(), ownRule(true), upRule(true), [isCommand("touch"), {}], ...rest];

test("should transcribe through our own server and send the prompt", async () => {
  const { exec, calls } = scriptedExec(serverFlow(inferenceRule({ stdout: JSON.stringify({ text: " Oi, Claude. " }) })));
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/d/dictation-s1.wav"), " Oi, Claude. ");
  const inference = calls.find((call) => call.args.includes("--form-string"));
  assert.ok(inference.args.includes('file=@"/d/dictation-s1.wav"'));
  assert.ok(inference.args.includes(`prompt=${PROMPT}`));
  assert.ok(inference.args.includes("language=pt"));
  assert.ok(inference.args.some((arg) => arg.endsWith("/inference")));
});

test("should quote the audio path so form separators and quotes stay literal", async () => {
  const { exec, calls } = scriptedExec(serverFlow(inferenceRule({ stdout: JSON.stringify({ text: "ok" }) })));
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  await whisper.transcribe('/d/a;type=audio/x,"b\\c".wav');
  const inference = calls.find((call) => call.args.includes("--form-string"));
  assert.ok(inference.args.includes('file=@"/d/a;type=audio/x,\\"b\\\\c\\".wav"'));
});

test("should never send audio to a server that is not ours", async () => {
  const { exec, calls } = scriptedExec([
    detectRule(),
    ownRule(false),
    [isCommand("/bin/wc"), { stdout: "cli" }],
  ]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/w.wav"), "cli");
  assert.equal(calls.some((call) => call.command === "curl"), false);
});

test("should fall back to the cli when the server answer is invalid", async () => {
  const { exec, calls } = scriptedExec(serverFlow(inferenceRule({ stdout: "<html>" }), [isCommand("/bin/wc"), { stdout: "texto do cli\n" }]));
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/d/dictation.wav"), "texto do cli\n");
  const cli = calls.find((call) => call.command === "/bin/wc");
  assert.deepEqual(cli.args, ["-m", "/m/ggml-small.bin", "-l", "pt", "-nt", "-np", "--prompt", PROMPT, "-f", "/d/dictation.wav"]);
});

test("should fall back to the cli when the server request fails", async () => {
  const { exec } = scriptedExec(serverFlow(inferenceRule({ code: 22 }), [isCommand("/bin/wc"), { stdout: "cli" }]));
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/w.wav"), "cli");
});

test("should fall back to the cli when the server json has no text", async () => {
  const { exec } = scriptedExec(serverFlow(inferenceRule({ stdout: "{}" }), [isCommand("/bin/wc"), { stdout: "cli" }]));
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/w.wav"), "cli");
});

test("should use only the cli when our server is down", async () => {
  const { exec, calls } = scriptedExec([detectRule(), ownRule(true), upRule(false), [isCommand("/bin/wc"), { stdout: "cli" }]]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/w.wav"), "cli");
  assert.equal(calls.filter((call) => call.command === "curl").length, 1);
});

test("should use the cli when no server binary exists", async () => {
  const { exec, calls } = scriptedExec([detectRule({ cli: "/bin/wc", model: "/m" }), [isCommand("/bin/wc"), { stdout: "cli" }]]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/w.wav"), "cli");
  assert.equal(calls.some((call) => call.command === "curl"), false);
});

test("should fail with a transcription error when the cli exits non-zero", async () => {
  const { exec } = scriptedExec([detectRule({ cli: "/bin/wc", model: "/m" }), [isCommand("/bin/wc"), { code: 2, stderr: "bad model" }]]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  await assert.rejects(whisper.transcribe("/w.wav"), (error) => error.code === CODES.TRANSCRIPTION);
});

test("should fail with a transcription error when nothing can transcribe", async () => {
  const { exec } = scriptedExec([detectRule({ model: "/m" })]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  await assert.rejects(whisper.transcribe("/w.wav"), (error) => error.code === CODES.TRANSCRIPTION);
});

test("should build a pattern for the transcription of one wav only", () => {
  const regex = new RegExp(transcriptionPattern("/d/dictation-s1.wav"));
  assert.ok(regex.test('curl -s -m 60 --fail http://127.0.0.1:47493/inference -F file=@"/d/dictation-s1.wav" -F x=y'));
  assert.ok(regex.test("whisper-cli -m m -l pt -nt -np --prompt p -f /d/dictation-s1.wav"));
  assert.equal(regex.test("whisper-cli -f /d/dictation-s2.wav"), false);
  assert.equal(regex.test("sh -c script sh /d/dictation-s1.wav"), false);
  assert.equal(regex.test(transcriptionPattern("/d/dictation-s1.wav")), false);
});

test("should kill only the transcription of its wav on cancel", async () => {
  const { exec, calls } = scriptedExec([[isCommand("pkill"), { code: 0 }]]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  await whisper.cancel("/d/dictation-s1.wav");
  assert.deepEqual(calls[0].args, ["-TERM", "-f", transcriptionPattern("/d/dictation-s1.wav")]);
});

test("should log instead of throwing when the cancel command cannot run", async () => {
  const logs = [];
  const { exec } = scriptedExec([[isCommand("pkill"), new Error("spawn pkill ENOENT")]]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: (message) => logs.push(message) });
  await whisper.cancel("/d/w.wav");
  assert.match(logs[0], /cancelling transcription failed/);
});

test("should refuse to transcribe once cancelled", async () => {
  const { exec, calls } = scriptedExec([[isCommand("pkill"), { code: 1 }]]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  await whisper.cancel("/d/w.wav");
  await assert.rejects(whisper.transcribe("/d/w.wav"), (error) => error.code === CODES.TRANSCRIPTION);
  assert.equal(calls.length, 1);
});

test("should not fall back to the cli when cancelled while the server was working", async () => {
  let whisper;
  const { exec, calls } = scriptedExec(
    serverFlow(
      [
        (command, args) => command === "curl" && args.includes("--form-string"),
        async () => {
          await whisper.cancel("/d/w.wav");
          return { code: 143 };
        },
      ],
      [isCommand("pkill"), { code: 0 }],
    ),
  );
  whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  await assert.rejects(whisper.transcribe("/d/w.wav"), (error) => error.code === CODES.TRANSCRIPTION);
  assert.equal(calls.some((call) => call.command === "/bin/wc"), false);
});

test("should stop a real transcription of the cancelled wav and leave other sessions alone", async () => {
  const box = sandbox();
  try {
    const bin = join(box.root, "bin");
    mkdirSync(bin);
    executable(join(bin, "whisper-cli"), `trap 'kill $!' TERM\nsleep 30 &\nwait`);
    writeFileSync(join(box.data, "models", "ggml-small.bin"), "x");
    const exec = realExec({ PATH: `${bin}:/usr/bin:/bin` });
    const mine = join(box.data, "dictation-mine.wav");
    const other = join(box.data, "dictation-other.wav");
    const whisper = createWhisper({ exec, dataDir: box.data, log: silent });
    const sibling = createWhisper({ exec, dataDir: box.data, log: silent });
    const first = whisper.transcribe(mine).catch((error) => error);
    const second = sibling.transcribe(other).catch((error) => error);
    await sleep(500);
    await whisper.cancel(mine);
    const outcome = await first;
    assert.equal(outcome.code, CODES.TRANSCRIPTION);
    const alive = await realExec()("pgrep", ["-f", transcriptionPattern(other)]);
    assert.equal(alive.code, 0);
    await sibling.cancel(other);
    assert.equal((await second).code, CODES.TRANSCRIPTION);
  } finally {
    box.cleanup();
  }
});

async function launch(box, body, { idleSeconds = 2, pollSeconds = 0.3 } = {}) {
  writeFileSync(join(box.data, "models", "ggml-small.bin"), "x");
  executable(join(box.data, "bin", "whisper-server"), body);
  const whisper = createWhisper({
    exec: realExec({ PATH: "/usr/bin:/bin" }),
    dataDir: box.data,
    log: silent,
    idleSeconds,
    pollSeconds,
  });
  await whisper.launchServer(await whisper.detect());
  return whisper;
}

const readPid = (box) => Number(readFileSync(join(box.data, "server.pid"), "utf8"));

test("should launch a detached server that stops after being idle and keeps no log", async () => {
  const box = sandbox();
  try {
    await launch(box, `echo "$@" > "${box.root}/args"\necho noisy-output\nexec sleep 30`);
    const pid = readPid(box);
    assert.doesNotThrow(() => process.kill(pid, 0));
    await sleep(1200);
    assert.ok(existsSync(join(box.root, "args")));
    assert.doesNotThrow(() => process.kill(pid, 0));
    assert.equal(existsSync(join(box.data, "server.log")), false);
    assert.equal(statSync(box.data).mode & 0o077, 0);
    await sleep(3500);
    assert.throws(() => process.kill(pid, 0));
    assert.equal(existsSync(join(box.data, "server.pid")), false);
  } finally {
    box.cleanup();
  }
});

test("should recognise only a whisper-server on our port as our own", async () => {
  const box = sandbox();
  const own = (port) => realExec({ PATH: "/usr/bin:/bin" })("/bin/sh", ["-c", OWN_SERVER_SCRIPT, "sh", box.data, String(port)]);
  try {
    assert.equal((await own(47493)).code, 1);
    await launch(box, `sleep 30 &\ntrap 'kill $!' TERM\nwait`, { idleSeconds: 60, pollSeconds: 30 });
    assert.equal((await own(47493)).code, 0);
    assert.equal((await own(47494)).code, 1);
    writeFileSync(join(box.data, "server.pid"), "not-a-pid");
    assert.equal((await own(47493)).code, 1);
    writeFileSync(join(box.data, "server.pid"), "1");
    assert.equal((await own(47493)).code, 1);
    writeFileSync(join(box.data, "server.pid"), String(process.pid));
    assert.equal((await own(47493)).code, 1);
  } finally {
    await realExec()("pkill", ["-f", join(box.data, "bin", "whisper-server")]);
    box.cleanup();
  }
});

test("should leave the wait early when the server dies, as after a failed bind", async () => {
  const box = sandbox();
  try {
    await launch(box, "exit 1", { idleSeconds: 60, pollSeconds: 30 });
    const started = Date.now();
    const result = await realExec({ PATH: "/usr/bin:/bin" })("/bin/sh", [
      "-c",
      WAIT_SERVER_SCRIPT,
      "sh",
      "http://127.0.0.1:9/",
      "60",
      box.data,
    ]);
    assert.equal(result.code, 2);
    assert.ok(Date.now() - started < 5000);
    rmSync(join(box.data, "server.pid"), { force: true });
    const gone = await realExec({ PATH: "/usr/bin:/bin" })("/bin/sh", ["-c", WAIT_SERVER_SCRIPT, "sh", "http://127.0.0.1:9/", "60", box.data]);
    assert.equal(gone.code, 2);
  } finally {
    box.cleanup();
  }
});

test("should succeed in the wait once a live server answers and time out otherwise", async () => {
  const box = sandbox();
  const http = await import("node:http");
  const listener = http.createServer((_request, response) => response.end("ok"));
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  try {
    const port = listener.address().port;
    await launch(box, `sleep 30 &\ntrap 'kill $!' TERM\nwait`, { idleSeconds: 60, pollSeconds: 30 });
    const run = (url, tries) => realExec({ PATH: "/usr/bin:/bin" })("/bin/sh", ["-c", WAIT_SERVER_SCRIPT, "sh", url, String(tries), box.data]);
    assert.equal((await run(`http://127.0.0.1:${port}/`, 3)).code, 0);
    assert.equal((await run("http://127.0.0.1:9/", 2)).code, 1);
  } finally {
    listener.close();
    await realExec()("pkill", ["-f", join(box.data, "bin", "whisper-server")]);
    box.cleanup();
  }
});
