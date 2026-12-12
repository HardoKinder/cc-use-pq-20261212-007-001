import { consume, encodeFrame } from "../src/stream/framing.js";
import { openProgram } from "../src/program/intake.js";
import { captionHash } from "../src/signs/localized.js";
import type { Caption, Closure, Event, Review, Route, Withdrawal } from "../src/program/events.js";

export const area = "peak";
export const window = [10, 120] as const;
export const layout = (values: readonly unknown[]) => Buffer.concat(values.map(encodeFrame));

export function parts(raw: Uint8Array, chunk: number) {
  const result: Uint8Array[] = [];
  for (let i = 0; i < raw.length; i += chunk) {
    result.push(raw.subarray(i, i + chunk));
  }
  return result;
}

export function project() {
  const route: Route = { kind: "route", area, revision: 1, name: "山脊艺术站", stops: ["ridge", "lake"] };
  const event: Event = { kind: "event", area, routeRevision: 1, revision: 1, display: "show",
    stop: "ridge", start: 40, end: 90 };
  const first: Caption = { kind: "caption", area, display: event.display, revision: 1, locale: "zh",
    text: "山风与陶笛 🎐", author: "writer-a" };
  const second: Caption = { ...first, locale: "en", text: "Hill walk café", author: "writer-b" };
  function audit(caption: Caption): Review {
    return { kind: "review", area, display: caption.display, revision: caption.revision, locale: caption.locale,
      textHash: captionHash(caption.text), reviewer: "editor", result: "accept" };
  }
  const c1 = audit(first);
  const c2 = audit(second);
  const closure: Closure = { kind: "closure", area, revision: 1, reason: "临时维护", section: "south-gate",
    stop: "ridge", start: 55, end: 65 };
  const routeSource = layout([route, event]);
  const captionSource = layout([first, second, c1, c2]);
  const programs = (chunk = 4096) => openProgram([
    { id: "route", data: consume("route", parts(routeSource, chunk)) },
    { id: "editors", data: consume("editors", parts(captionSource, chunk)) },
  ]);
  return { route, event, first, second, c1, c2, closure, routeSource, captionSource, programs };
}

export function program(a: unknown[], b: unknown[], chunk = 4096) {
  return openProgram([
    { id: "route", data: consume("route", parts(layout(a), chunk)) },
    { id: "editors", data: consume("editors", parts(layout(b), chunk)) },
  ]);
}

export type ProjectFixture = ReturnType<typeof project>;

export const withdrawalReasonEn = "授权撤下英文牌面：复核期间暂停公开展示";
export const withdrawalReasonBadZh = "同一节目的无资格中文撤下通知";

export interface WithdrawalCast {
  validEn: Withdrawal;
  unqualifiedZh: Withdrawal;
  staleEnCopy: Withdrawal;
  contestedEnA: Withdrawal;
  contestedEnB: Withdrawal;
}

/**
 * The delivered withdrawal cast from the task brief: one qualified notice for
 * the published English revision, one unqualified notice aimed at the same
 * show's Chinese language, plus outdated and contested variants for audits.
 */
export function withdrawalCast(p: ProjectFixture): WithdrawalCast {
  return {
    validEn: { kind: "withdrawal", area, display: "show", revision: 1, locale: "en",
      author: "editor", reason: withdrawalReasonEn, textHash: p.c2.textHash },
    unqualifiedZh: { kind: "withdrawal", area, display: "show", revision: 1, locale: "zh",
      author: "writer-b", reason: withdrawalReasonBadZh, textHash: p.c1.textHash },
    staleEnCopy: { kind: "withdrawal", area, display: "show", revision: 1, locale: "en",
      author: "editor", reason: "针对旧英文稿的撤下副本", textHash: "f".repeat(64) },
    contestedEnA: { kind: "withdrawal", area, display: "show", revision: 1, locale: "en",
      author: "editor", reason: "撤下通知 A：版权原因", textHash: p.c2.textHash },
    contestedEnB: { kind: "withdrawal", area, display: "show", revision: 1, locale: "en",
      author: "editor", reason: "撤下通知 B：安全原因", textHash: p.c2.textHash },
  };
}

export interface WithdrawalScenario {
  fixture: ProjectFixture;
  cast: WithdrawalCast;
  routeBytes: Buffer;
  captionBytes: Buffer;
  noticeBytes: Buffer;
  /** Frame byte offset of a record inside one of the delivered sources. */
  offsetOf: (source: Buffer, record: unknown) => number;
  build: (chunk?: number, noticeBytes?: Uint8Array) => ReturnType<typeof openProgram>;
}

/**
 * Builds the published Chinese/English route material plus the segmented
 * withdrawal delivery. The notice batch starts with a re-delivered prior audit
 * copy (the old English accept review), then the qualified English withdrawal
 * and the unqualified Chinese notice.
 */
export function withdrawalScenario(): WithdrawalScenario {
  const fixture = project();
  const cast = withdrawalCast(fixture);
  const routeBytes = fixture.routeSource;
  const captionBytes = fixture.captionSource;
  const noticeBytes = layout([fixture.c2, cast.validEn, cast.unqualifiedZh]);
  return {
    fixture, cast, routeBytes, captionBytes, noticeBytes,
    offsetOf(source, record) {
      return source.indexOf(encodeFrame(record));
    },
    build(chunk = 4096, notice: Uint8Array = noticeBytes) {
      return openProgram([
        { id: "route", data: consume("route", parts(routeBytes, chunk)) },
        { id: "editors", data: consume("editors", parts(captionBytes, chunk)) },
        { id: "notices", data: consume("notices", parts(notice, chunk)) },
      ]);
    },
  };
}
