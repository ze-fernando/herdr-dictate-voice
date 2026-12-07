import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, nextCommand, notify, props, readTextFile, run, theme, writeTextFile } from "herdr";
import { createPaste } from "./clipboard.js";
import { MOD_NAME, SAMPLE_MS } from "./config.js";
import { createDictation } from "./dictation.js";
import { createGroq } from "./groq.js";
import { createRecorder } from "./recorder.js";
import { createTranscriber } from "./transcriber.js";
import { describe } from "./view-model.js";
import { createWhisper } from "./whisper.js";

const ASSETS = `mods/${MOD_NAME}`;
const STOP_COMMAND = "stop";
const ICON_SIZE = 16;

const sleep = (ms) => exec("sleep", [String(ms / 1000)]);

export default class DictateVoice extends View {
  init(_props, cx) {
    const dataDir = `${appHome()}/data/${MOD_NAME}`;
    const scriptPath = `${appHome()}/${ASSETS}/record.py`;
    this.live = !checking();
    this.dictation = createDictation({
      transcriber: createTranscriber({ groq: createGroq({ exec }), whisper: createWhisper({ exec, dataDir }) }),
      recorder: createRecorder({ exec, readTextFile, sleep, dataDir, scriptPath }),
      paste: createPaste({ exec, run, writeFile: writeTextFile, dataDir }),
      sleep,
      closeOverlay: () => closeOverlay(props().overlay),
      report: (message) => notify({ title: message, level: "error" }),
      log: console.log,
      now: Date.now,
    });
    if (!this.live) return;
    cx.spawn(async (cx) => {
      await this.dictation.run(() => cx.notify());
    });
    cx.spawn(async (cx) => {
      for (;;) {
        if ((await nextCommand()) === STOP_COMMAND) await this.dictation.press(() => cx.notify());
      }
    });
    cx.timer.every(SAMPLE_MS, (cx) => {
      cx.spawn(async (cx) => {
        await this.dictation.sample(() => cx.notify());
      });
    });
  }

  async close() {
    if (this.live) await this.dictation.close();
  }

  icon(view, t) {
    if (view.icon === "spinner") return svg(`${ASSETS}/spinner.svg`).size(ICON_SIZE).flex_none().spin(900).text_color(t.accent);
    if (view.icon === "alert") return svg(`${ASSETS}/alert.svg`).size(ICON_SIZE).flex_none().text_color(t.blocked);
    if (view.icon === "check") return svg(`${ASSETS}/check.svg`).size(ICON_SIZE).flex_none().text_color(t.accent);
    return svg(`${ASSETS}/mic.svg`).size(ICON_SIZE).flex_none().text_color(t.foreground);
  }

  meter(view, t) {
    return h_flex()
      .h(16)
      .gap(2)
      .items_center()
      .flex_none()
      .children(view.bars.map((height, index) => div().id(`bar-${index}`).w(3).h(height).rounded(1.5).bg(t.accent).transition("height", 120)));
  }

  recording(view, t) {
    return [
      this.icon(view, t),
      div().size(8).flex_none().rounded_full().bg(t.ansi1).loop("opacity", { from: 0.55, to: 1, period: 1200 }),
      div().child(view.title),
      this.meter(view, t),
      div().min_w(40).text_color(t.muted).child(view.clock),
    ];
  }

  notice(view, t) {
    return [
      this.icon(view, t),
      v_flex()
        .gap(2)
        .child(div().font_medium().text_size(13).text_color(t.foreground).child(view.lines[0]))
        .child(div().text_size(12).text_color(t.muted).child(view.lines[1])),
    ];
  }

  single(view, t) {
    return [this.icon(view, t), div().child(view.title)];
  }

  content(view, t) {
    if (view.kind === "recording") return this.recording(view, t);
    if (view.kind === "notice") return this.notice(view, t);
    return this.single(view, t);
  }

  render() {
    const t = theme();
    const view = describe(this.dictation.state());
    const pill = h_flex()
      .id("dictate-pill")
      .h(view.height)
      .pl(10)
      .pr(14)
      .gap(8)
      .items_center()
      .rounded(view.radius)
      .border(1)
      .border_color(t[view.border])
      .bg(t[view.background])
      .shadow_lg()
      .text_size(13)
      .font_medium()
      .text_color(t.foreground)
      .accessibility_label(view.label)
      .children(this.content(view, t))
      .when(view.interactive, (el) =>
        el.cursor_pointer().on_click((_event, cx) => {
          cx.spawn(async (cx) => {
            await this.dictation.press(() => cx.notify());
          });
        }),
      )
      .when(view.tooltip !== null, (el) => el.tooltip(view.tooltip).hover((s) => s.bg(t.raised).border_color(t.input)));
    return h_flex().id("dictate-root").w_full().h_full().items_center().justify_center().child(pill);
  }
}
