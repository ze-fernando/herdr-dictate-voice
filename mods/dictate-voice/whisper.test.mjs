import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWhisper, parseDetect } from "./whisper.js";
import { realExec, scriptedExec, isCommand, isShell, detectOutput } from "./testing.mjs";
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
  const { exec, calls } = scriptedExec([[isShell("whisper-server"), { stdout: detectOutput({ cli: "/c", model: "/m" }) }]]);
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

function serverRules(overrides = []) {
  return [
    ...overrides,
    [isShell("whisper-server"), { stdout: detectOutput({ server: "/bin/ws", cli: "/bin/wc", model: "/m/ggml-small.bin" }) }],
  ];
}

test("should do nothing on warm up without server binary or model", async () => {
  const { exec, calls } = scriptedExec([[isShell("whisper-server"), { stdout: detectOutput({ cli: "/c", model: "/m" }) }]]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.warmUp(), false);
  assert.equal(calls.length, 1);
});

test("should only touch the idle marker when the server is already up", async () => {
  const { exec, calls } = scriptedExec(serverRules([[isCommand("curl"), { stdout: "200" }], [isCommand("touch"), {}]]));
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.warmUp(), true);
  assert.deepEqual(calls.map((call) => call.command), ["/bin/sh", "curl", "touch"]);
  assert.deepEqual(calls[2].args, ["/d/server.last"]);
});

test("should start the server and wait until it answers", async () => {
  const { exec, calls } = scriptedExec(
    serverRules([
      [isCommand("curl"), { stdout: "000", code: 7 }],
      [isShell("nohup"), {}],
      [isShell("seq"), { code: 0 }],
    ]),
  );
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.warmUp(), true);
  const start = calls.find((call) => call.args.some((arg) => arg.includes("nohup")));
  assert.deepEqual(start.args.slice(2), ["sh", "/bin/ws", "/m/ggml-small.bin", "pt", "47493", "/d", "600", "30"]);
});

test("should report failure when the server never answers", async () => {
  const { exec } = scriptedExec(
    serverRules([
      [isCommand("curl"), { stdout: "", code: 7 }],
      [isShell("nohup"), {}],
      [isShell("seq"), { code: 1 }],
    ]),
  );
  const logs = [];
  const whisper = createWhisper({ exec, dataDir: "/d", log: (message) => logs.push(message) });
  assert.equal(await whisper.warmUp(), false);
  assert.equal(logs.length, 1);
});

test("should not reject on warm up when exec fails", async () => {
  const detect = [isShell("whisper-server"), { stdout: detectOutput({ server: "/s", model: "/m" }) }];
  const { exec } = scriptedExec([detect, [isCommand("curl"), new Error("spawn curl ENOENT")]]);
  const logs = [];
  const whisper = createWhisper({ exec, dataDir: "/d", log: (message) => logs.push(message) });
  assert.equal(await whisper.warmUp(), false);
  assert.match(logs[0], /warm up/);
});

const SERVER_ENV = { cli: "/bin/wc", server: "/bin/ws", model: "/m/ggml-small.bin" };

