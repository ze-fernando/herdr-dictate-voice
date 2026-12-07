import { CLIPBOARD_TIMEOUT_MS, PASTE_RESTORE_SECONDS } from "./config.js";
import { COPY_TEXT_SCRIPT, PREPARE_PASTE_SCRIPT, RESTORE_PASTE_SCRIPT } from "./scripts.js";

const SHELL = "/bin/sh";
const STASH_FILES = ["clip", "clip.tmp", "clip.type", "clip.empty", "clip.err"];
const OPTIONS = Object.freeze({ timeout: CLIPBOARD_TIMEOUT_MS });

export function createPaste({ exec, run, dataDir, log = console.log, restoreSeconds = PASTE_RESTORE_SECONDS }) {
  const stash = `${dataDir}/clipboard`;

  async function prepare(text) {
    const result = await exec(SHELL, ["-c", PREPARE_PASTE_SCRIPT, "sh", text, stash], OPTIONS);
    if (result.code !== 0) throw new Error(`wl-copy failed with ${result.code}`);
  }

  async function copyText(text) {
    const result = await exec(SHELL, ["-c", COPY_TEXT_SCRIPT, "sh", text], OPTIONS);
    if (result.code !== 0) throw new Error(`wl-copy failed with ${result.code}`);
  }

  function restoreAfter(seconds) {
    return exec(SHELL, ["-c", RESTORE_PASTE_SCRIPT, "sh", String(seconds), stash], OPTIONS);
  }

  async function restore() {
    await restoreAfter(0);
  }

  async function discardStale() {
    await exec(
      "rm",
      ["-f", ...STASH_FILES.map((name) => `${stash}/${name}`)],
      OPTIONS,
    );
  }

  function commit() {
    run("terminal.paste", {});
    return restoreAfter(restoreSeconds).catch((error) => {
      log(`dictate-voice: clipboard restore failed: ${error.message}`);
    });
  }

  return { prepare, copyText, commit, restore, discardStale };
}
