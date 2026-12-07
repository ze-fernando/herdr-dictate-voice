import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, openSync, closeSync, readFileSync, chmodSync, existsSync, rmSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPaste } from "./clipboard.js";
import { realExec, scriptedExec } from "./testing.mjs";

const FAKE_WL_COPY = `#!/bin/sh
store="$FAKE_CLIP"
type="text/plain"
while [ $# -gt 0 ]; do
  case "$1" in
    --clear) rm -f "$store"/data* "$store/type" "$store/types"; exit 0 ;;
    --type) type="$2"; shift ;;
  esac
  shift
done
mkdir -p "$store"
rm -f "$store"/data_* "$store/types"
cat > "$store/data"
printf %s "$type" > "$store/type"
`;

const FAKE_WL_PASTE = `#!/bin/sh
store="$FAKE_CLIP"
case "$FAKE_PASTE_MODE" in
  fail) echo "Failed to connect to a Wayland server" >&2; exit 2 ;;
  hang) exec sleep 10 ;;
esac
if [ ! -f "$store/type" ] && [ ! -f "$store/types" ]; then
  echo "Nothing is copied" >&2
  exit 1
fi
case "$1" in
  --list-types)
    if [ -f "$store/types" ]; then cat "$store/types"; else cat "$store/type"; echo; fi ;;
  *)
    want=""
    while [ $# -gt 0 ]; do
      [ "$1" = "--type" ] && want="$2"
      shift
    done
    name=$(printf %s "$want" | tr '/;=' '___')
    if [ -f "$store/data_$name" ]; then cat "$store/data_$name"; else cat "$store/data"; fi ;;
esac
`;

const createOnly = async (path, text, expected) => {
  assert.equal(expected, null);
  const fd = openSync(path, "wx", 0o644);
  closeSync(fd);
  writeFileSync(path, text);
  return null;
};

