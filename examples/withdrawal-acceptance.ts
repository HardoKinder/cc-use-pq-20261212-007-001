import assert from "node:assert/strict";
import { assembleBoard } from "../src/signs/boards.js";
import { publishBoard, verifyBoard } from "../src/signs/edition.js";
import { withdrawalRegister } from "../src/signs/withdrawals.js";
import { withdrawalScenario, area, window } from "./fixtures.js";

// End-to-end rendering of the task brief: the Chinese and English board was
// published; a segmented, qualified withdrawal removes only English revision 1;
// the unqualified notice against Chinese is rejected; Chinese keeps publishing.
const scenario = withdrawalScenario();
for (const chunk of [1, 7, 4096]) {
  const data = scenario.build(chunk);
  const board = assembleBoard(data, area, 1, ...window, ["zh", "en"]);
  assert.deepEqual(board.notices.map(row => row.requested), ["zh"]);
  assert.equal(board.notices[0]?.text, scenario.fixture.first.text);
  const english = board.unavailable.find(row => row.language === "en");
  assert.equal(english?.cause, "caption withdrawn");
  assert.ok(english?.withdrawal?.proofs.length);
  const register = withdrawalRegister(data, area, 200);
  assert.deepEqual(register.counts, {
    effective: 1, unqualified: 1, stale: 0, contested: 0, unsupported: 0,
  });
  const zhOnly = assembleBoard(data, area, 1, ...window, ["zh"]);
  const edition = publishBoard(zhOnly);
  assert.ok(edition);
  assert.deepEqual(verifyBoard(data, edition), { verified: true });
}

const byteChunked = scenario.build(1);
const register = withdrawalRegister(byteChunked, area, 200);
const effective = register.rows.find(row => row.status === "effective")!;
const rejected = register.rows.find(row => row.status === "unqualified")!;
console.log(JSON.stringify({
  chunkEquivalent: true,
  survivingLanguages: assembleBoard(scenario.build(1), area, 1, ...window, ["zh", "en"]).notices.map(row => row.requested),
  effective: { locale: effective.locale, revision: effective.revision, code: effective.code, positions: effective.positions.length },
  rejected: { locale: rejected.locale, code: rejected.code, issuer: rejected.issuer },
}));
