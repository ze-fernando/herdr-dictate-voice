import { PASTE_RESTORE_SECONDS } from "./config.js";
import { PREPARE_PASTE_SCRIPT, RESTORE_PASTE_SCRIPT } from "./scripts.js";

const SHELL = "/bin/sh";

export function createPaste({ exec, run, dataDir, log = console.log, restoreSeconds = PASTE_RESTORE_SECONDS }) {
  const stash = `${dataDir}/clipboard`;

  async function prepare(text) {
    const result = await exec(SHELL, ["-c", PREPARE_PASTE_SCRIPT, "sh", text, stash]);
    if (result.code !== 0) throw new Error(`wl-copy failed with ${result.code}`);
  }

  function commit() {
    run("terminal.paste", {});
    return exec(SHELL, ["-c", RESTORE_PASTE_SCRIPT, "sh", String(restoreSeconds), stash]).catch((error) => {
      log(`dictate-voice: clipboard restore failed: ${error.message}`);
    });
  }

  return { prepare, commit };
}