function sandbox({ failingCopy = false, mode = "ok", runtime = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "dv-clip-"));
  const bin = join(root, "bin");
  const store = join(root, "store");
  mkdirSync(bin);
  mkdirSync(store);
  writeFileSync(join(bin, "wl-copy"), failingCopy ? "#!/bin/sh\nexit 1\n" : FAKE_WL_COPY);
  writeFileSync(join(bin, "wl-paste"), FAKE_WL_PASTE);
  chmodSync(join(bin, "wl-copy"), 0o755);
  chmodSync(join(bin, "wl-paste"), 0o755);
  const runtimeDir = join(root, "run");
  mkdirSync(runtimeDir);
  const real = realExec({ PATH: `${bin}:/usr/bin:/bin`, FAKE_CLIP: store, FAKE_PASTE_MODE: mode, XDG_RUNTIME_DIR: runtime ? runtimeDir : "" });
  const execLog = [];
  const exec = (command, args, options) => {
    execLog.push([command, args]);
    return real(command, args, options);
  };
  const calls = [];
  const logs = [];
  const paste = createPaste({
    exec,
    run: (name, args) => calls.push([name, args]),
    writeFile: createOnly,
    dataDir: join(root, "data"),
    log: (message) => logs.push(message),
    restoreSeconds: 0,
  });
  const clip = (name) => (existsSync(join(store, name)) ? readFileSync(join(store, name), "utf8") : null);
  const seed = (entries) => {
    const [[firstType, firstData]] = entries;
    writeFileSync(join(store, "data"), firstData);
    writeFileSync(join(store, "type"), firstType);
    writeFileSync(join(store, "types"), entries.map(([type]) => type).join("\n") + "\n");
    for (const [type, data] of entries) writeFileSync(join(store, `data_${type.replace(/[/;=]/g, "_")}`), data);
  };
  return {
    root,
    store,
    paste,
    calls,
    logs,
    clip,
    seed,
    execLog,
    runtimeDir,
    stash: runtime ? join(runtimeDir, "dictate-voice") : join(root, "data", "clipboard"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("should replace the clipboard with the text and restore the previous text", async () => {
  const box = sandbox();
  try {
    writeFileSync(join(box.store, "data"), "original");
    writeFileSync(join(box.store, "type"), "text/plain;charset=utf-8");
    await box.paste.prepare("texto ditado");
    assert.equal(box.clip("data"), "texto ditado");
    assert.equal(box.clip("type"), "text/plain");
    await box.paste.commit();
    assert.deepEqual(box.calls, [["terminal.paste", {}]]);
    assert.equal(box.clip("data"), "original");
    assert.equal(box.clip("type"), "text/plain;charset=utf-8");
    assert.equal(existsSync(join(box.stash, "clip")), false);
  } finally {
    box.cleanup();
  }
});

test("should clear the clipboard afterwards when it was really empty", async () => {
  const box = sandbox();
  try {
    await box.paste.prepare("ditado");
    assert.equal(box.clip("data"), "ditado");
    await box.paste.commit();
    assert.equal(box.clip("data"), null);
  } finally {
    box.cleanup();
  }
});

test("should not clear the clipboard when reading it failed", async () => {
  const box = sandbox({ mode: "fail" });
  try {
    writeFileSync(join(box.store, "data"), "original");
    writeFileSync(join(box.store, "type"), "text/plain");
    await box.paste.prepare("ditado");
    assert.equal(existsSync(join(box.stash, "clip")), false);
    assert.equal(existsSync(join(box.stash, "clip.empty")), false);
    await box.paste.commit();
    assert.equal(box.clip("data"), "ditado");
  } finally {
    box.cleanup();
  }
});

test("should give up on a hanging wl-paste after two seconds without clearing anything", async () => {
  const box = sandbox({ mode: "hang" });
  try {
    const started = Date.now();
    await box.paste.prepare("ditado");
    assert.ok(Date.now() - started < 4500);
    await box.paste.commit();
    assert.equal(box.clip("data"), "ditado");
  } finally {
    box.cleanup();
  }
});

test("should drop a stale stash instead of restoring it when the new read fails", async () => {
  const box = sandbox({ mode: "fail" });
  try {
    mkdirSync(box.stash, { recursive: true });
    writeFileSync(join(box.stash, "clip"), "velho");
    writeFileSync(join(box.stash, "clip.type"), "text/plain");
    await box.paste.prepare("ditado");
    await box.paste.commit();
    assert.equal(box.clip("data"), "ditado");
  } finally {
    box.cleanup();
  }
});

test("should keep special characters and accents intact", async () => {
  const box = sandbox();
  try {
    const text = `ação "aspas" 'simples' $(touch hacked) \`x\` ; & | \\ não`;
    await box.paste.prepare(text);
    assert.equal(box.clip("data"), text);
    assert.equal(existsSync(join(box.root, "hacked")), false);
    await box.paste.commit();
  } finally {
    box.cleanup();
  }
});

test("should restore a non-text clipboard with its type", async () => {
  const box = sandbox();
  try {
    writeFileSync(join(box.store, "data"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]));
    writeFileSync(join(box.store, "type"), "image/png");
    await box.paste.prepare("ditado");
    await box.paste.commit();
    assert.deepEqual([...readFileSync(join(box.store, "data"))], [0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    assert.equal(box.clip("type"), "image/png");
  } finally {
    box.cleanup();
  }
});

const PREFERENCES = [
  [[["text/html", "<b>x</b>"], ["text/plain;charset=utf-8", "x"], ["text/plain", "x"]], "text/plain;charset=utf-8", "x"],
  [[["text/html", "<b>x</b>"], ["text/plain", "y"]], "text/plain", "y"],
  [[["text/html", "<b>x</b>"], ["UTF8_STRING", "z"]], "UTF8_STRING", "z"],
  [[["text/html", "<b>x</b>"], ["image/png", "PNGDATA"]], "image/png", "PNGDATA"],
  [[["text/html", "<b>x</b>"], ["image/jpeg", "JPG"]], "image/jpeg", "JPG"],
  [[["application/x-odd", "odd"], ["text/html", "<b>x</b>"]], "application/x-odd", "odd"],
];

for (const [entries, type, data] of PREFERENCES) {
  test(`should keep ${type} when the clipboard offers ${entries.map(([name]) => name).join(", ")}`, async () => {
    const box = sandbox();
    try {
      box.seed(entries);
      await box.paste.prepare("ditado");
      await box.paste.commit();
      assert.equal(box.clip("type"), type);
      assert.equal(box.clip("data"), data);
    } finally {
      box.cleanup();
    }
  });
}

test("should drop the saved copy when the preferred type cannot be read", async () => {
  const box = sandbox();
  try {
    box.seed([["text/plain", "x"]]);
    rmSync(join(box.store, "data"));
    rmSync(join(box.store, "data_text_plain"));
    await box.paste.prepare("ditado");
    assert.equal(existsSync(join(box.stash, "clip")), false);
    assert.equal(existsSync(join(box.stash, "clip.tmp")), false);
  } finally {
    box.cleanup();
  }
});

test("should keep the saved clipboard private", async () => {
  const box = sandbox();
  try {
    writeFileSync(join(box.store, "data"), "segredo");
    writeFileSync(join(box.store, "type"), "text/plain");
    await box.paste.prepare("ditado");
    assert.equal(statSync(join(box.stash, "clip")).mode & 0o077, 0);
    assert.equal(statSync(box.stash).mode & 0o077, 0);
    await box.paste.commit();
  } finally {
    box.cleanup();
  }
});

test("should restore at once and only once on restore", async () => {
  const box = sandbox();
  try {
    writeFileSync(join(box.store, "data"), "original");
    writeFileSync(join(box.store, "type"), "text/plain");
    await box.paste.prepare("ditado");
    await box.paste.restore();
    assert.equal(box.clip("data"), "original");
    await box.paste.prepare("outra");
    rmSync(join(box.stash, "clip"), { force: true });
    rmSync(join(box.stash, "clip.type"), { force: true });
    rmSync(join(box.stash, "clip.empty"), { force: true });
    await box.paste.restore();
    assert.equal(box.clip("data"), "outra");
  } finally {
    box.cleanup();
  }
});

test("should do nothing on restore when no clipboard was saved", async () => {
  const box = sandbox();
  try {
    writeFileSync(join(box.store, "data"), "intocado");
    writeFileSync(join(box.store, "type"), "text/plain");
    await box.paste.restore();
    assert.equal(box.clip("data"), "intocado");
  } finally {
    box.cleanup();
  }
});

test("should discard what an earlier session left in the stash", async () => {
  const box = sandbox();
  try {
    mkdirSync(box.stash, { recursive: true });
    for (const name of ["clip", "clip.type", "clip.empty", "clip.tmp", "clip.err"]) writeFileSync(join(box.stash, name), "x");
    writeFileSync(join(box.store, "data"), "atual");
    writeFileSync(join(box.store, "type"), "text/plain");
    await box.paste.discardStale();
    assert.deepEqual(readdirSync(box.stash), []);
    await box.paste.restore();
    assert.equal(box.clip("data"), "atual");
  } finally {
    box.cleanup();
  }
});

test("should copy a plain text without touching the stash", async () => {
  const box = sandbox();
  try {
    await box.paste.copyText("sudo pacman -S whisper-cpp");
    assert.equal(box.clip("data"), "sudo pacman -S whisper-cpp");
    assert.equal(box.clip("type"), "text/plain");
    assert.equal(existsSync(box.stash), false);
  } finally {
    box.cleanup();
  }
});

test("should fail to copy when wl-copy fails", async () => {
  const box = sandbox({ failingCopy: true });
  try {
    await assert.rejects(box.paste.copyText("x"), /wl-copy/);
  } finally {
    box.cleanup();
  }
});

test("should fail to prepare when wl-copy fails", async () => {
  const box = sandbox({ failingCopy: true });
  try {
    await assert.rejects(box.paste.prepare("x"), /wl-copy/);
  } finally {
    box.cleanup();
  }
});

test("should log a failed restore without throwing", async () => {
  const logs = [];
  const paste = createPaste({
    exec: async () => {
      throw new Error("sh missing");
    },
    run: () => {},
    writeFile: async () => null,
    dataDir: "/d",
    log: (message) => logs.push(message),
  });
  await paste.commit();
  assert.match(logs[0], /restore/);
});

test("should bound every clipboard command with a timeout and wait 0.8 seconds before restoring", async () => {
  const { exec, calls } = scriptedExec([[() => true, { stdout: "/run/dv" }]]);
  const paste = createPaste({ exec, run: () => {}, writeFile: async () => null, dataDir: "/d" });
  await paste.prepare("t");
  await paste.copyText("t");
  await paste.restore();
  await paste.discardStale();
  await paste.commit();
  assert.deepEqual(calls.map((call) => call.options.timeout), [5000, 5000, 5000, 5000, 5000, 5000, 5000]);
  assert.equal(calls[6].args[3], "0.8");
  assert.equal(calls[4].args[3], "0");
  assert.equal(calls.filter((call) => call.args.includes("/d/clipboard")).length, 1);
});

test("should keep the stash in the runtime directory when it exists", async () => {
  const box = sandbox({ runtime: true });
  try {
    await box.paste.prepare("ditado");
    assert.equal(statSync(box.stash).mode & 0o777, 0o700);
    assert.equal(existsSync(join(box.root, "data", "clipboard")), false);
    await box.paste.commit();
  } finally {
    box.cleanup();
  }
});

test("should fall back to the data directory without a runtime directory", async () => {
  const box = sandbox();
  try {
    await box.paste.prepare("ditado");
    assert.equal(statSync(box.stash).mode & 0o777, 0o700);
    await box.paste.commit();
  } finally {
    box.cleanup();
  }
});

test("should never put the dictated text in a command line and remove its file afterwards", async () => {
  const box = sandbox({ runtime: true });
  try {
    const secret = "texto-secreto-ditado";
    await box.paste.prepare(secret);
    assert.equal(JSON.stringify(box.execLog).includes(secret), false);
    assert.equal(existsSync(join(box.stash, "text")), false);
    assert.equal(box.clip("data"), secret);
    await box.paste.commit();
  } finally {
    box.cleanup();
  }
});

test("should replace a stale text file left by a crashed session", async () => {
  const box = sandbox({ runtime: true });
  try {
    mkdirSync(box.stash, { recursive: true });
    writeFileSync(join(box.stash, "text"), "velho");
    await box.paste.prepare("novo");
    assert.equal(box.clip("data"), "novo");
    await box.paste.commit();
  } finally {
    box.cleanup();
  }
});

test("should fail when the stash directory cannot be created", async () => {
  const { exec } = scriptedExec([[() => true, { code: 1 }]]);
  const paste = createPaste({ exec, run: () => {}, writeFile: async () => null, dataDir: "/d" });
  await assert.rejects(paste.prepare("x"), /stash/);
});
