import { COPIED_VISIBLE_MS, ERROR_VISIBLE_MS, INSTALL_SECRET_TOOL_COMMAND, STORE_KEY_COMMAND, MIN_SPEECH_SECONDS, PASTE_DELAY_MS } from "./config.js";
import { clean } from "./clean.js";
import { CODES, DictationError, guard } from "./errors.js";
import { EMPTY_LEVELS, PHASE, barHeights, formatClock, messageFor, pushLevel } from "./view-model.js";

const COPYABLE = Object.freeze({
  [PHASE.GROQ_KEY_MISSING]: STORE_KEY_COMMAND,
  [PHASE.SECRET_TOOL_MISSING]: INSTALL_SECRET_TOOL_COMMAND,
});
const CLOSABLE = new Set([PHASE.ERROR, PHASE.MODEL_MISSING]);

const asDictationError = (error) => (error instanceof DictationError ? error : new DictationError(CODES.TRANSCRIPTION, error));

export function createDictation({ transcriber, recorder, paste, sleep, closeOverlay, report, log, now }) {
  let state = { phase: PHASE.RECORDING, startedAt: null, clock: "00:00", levels: EMPTY_LEVELS, error: null };
  let cancelled = false;
  let stopRequested = false;
  let preparing = null;

  const update = (patch, notify) => {
    state = { ...state, ...patch };
    notify();
  };

  async function fail(failure, notify) {
    if (cancelled) return;
    const error = asDictationError(failure);
    log(`dictate-voice: ${error.code}: ${error.cause?.message ?? ""}`);
    update({ phase: PHASE.ERROR, error: error.code }, notify);
    await sleep(ERROR_VISIBLE_MS);
    if (!cancelled) closeOverlay();
  }

  async function capture(warm, notify) {
    try {
      const recording = await guard(CODES.MICROPHONE, () => recorder.record());
      if (cancelled) return null;
      update({ phase: PHASE.TRANSCRIBING }, notify);
      if (!recording.heard || recording.seconds < MIN_SPEECH_SECONDS) throw new DictationError(CODES.NO_SPEECH);
      await warm;
      const text = clean(await guard(CODES.TRANSCRIPTION, () => transcriber.transcribe(recorder.wav)));
      if (cancelled) return null;
      if (!text) throw new DictationError(CODES.NO_SPEECH);
      return text;
    } finally {
      await recorder.cleanup();
    }
  }

  async function start(notify) {
    if (!(await recorder.acquire())) {
      await fail(new DictationError(CODES.SESSION_BUSY), notify);
      return false;
    }
    if (cancelled) {
      await recorder.release();
      return false;
    }
    await paste.discardStale();
    if (stopRequested) {
      await fail(new DictationError(CODES.NO_SPEECH), notify);
      return false;
    }
    return true;
  }

  async function run(notify) {
    const status = await transcriber.status();
    if (cancelled) return;
    if (status !== "ready") {
      update({ phase: status }, notify);
      return;
    }
    try {
      if (!(await start(notify))) return;
      update({ startedAt: now() }, notify);
      const warm = transcriber.warmUp();
      const text = await capture(warm, notify);
      if (text === null) return;
      preparing = guard(CODES.PASTE, () => paste.prepare(text));
      await preparing;
      if (cancelled) return;
      update({ phase: PHASE.DONE }, notify);
      closeOverlay();
    } catch (error) {
      await fail(error, notify);
    }
  }

  async function copyCommand(command, notify) {
    try {
      await paste.copyText(command);
    } catch (error) {
      log(`dictate-voice: ${CODES.PASTE}: ${error.message}`);
      closeOverlay();
      return;
    }
    update({ phase: PHASE.COMMAND_COPIED }, notify);
    await sleep(COPIED_VISIBLE_MS);
    if (!cancelled) closeOverlay();
  }

  async function press(notify) {
    if (state.phase === PHASE.RECORDING) {
      stopRequested = true;
      if (await recorder.stop()) update({ phase: PHASE.TRANSCRIBING }, notify);
      return;
    }
    if (state.phase in COPYABLE) {
      await copyCommand(COPYABLE[state.phase], notify);
      return;
    }
    if (CLOSABLE.has(state.phase)) closeOverlay();
  }

  async function sample(notify) {
    if (state.phase !== PHASE.RECORDING || state.startedAt === null) return;
    const level = await recorder.level();
    if (state.phase !== PHASE.RECORDING) return;
    const levels = pushLevel(state.levels, level);
    const clock = formatClock(now() - state.startedAt);
    const changed = clock !== state.clock || barHeights(levels).join() !== barHeights(state.levels).join();
    state = { ...state, levels, clock };
    if (changed) notify();
  }

  async function settlePreparation() {
    if (!preparing) return;
    await preparing.catch(() => undefined);
    await paste.restore();
  }

  async function close() {
    if (state.phase === PHASE.DONE) {
      await sleep(PASTE_DELAY_MS);
      try {
        void paste.commit();
      } catch (error) {
        log(`dictate-voice: ${CODES.PASTE}: ${error.message}`);
        report(messageFor(CODES.PASTE));
      } finally {
        await recorder.release();
      }
      return;
    }
    cancelled = true;
    try {
      await recorder.stop();
      await transcriber.cancel(recorder.wav);
      await settlePreparation();
    } finally {
      try {
        await recorder.cleanup();
      } finally {
        await recorder.release();
      }
    }
  }

  return { state: () => state, run, press, sample, close };
}
