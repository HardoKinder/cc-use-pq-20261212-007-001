import { id, integer, type Locale, type Proof } from "../program/events.js";
import { origins, type Program } from "../program/intake.js";
import { withdrawalGroups, judgeWithdrawalGroup, type WithdrawalGroup } from "../program/withdrawals.js";
import { reviewStateAt, captionHash } from "./localized.js";

export type WithdrawalFindingStatus =
  | "effective"
  | "unqualified"
  | "stale"
  | "contested"
  | "unsupported";

export interface WithdrawalCandidate {
  author: string;
  reason: string;
  textHash: string | null;
  origins: Proof[];
}

export interface WithdrawalPosition {
  source: string;
  ordinal: number;
  /** Byte offset of the record marker in the source stream (proof.from). */
  offset: number;
  from: number;
  to: number;
  payloadHash: string;
}

export interface WithdrawalFinding {
  area: string;
  display: string;
  revision: number;
  locale: Locale;
  /** Narrative classification: valid withdrawal vs outdated/unqualified/blocked copies. */
  status: WithdrawalFindingStatus;
  /** Stable machine reason code for the decision. */
  code: string;
  effective: boolean;
  reason: string;
  issuer: string | null;
  statedReason: string | null;
  textHash: string | null;
  candidates: WithdrawalCandidate[];
  /** Sorted, deduplicated byte-range proofs that recipients can replay. */
  proofs: Proof[];
  positions: WithdrawalPosition[];
}

export interface WithdrawalRegisterReport {
  area: string;
  total: number;
  effective: number;
  rejected: number;
  counts: Record<WithdrawalFindingStatus, number>;
  groups: Record<WithdrawalFindingStatus, number>;
  omitted: number;
  rows: WithdrawalFinding[];
}

const STATUS_BY_CODE: Record<string, WithdrawalFindingStatus> = {
  effective: "effective",
  contested: "contested",
  "without-evidence": "unsupported",
  "stale-target": "stale",
  "target-contested": "contested",
  "stale-hash": "stale",
  "unqualified-issuer": "unqualified",
};

function toFinding(data: Program, group: WithdrawalGroup): WithdrawalFinding {
  const state = reviewStateAt(data, group.coords, group.coords.locale);
  const verdict = judgeWithdrawalGroup(group, {
    status: state.status,
    auditor: state.auditor,
    approvedHash: state.status === "approved" && state.text ? captionHash(state.text) : null,
  });
  const status = STATUS_BY_CODE[verdict.code] ?? "unsupported";
  const single = group.contested ? null : group.items[0]!.record;
  const proofs = group.proofs;
  return {
    area: group.coords.area,
    display: group.coords.display,
    revision: group.coords.revision,
    locale: group.coords.locale,
    status,
    code: verdict.code,
    effective: verdict.effective,
    reason: verdict.reason,
    issuer: single?.author ?? null,
    statedReason: single?.reason ?? null,
    textHash: single?.textHash ?? null,
    candidates: group.items.map(item => ({
      author: item.record.author,
      reason: item.record.reason,
      textHash: item.record.textHash,
      origins: origins(item.origins),
    })),
    proofs,
    positions: proofs.map(proof => ({
      source: proof.source,
      ordinal: proof.ordinal,
      offset: proof.from,
      from: proof.from,
      to: proof.to,
      payloadHash: proof.payloadHash,
    })),
  };
}

const cache = new WeakMap<Program, WithdrawalFinding[]>();

/** All withdrawal findings for a programme, in stable scope order. */
export function withdrawalFindings(data: Program): WithdrawalFinding[] {
  const cached = cache.get(data);
  if (cached) {
    return cached;
  }
  const rows = withdrawalGroups(data).map(group => toFinding(data, group));
  cache.set(data, rows);
  return rows;
}

/** Alias used by callers that think in terms of evaluating the notices. */
export const evaluateWithdrawals = withdrawalFindings;

/** The effective finding for one exact version/language scope, if any. */
export function effectiveWithdrawalAt(
  data: Program,
  coords: { area: string; display: string; revision: number; locale: Locale },
): WithdrawalFinding | null {
  return withdrawalFindings(data).find(row =>
    row.area === coords.area && row.display === coords.display
    && row.revision === coords.revision && row.locale === coords.locale && row.effective) ?? null;
}

export function effectiveWithdrawal(
  data: Program,
  area: string,
  display: string,
  revision: number,
  locale: Locale,
): WithdrawalFinding | null {
  return effectiveWithdrawalAt(data, { area, display, revision, locale });
}

/** Paged, area-scoped withdrawal register with exact byte positions. */
export function withdrawalRegister(data: Program, area: string, limit: number): WithdrawalRegisterReport {
  id(area);
  integer(limit, 1, 200, "withdrawal cap");
  const all = withdrawalFindings(data).filter(row => row.area === area);
  const counts: Record<WithdrawalFindingStatus, number> = {
    effective: 0, unqualified: 0, stale: 0, contested: 0, unsupported: 0,
  };
  for (const row of all) {
    counts[row.status]++;
  }
  const rows = all.slice(0, limit);
  return {
    area,
    total: all.length,
    effective: counts.effective,
    rejected: all.length - counts.effective,
    counts,
    groups: { ...counts },
    omitted: Math.max(0, all.length - rows.length),
    rows,
  };
}

export const withdrawalReport = withdrawalRegister;
export const listWithdrawals = withdrawalFindings;
