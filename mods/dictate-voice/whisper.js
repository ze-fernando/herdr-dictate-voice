import {
  DETECT_CACHE_MS,
  LANGUAGE,
  PROMPT,
  SERVER_IDLE_SECONDS,
  SERVER_POLL_SECONDS,
  SERVER_PORT,
  SERVER_START_TRIES,
  TRANSCRIBE_CLI_TIMEOUT_MS,
  TRANSCRIBE_SERVER_TIMEOUT_MS,
  WHISPER_MISSING,
} from "./config.js";
import { CODES, DictationError, guard } from "./errors.js";
import { escapeRegex } from "./regex.js";
import { DETECT_SCRIPT, OWN_SERVER_SCRIPT, START_SERVER_SCRIPT, WAIT_SERVER_SCRIPT } from "./scripts.js";

const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`;
const SHELL = "/bin/sh";

const WAIT_EXIT_DIED = 2;

export const quoteFormPath = (path) => `"${path.replace(/(["\\])/g, "\\$1")}"`;

export function transcriptionPattern(wav) {
  return `(file=@"?|-f )[${wav[0]}]${escapeRegex(wav.slice(1))}`;
}

export async function killTranscription(exec, wav, log) {
  try {
    await exec("pkill", ["-TERM", "-f", transcriptionPattern(wav)]);
  } catch (error) {
    log(`dictate-voice: cancelling transcription failed: ${error.message}`);
  }
}

export function parseDetect(output) {
  const values = {};
  for (const line of output.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) values[line.slice(0, at)] = line.slice(at + 1).trim() || null;
  }
  return {
    server: values["whisper-server"] ?? null,
    cli: values["whisper-cli"] ?? null,
    model: values.model ?? null,
  };
}

export function createWhisper({
  exec,
  dataDir,
  now = Date.now,
  log = console.log,
  idleSeconds = SERVER_IDLE_SECONDS,
  pollSeconds = SERVER_POLL_SECONDS,
}) {
  const lastUse = `${dataDir}/server.last`;
  let cache = null;
  let cancelled = false;

  async function detect(force = false) {
    if (!force && cache && now() - cache.at < DETECT_CACHE_MS) return cache.found;
    const result = await exec(SHELL, ["-c", DETECT_SCRIPT, "sh", dataDir]);
    cache = { at: now(), found: parseDetect(result.stdout) };
    return cache.found;
  }

  async function status() {
    let found;
    try {
      found = await detect();
    } catch (error) {
      log(`dictate-voice: detection failed: ${error.message}`);
      return WHISPER_MISSING;
    }
    if (!found.server && !found.cli) return WHISPER_MISSING;
    return found.model ? "ready" : "model_missing";
  }

  async function serverUp() {
    const result = await exec("curl", ["-s", "-m", "1", "-o", "/dev/null", "-w", "%{http_code}", `${SERVER_URL}/`]);
    return result.code === 0 && /^[234]/.test(result.stdout.trim());
  }

  async function ownsServer() {
    const result = await exec(SHELL, ["-c", OWN_SERVER_SCRIPT, "sh", dataDir, String(SERVER_PORT)]);
    return result.code === 0;
  }

  async function launchServer(found) {
    await exec(SHELL, [
      "-c",
      START_SERVER_SCRIPT,
      "sh",
      found.server,
      found.model,
      LANGUAGE,
      String(SERVER_PORT),
      dataDir,
      String(idleSeconds),
      String(pollSeconds),
    ]);
  }

  async function waitServer() {
    const ready = await exec(SHELL, ["-c", WAIT_SERVER_SCRIPT, "sh", `${SERVER_URL}/`, String(SERVER_START_TRIES), dataDir], {
      timeout: SERVER_START_TRIES * 1000,
    });
    if (ready.code === WAIT_EXIT_DIED) log("dictate-voice: warm up: whisper-server exited before answering");
    else if (ready.code !== 0) log("dictate-voice: warm up: whisper-server did not answer in time");
    return ready.code === 0;
  }

  async function warmUp() {
    try {
      const found = await detect();
      if (!found.server || !found.model) return false;
      const own = await ownsServer();
      const answering = await serverUp();
      if (answering && !own) {
        log(`dictate-voice: warm up: port ${SERVER_PORT} is used by another process; using whisper-cli`);
        return false;
      }
      if (own && answering) {
        await exec("touch", [lastUse]);
        return true;
      }
      if (!own) await launchServer(found);
      return await waitServer();
    } catch (error) {
      log(`dictate-voice: warm up failed: ${error.message}`);
      return false;
    }
  }

  async function viaServer(wav) {
    await exec("touch", [lastUse]);
    const result = await exec(
      "curl",
      [
        "-s",
        "-m",
        "60",
        "--fail",
        `${SERVER_URL}/inference`,
        "-F",
        `file=@${quoteFormPath(wav)}`,
        "-F",
        "response_format=json",
        "-F",
        "temperature=0",
        "--form-string",
        `prompt=${PROMPT}`,
        "--form-string",
        `language=${LANGUAGE}`,
      ],
      { timeout: TRANSCRIBE_SERVER_TIMEOUT_MS },
    );
    if (result.code !== 0) return null;
    try {
      const parsed = JSON.parse(result.stdout);
      return typeof parsed.text === "string" ? parsed.text : null;
    } catch {
      return null;
    }
  }

  async function viaCli(found, wav) {
    const result = await exec(
      found.cli,
      ["-m", found.model, "-l", LANGUAGE, "-nt", "-np", "--prompt", PROMPT, "-f", wav],
      { timeout: TRANSCRIBE_CLI_TIMEOUT_MS },
    );
    if (result.code !== 0) throw new Error(`whisper-cli exited with ${result.code}: ${result.stderr}`);
    return result.stdout;
  }

  const abort = () => new DictationError(CODES.TRANSCRIPTION, new Error("transcription cancelled"));

  async function transcribe(wav) {
    if (cancelled) throw abort();
    const found = await detect();
    if (found.server && (await ownsServer()) && (await serverUp())) {
      const text = await viaServer(wav);
      if (text !== null) return text;
      if (cancelled) throw abort();
    }
    if (!found.cli) throw new DictationError(CODES.TRANSCRIPTION, new Error("no whisper-cli to fall back to"));
    return guard(CODES.TRANSCRIPTION, () => viaCli(found, wav));
  }

  async function cancel(wav) {
    cancelled = true;
    await killTranscription(exec, wav, log);
  }

  return { detect, status, warmUp, launchServer, transcribe, cancel };
}
