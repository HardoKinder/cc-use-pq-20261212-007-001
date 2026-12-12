import type { Item, Locale, Proof, Withdrawal } from "./events.js";
import { origins, type Program } from "./intake.js";

export const WITHDRAWAL_BATCH_BYTES = 8 * 1024 * 1024;

export type WithdrawalCoords = {
  area: string;
  display: string;
  revision: number;
  locale: Locale;
};

export function withdrawalScopeKey(coords: WithdrawalCoords) {
  return coords.area + "/withdrawal/" + coords.display + "/" + coords.revision + "/" + coords.locale;
}

export type WithdrawalGroup = {
  key: string;
  coords: WithdrawalCoords;
  /** Distinct notice records; a single item may still carry several identical witness copies. */
  items: Item<Withdrawal>[];
  contested: boolean;
  proofs: Proof[];
};

function groupFromItems(key: string, items: Item<Withdrawal>[]): WithdrawalGroup {
  const first = items[0]!.record;
  return {
    key,
    coords: { area: first.area, display: first.display, revision: first.revision, locale: first.locale },
    items,
    contested: items.length > 1,
    proofs: origins(items.flatMap(item => item.origins)),
  };
}

/** Every distinct withdrawal scope known to the intake, accepted or contested. */
export function withdrawalGroups(data: Program): WithdrawalGroup[] {
  const groups: WithdrawalGroup[] = [];
  for (const [key, item] of data.accepted) {
    if (item.record.kind === "withdrawal") {
      groups.push(groupFromItems(key, [item as Item<Withdrawal>]));
    }
  }
  for (const [key, items] of data.conflicting) {
    if (items.some(item => item.record.kind === "withdrawal")) {
      groups.push(groupFromItems(key, items as Item<Withdrawal>[]));
    }
  }
  return groups.sort((a, b) => a.key.localeCompare(b.key, "en"));
}

export function withdrawalGroupAt(data: Program, coords: WithdrawalCoords): WithdrawalGroup | null {
  const key = withdrawalScopeKey(coords);
  const accepted = data.accepted.get(key);
  if (accepted && accepted.record.kind === "withdrawal") {
    return groupFromItems(key, [accepted as Item<Withdrawal>]);
  }
  const contested = data.conflicting.get(key);
  if (contested && contested.some(item => item.record.kind === "withdrawal")) {
    return groupFromItems(key, contested as Item<Withdrawal>[]);
  }
  return null;
}

export type WithdrawalEvidenceStatus =
  | "effective"
  | "contested"
  | "without-evidence"
  | "stale-target"
  | "target-contested"
  | "stale-hash"
  | "unqualified-issuer";

export interface WithdrawalTargetFacts {
  /** Raw caption review state before any withdrawal overlay. */
  status: string;
  auditor: string | null;
  approvedHash: string | null;
}

export type WithdrawalVerdict =
  | { effective: true; code: "effective"; reason: string; notice: Withdrawal; proofs: Proof[] }
  | { effective: false; code: Exclude<WithdrawalEvidenceStatus, "effective">; reason: string };

/**
 * A withdrawal only takes effect for a complete, unique notice whose target is
 * an approved, hash-matched caption and whose issuer is the independent
 * reviewer of record for that exact revision and language. Everything else is
 * retained as an explicit classification instead of silently removing text.
 */
export function judgeWithdrawalGroup(group: WithdrawalGroup, facts: WithdrawalTargetFacts): WithdrawalVerdict {
  if (group.contested || group.items.length !== 1) {
    return {
      effective: false,
      code: "contested",
      reason: "multiple distinct withdrawal notices target the same version and language",
    };
  }
  const notice = group.items[0]!.record;
  if (facts.status !== "approved") {
    if (facts.status === "stale") {
      return { effective: false, code: "stale-target", reason: "the targeted caption review no longer matches its text hash" };
    }
    if (facts.status === "contested") {
      return { effective: false, code: "target-contested", reason: "the targeted caption has competing evidence" };
    }
    return {
      effective: false,
      code: "without-evidence",
      reason: "the target language has no accepted independent evidence; a notice cannot retract it",
    };
  }
  if (notice.textHash !== null && facts.approvedHash !== null && notice.textHash !== facts.approvedHash) {
    return {
      effective: false,
      code: "stale-hash",
      reason: "the withdrawal pins a text hash that differs from the current approved copy; it is an outdated notice",
    };
  }
  if (facts.auditor !== notice.author) {
    return {
      effective: false,
      code: "unqualified-issuer",
      reason: "withdrawal issuer " + notice.author + " is not the independent reviewer " + (facts.auditor ?? "unknown") + " of the approved revision",
    };
  }
  return { effective: true, code: "effective", reason: notice.reason, notice, proofs: group.proofs };
}
