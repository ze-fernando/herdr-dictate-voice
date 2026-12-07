import { CLEANUP_TRIES, MAX_RECORD_SECONDS, SESSION_LOCK_TTL_SECONDS, SETTLE_MS, STOP_POLL_MS } from "./config.js";
import {
  ACQUIRE_SESSION_SCRIPT,
  CLEANUP_SCRIPT,
  PREPARE_DIR_SCRIPT,
  RELEASE_SESSION_SCRIPT,
} from "./scripts.js";
import { escapeRegex } from "./regex.js";

const SHELL = "/bin/sh";
const SPAWN_MARGIN_SECONDS = 30;
const EMPTY_RECORDING = Object.freeze({ seconds: 0, heard: false });

export const newSessionId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export function processPattern(scriptPath, wav) {
  const text = `${scriptPath} ${wav}`;
  return `[${text[0]}]${escapeRegex(text.slice(1))}`;
}

function parseResult(stdout) {
  const last = stdout.trim().split("\n").pop();
  try {
    return JSON.parse(last);
  } catch (error) {
    throw new Error(`unreadable recorder output: ${last}`, { cause: error });
  }
}

export function createRecorder({
  exec,
  readTextFile,
  sleep,
  dataDir,
  scriptPath,
  sessionId = newSessionId(),
  settleMs = SETTLE_MS,
  cleanupTries = CLEANUP_TRIES,
}) {
  const wav = `${dataDir}/dictation-${sessionId}.wav`;
  const levelFile = `${wav}.level`;
  const pattern = processPattern(scriptPath, wav);
  let stopRequested = false;
  let delivered = false;
  let owned = false;
  let active = null;
  let markStopped;
  const stopped = new Promise((resolve) => {
    markStopped = resolve;
  });

  async function acquire() {
    const result = await exec(SHELL, [
      "-c",
      ACQUIRE_SESSION_SCRIPT,
      "sh",
      dataDir,
      sessionId,
      String(SESSION_LOCK_TTL_SECONDS),
    ]);
    owned = result.code === 0;
    return owned;
  }

  async function release() {
    if (!owned) return;
    owned = false;
    await exec(SHELL, ["-c", RELEASE_SESSION_SCRIPT, "sh", dataDir, sessionId]);
  }

  async function signal() {
    const result = await exec("pkill", ["-TERM", "-f", pattern]);
    return result.code === 0;
  }

  async function deliver() {
    if (await signal()) delivered = true;
    return delivered;
  }

  async function stop() {
    stopRequested = true;
    markStopped();
    if (!delivered) await deliver();
    return delivered;
  }

  async function deliverStop(finished) {
    let done = false;
    finished.then(() => {
      done = true;
    });
    await Promise.race([finished, stopped]);
    while (!done && !delivered) {
      await deliver();
      if (delivered || done) break;
      await Promise.race([finished, sleep(STOP_POLL_MS)]);
    }
  }

  async function spawn() {
    const pending = exec("python3", [scriptPath, wav, "--max", String(MAX_RECORD_SECONDS)], {
      timeout: (MAX_RECORD_SECONDS + SPAWN_MARGIN_SECONDS) * 1000,
    });
    const finished = pending.then(
      () => undefined,
      () => undefined,
    );
    active = finished;
    const watching = deliverStop(finished);
    const outcome = await pending.then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await watching;
    if (outcome.error) throw outcome.error;
    return outcome.value;
  }

  function interpret(result) {
    let parsed;
    try {
      parsed = parseResult(result.stdout);
    } catch (error) {
      if (stopRequested) return EMPTY_RECORDING;
      throw error;
    }
    if (parsed.error) {
      if (stopRequested) return EMPTY_RECORDING;
      throw new Error(`recorder failed: ${parsed.error}`);
    }
    return { seconds: parsed.seconds, heard: parsed.heard };
  }

  async function record() {
    await exec(SHELL, ["-c", PREPARE_DIR_SCRIPT, "sh", dataDir]);
    if (stopRequested) return EMPTY_RECORDING;
    return interpret(await spawn());
  }

  async function level() {
    const text = await readTextFile(levelFile);
    const value = Number(text);
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  }

  async function cleanup() {
    if (active) await Promise.race([active, sleep(settleMs)]);
    await exec(SHELL, ["-c", CLEANUP_SCRIPT, "sh", pattern, wav, String(cleanupTries)]);
  }

  return { wav, acquire, release, record, stop, level, cleanup };
}
