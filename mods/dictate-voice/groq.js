import { GROQ_MODEL, GROQ_TIMEOUT_SECONDS, GROQ_URL, KEY_CHECK_TIMEOUT_MS, LANGUAGE, PROMPT, TRANSCRIBE_GROQ_TIMEOUT_MS } from "./config.js";
import { CODES, DictationError } from "./errors.js";
import { GROQ_KEY_SCRIPT, GROQ_TRANSCRIBE_SCRIPT } from "./scripts.js";
import { killTranscription, quoteFormPath } from "./whisper.js";

const SHELL = "/bin/sh";
const KEY_ABSENT_EXIT = 1;
const TOOL_MISSING_EXIT = 3;
const HTTP_OK = 200;
const REJECTED_KEY = new Set([401, 403]);
const RATE_LIMITED = 429;
const CURL_TIMEOUT_EXIT = 28;
const RESPONSE = /^([\s\S]*)\n(\d{3})\s*$/;

const failure = (code, detail) => new DictationError(code, new Error(detail));

function splitResponse(stdout) {
  const match = RESPONSE.exec(stdout);
  return match ? { body: match[1], status: Number(match[2]) } : { body: "", status: 0 };
}

function textOf(body) {
  try {
    const parsed = JSON.parse(body);
    return typeof parsed.text === "string" ? parsed.text : null;
  } catch {
    return null;
  }
}

function errorFor(status, exitCode) {
  if (REJECTED_KEY.has(status)) return failure(CODES.GROQ_KEY_INVALID, `groq answered ${status}`);
  if (status === RATE_LIMITED) return failure(CODES.GROQ_RATE_LIMITED, `groq answered ${status}`);
  if (status === 0 && exitCode === CURL_TIMEOUT_EXIT) return failure(CODES.GROQ_TIMEOUT, "groq timed out");
  if (status === 0) return failure(CODES.GROQ_OFFLINE, "groq did not answer");
  return failure(CODES.TRANSCRIPTION, `groq answered ${status}`);
}

export function createGroq({ exec, log = console.log }) {
  let cancelled = false;
  let toolMissing = false;

  async function hasKey() {
    try {
      const result = await exec(SHELL, ["-c", GROQ_KEY_SCRIPT, "sh"], { timeout: KEY_CHECK_TIMEOUT_MS });
      toolMissing = result.code === TOOL_MISSING_EXIT;
      if (result.code !== 0 && result.code !== KEY_ABSENT_EXIT) log(`dictate-voice: secret-tool lookup unavailable (exit ${result.code})`);
      return result.code === 0;
    } catch (error) {
      toolMissing = false;
      log(`dictate-voice: secret-tool lookup failed: ${error.message}`);
      return false;
    }
  }

  const abort = () => failure(CODES.TRANSCRIPTION, "transcription cancelled");

  async function transcribe(wav) {
    if (cancelled) throw abort();
    const result = await exec(
      SHELL,
      ["-c", GROQ_TRANSCRIBE_SCRIPT, "sh", GROQ_URL, String(GROQ_TIMEOUT_SECONDS), `file=@${quoteFormPath(wav)}`, GROQ_MODEL, LANGUAGE, PROMPT],
      { timeout: TRANSCRIBE_GROQ_TIMEOUT_MS },
    );
    if (cancelled) throw abort();
    const { body, status } = splitResponse(result.stdout);
    if (status !== HTTP_OK) throw errorFor(status, result.code);
    const text = result.code === 0 ? textOf(body) : null;
    if (text === null) throw failure(CODES.TRANSCRIPTION, "groq answer has no text");
    return text;
  }

  async function cancel(wav) {
    cancelled = true;
    await killTranscription(exec, wav, log);
  }

  return { hasKey, secretToolMissing: () => toolMissing, transcribe, cancel };
}
