export const CODES = Object.freeze({
  MICROPHONE: "microphone_unavailable",
  NO_SPEECH: "no_speech",
  TRANSCRIPTION: "transcription_failed",
  PASTE: "paste_failed",
  SESSION_BUSY: "session_busy",
});

export class DictationError extends Error {
  constructor(code, cause) {
    super(code, { cause });
    this.name = "DictationError";
    this.code = code;
  }
}

export async function guard(code, work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof DictationError) throw error;
    throw new DictationError(code, error);
  }
}