test("should transcribe through the server and send the prompt", async () => {
  const { exec, calls } = scriptedExec([
    [isShell("whisper-server"), { stdout: detectOutput(SERVER_ENV) }],
    [(command, args) => command === "curl" && args.includes("%{http_code}"), { stdout: "200" }],
    [isCommand("touch"), {}],
    [isCommand("curl"), { stdout: JSON.stringify({ text: " Oi, Claude. " }) }],
  ]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/d/dictation.wav"), " Oi, Claude. ");
  const inference = calls.find((call) => call.args.includes("--form-string"));
  assert.ok(inference.args.includes("file=@/d/dictation.wav"));
  assert.ok(inference.args.includes(`prompt=${PROMPT}`));
  assert.ok(inference.args.includes("language=pt"));
  assert.ok(inference.args.some((arg) => arg.endsWith("/inference")));
});

test("should fall back to the cli when the server answer is invalid", async () => {
  const { exec, calls } = scriptedExec([
    [isShell("whisper-server"), { stdout: detectOutput(SERVER_ENV) }],
    [(command, args) => command === "curl" && args.includes("%{http_code}"), { stdout: "200" }],
    [isCommand("touch"), {}],
    [isCommand("curl"), { stdout: "<html>" }],
    [isCommand("/bin/wc"), { stdout: "texto do cli\n" }],
  ]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/d/dictation.wav"), "texto do cli\n");
  const cli = calls.find((call) => call.command === "/bin/wc");
  assert.deepEqual(cli.args, ["-m", "/m/ggml-small.bin", "-l", "pt", "-nt", "-np", "--prompt", PROMPT, "-f", "/d/dictation.wav"]);
});

test("should fall back to the cli when the server request fails", async () => {
  const { exec } = scriptedExec([
    [isShell("whisper-server"), { stdout: detectOutput(SERVER_ENV) }],
    [(command, args) => command === "curl" && args.includes("%{http_code}"), { stdout: "200" }],
    [isCommand("touch"), {}],
    [isCommand("curl"), { code: 22 }],
    [isCommand("/bin/wc"), { stdout: "cli" }],
  ]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/w.wav"), "cli");
});

test("should fall back to the cli when the server json has no text", async () => {
  const { exec } = scriptedExec([
    [isShell("whisper-server"), { stdout: detectOutput(SERVER_ENV) }],
    [(command, args) => command === "curl" && args.includes("%{http_code}"), { stdout: "200" }],
    [isCommand("touch"), {}],
    [isCommand("curl"), { stdout: "{}" }],
    [isCommand("/bin/wc"), { stdout: "cli" }],
  ]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/w.wav"), "cli");
});

test("should use only the cli when the server is down", async () => {
  const { exec, calls } = scriptedExec([
    [isShell("whisper-server"), { stdout: detectOutput(SERVER_ENV) }],
    [isCommand("curl"), { code: 7 }],
    [isCommand("/bin/wc"), { stdout: "cli" }],
  ]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/w.wav"), "cli");
  assert.equal(calls.filter((call) => call.command === "curl").length, 1);
});

test("should use the cli when no server binary exists", async () => {
  const { exec, calls } = scriptedExec([
    [isShell("whisper-server"), { stdout: detectOutput({ cli: "/bin/wc", model: "/m" }) }],
    [isCommand("/bin/wc"), { stdout: "cli" }],
  ]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  assert.equal(await whisper.transcribe("/w.wav"), "cli");
  assert.equal(calls.some((call) => call.command === "curl"), false);
});

test("should fail with a transcription error when the cli exits non-zero", async () => {
  const { exec } = scriptedExec([
    [isShell("whisper-server"), { stdout: detectOutput({ cli: "/bin/wc", model: "/m" }) }],
    [isCommand("/bin/wc"), { code: 2, stderr: "bad model" }],
  ]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  await assert.rejects(whisper.transcribe("/w.wav"), (error) => error.code === CODES.TRANSCRIPTION);
});

test("should fail with a transcription error when nothing can transcribe", async () => {
  const { exec } = scriptedExec([[isShell("whisper-server"), { stdout: detectOutput({ model: "/m" }) }]]);
  const whisper = createWhisper({ exec, dataDir: "/d", log: silent });
  await assert.rejects(whisper.transcribe("/w.wav"), (error) => error.code === CODES.TRANSCRIPTION);
});

test("should launch a detached server that stops after being idle", async () => {
  const box = sandbox();
  try {
    const fake = join(box.root, "fake-server");
    executable(fake, `echo "$@" > "${box.root}/args"\nexec sleep 30`);
    writeFileSync(join(box.data, "models", "ggml-small.bin"), "x");
    mkdirSync(join(box.data, "bin"), { recursive: true });
    executable(join(box.data, "bin", "whisper-server"), `exec "${fake}" "$@"`);
    const whisper = createWhisper({
      exec: realExec({ PATH: "/usr/bin:/bin" }),
      dataDir: box.data,
      log: silent,
      idleSeconds: 2,
      pollSeconds: 0.3,
    });
    await whisper.launchServer(await whisper.detect());
    const pidFile = join(box.data, "server.pid");
    assert.ok(existsSync(pidFile));
    const pid = Number(await import("node:fs").then((fs) => fs.readFileSync(pidFile, "utf8")));
    assert.doesNotThrow(() => process.kill(pid, 0));
    await sleep(1200);
    assert.ok(existsSync(join(box.root, "args")));
    assert.doesNotThrow(() => process.kill(pid, 0));
    await sleep(3500);
    assert.throws(() => process.kill(pid, 0));
    assert.equal(existsSync(pidFile), false);
  } finally {
    box.cleanup();
  }
});
