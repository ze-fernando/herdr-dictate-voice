import { MAX_RECORD_SECONDS } from "./config.js";
import { CLEANUP_SCRIPT } from "./scripts.js";

const SHELL = "/bin/sh";
const SPAWN_MARGIN_SECONDS = 30;

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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

export function createRecorder({ exec, readTextFile, dataDir, scriptPath }) {
  const wav = `${dataDir}/dictation.wav`;
  const levelFile = `${wav}.level`;
  const pattern = processPattern(scriptPath, wav);

  async function record() {
    await exec("mkdir", ["-p", dataDir]);
    const result = await exec("python3", [scriptPath, wav, "--max", String(MAX_RECORD_SECONDS)], {
      timeout: (MAX_RECORD_SECONDS + SPAWN_MARGIN_SECONDS) * 1000,
    });
    const parsed = parseResult(result.stdout);
    if (parsed.error) throw new Error(`recorder failed: ${parsed.error}`);
    return { seconds: parsed.seconds, heard: parsed.heard };
  }

  async function stop() {
    const result = await exec("pkill", ["-TERM", "-f", pattern]);
    return result.code === 0;
  }

  async function level() {
    const text = await readTextFile(levelFile);
    const value = Number(text);
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  }

  async function cleanup() {
    await exec(SHELL, ["-c", CLEANUP_SCRIPT, "sh", pattern, wav]);
  }

  return { wav, record, stop, level, cleanup };
}
