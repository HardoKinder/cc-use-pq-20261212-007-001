import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  consume, consumeBatches, encodeFrame, FRAME_BUDGET, hash,
} from "../src/stream/framing.js";
import { replayRanges, verifyPayload } from "../src/stream/provenance.js";
import { parseRecord } from "../src/program/events.js";
import { openProgram, inventory } from "../src/program/intake.js";
import { assembleBoard } from "../src/signs/boards.js";
import { publishBoard, verifyBoard } from "../src/signs/edition.js";
import { publishBundle } from "../src/signs/distribution.js";
import { withdrawalRegister, withdrawalFindings, effectiveWithdrawalAt, type WithdrawalRegisterReport } from "../src/signs/withdrawals.js";
import { withdrawalScenario, layout, parts, area, window } from "../examples/fixtures.js";
import { command } from "../src/main.js";

const scope = (locale: string) => ({ area, display: "show", revision: 1, locale: locale as "zh" | "en" });

test("qualified withdrawal removes exactly one version and language while the other stays public", () => {
  const scenario = withdrawalScenario();
  const data = scenario.build(1);
  const board = assembleBoard(data, area, 1, ...window, ["zh", "en"]);
  assert.equal(board.notices.length, 1);
  assert.deepEqual(
    board.notices.map(row => [row.requested, row.language, row.text, row.fallback]),
    [["zh", "zh", scenario.fixture.first.text, false]],
  );
  const en = board.unavailable.find(row => row.language === "en");
  assert.ok(en);
  assert.equal(en?.cause, "caption withdrawn");
  assert.equal(en?.withdrawal?.author, "editor");
  assert.equal(en?.withdrawal?.reason, scenario.cast.validEn.reason);
  assert.ok((en?.proofs ?? []).some(proof => proof.source === "notices" && proof.ordinal === 2));
  assert.equal(board.unavailable.filter(row => row.language === "zh").length, 0);

  const report = withdrawalRegister(data, area, 200);
  assert.equal(report.total, 2);
  assert.deepEqual(report.counts, { effective: 1, unqualified: 1, stale: 0, contested: 0, unsupported: 0 });
  const enRow = report.rows.find(row => row.locale === "en");
  const zhRow = report.rows.find(row => row.locale === "zh");
  assert.ok(enRow && zhRow);
  assert.equal(enRow?.status, "effective");
  assert.equal(enRow?.effective, true);
  assert.equal(enRow?.code, "effective");
  assert.equal(zhRow?.status, "unqualified");
  assert.equal(zhRow?.code, "unqualified-issuer");
  assert.equal(zhRow?.effective, false);
  assert.match(zhRow?.reason ?? "", /not the independent reviewer/);
  assert.equal(zhRow?.issuer, "writer-b");
  assert.equal(effectiveWithdrawalAt(data, scope("en"))?.code, "effective");
  assert.equal(effectiveWithdrawalAt(data, scope("zh")), null);
  assert.equal(withdrawalFindings(data).length, 2);
});

test("recipients can replay the exact byte positions behind every withdrawal decision", () => {
  const scenario = withdrawalScenario();
  const data = scenario.build(4096);
  const report = withdrawalRegister(data, area, 200);
  const enRow = report.rows.find(row => row.locale === "en")!;
  const proof = enRow.proofs.find(row => row.source === "notices" && row.ordinal === 2)!;
  const expectedFrom = scenario.offsetOf(scenario.noticeBytes, scenario.cast.validEn);
  assert.equal(proof.from, expectedFrom);
  assert.equal(enRow.positions[0]?.offset, expectedFrom);
  assert.equal(scenario.noticeBytes[expectedFrom], 30);
  const raw = consume("notices", [scenario.noticeBytes]);
  const frame = raw.frames.find(row => row.ordinal === 2)!;
  assert.equal(frame.from, proof.from);
  assert.equal(frame.to, proof.to);
  assert.equal(frame.payloadHash, proof.payloadHash);
  assert.deepEqual(frame.value, scenario.cast.validEn);
  const pipe = scenario.noticeBytes.indexOf(124, proof.from);
  assert.equal(hash(scenario.noticeBytes.subarray(pipe + 1, proof.to - 1)), proof.payloadHash);
  assert.equal(verifyPayload(proof, parts(scenario.noticeBytes, 1)).valid, true);
  const zhRow = report.rows.find(row => row.locale === "zh")!;
  const zhProof = zhRow.proofs.find(row => row.ordinal === 3)!;
  assert.equal(verifyPayload(zhProof, parts(scenario.noticeBytes, 7)).valid, true);
});

test("single bytes, split multibyte characters and accumulated small blocks give identical boards and diagnostics", () => {
  const scenario = withdrawalScenario();
  const reference = scenario.build(4096);
  const refBoard = assembleBoard(reference, area, 1, ...window, ["zh", "en"]);
  const refReport = withdrawalRegister(reference, area, 200);
  const refFrames = consume("notices", [scenario.noticeBytes]);
  assert.deepEqual(refFrames.issues, []);

  for (const chunk of [1, 2, 3, 5, 7, 13, 64, 257, 4096, 131_072]) {
    const data = scenario.build(chunk);
    assert.deepEqual(assembleBoard(data, area, 1, ...window, ["zh", "en"]), refBoard, "board at chunk " + chunk);
    assert.deepEqual(withdrawalRegister(data, area, 200), refReport, "register at chunk " + chunk);
    assert.deepEqual(consume("notices", parts(scenario.noticeBytes, chunk)), refFrames, "frames at chunk " + chunk);
  }

  for (let pivot = 0; pivot <= scenario.noticeBytes.length; pivot++) {
    const cut = consume("notices", [
      scenario.noticeBytes.subarray(0, pivot),
      new Uint8Array(0),
      scenario.noticeBytes.subarray(pivot),
    ]);
    assert.deepEqual(cut, refFrames, "pivot " + pivot);
  }

  assert.deepEqual(
    replayRanges(scenario.noticeBytes, "notices", [1, 1, 2, 1, 3]),
    refFrames,
  );
  const first = scenario.noticeBytes.subarray(0, 11);
  const middle = scenario.noticeBytes.subarray(11, scenario.noticeBytes.length - 9);
  const last = scenario.noticeBytes.subarray(scenario.noticeBytes.length - 9);
  assert.deepEqual(consumeBatches("notices", [first, middle, last]), refFrames);
});

test("a truncated withdrawal record cannot retract a language that already has evidence", () => {
  const scenario = withdrawalScenario();
  const fullWithdrawal = encodeFrame(scenario.cast.validEn);
  const truncated = fullWithdrawal.subarray(0, fullWithdrawal.length - 5);
  const broken = Buffer.concat([encodeFrame(scenario.fixture.c2), truncated]);
  const read = consume("notices", parts(broken, 1));
  assert.deepEqual(read.frames.map(frame => frame.value), [scenario.fixture.c2]);
  assert.deepEqual(read.issues.map(issue => [issue.kind, issue.reference]), [["truncated", 2]]);
  assert.equal(read.issues[0]?.offset, encodeFrame(scenario.fixture.c2).length);

  const data = openProgram([
    { id: "route", data: consume("route", parts(scenario.routeBytes, 1)) },
    { id: "editors", data: consume("editors", parts(scenario.captionBytes, 1)) },
    { id: "notices", data: read },
  ]);
  const enBoard = assembleBoard(data, area, 1, ...window, ["en"]);
  assert.deepEqual(enBoard.notices.map(row => row.text), ["Hill walk café"]);
  assert.deepEqual(enBoard.unavailable, []);
  assert.equal(withdrawalRegister(data, area, 200).total, 0);
  assert.ok(inventory(data).notes.some(note => note.source === "notices" && note.kind === "truncated"));

  const malformed = encodeFrame({ ...scenario.cast.validEn, locale: "it" });
  const badData = openProgram([
    { id: "route", data: consume("route", parts(scenario.routeBytes, 4096)) },
    { id: "editors", data: consume("editors", parts(scenario.captionBytes, 4096)) },
    { id: "notices", data: consume("notices", [malformed]) },
  ]);
  const badBoard = assembleBoard(badData, area, 1, ...window, ["en"]);
  assert.equal(badBoard.notices.length, 1);
  assert.ok(inventory(badData).notes.some(note => note.kind === "unknown caption locale"));
});

test("outdated hash copies, contested notices and evidence-less targets stay non-effective", () => {
  const scenario = withdrawalScenario();

  const staleBytes = layout([scenario.cast.staleEnCopy]);
  const staleData = scenario.build(4096, staleBytes);
  const staleReport = withdrawalRegister(staleData, area, 200);
  assert.equal(staleReport.rows[0]?.status, "stale");
  assert.equal(staleReport.rows[0]?.code, "stale-hash");
  assert.equal(staleReport.rows[0]?.effective, false);
  const staleBoard = assembleBoard(staleData, area, 1, ...window, ["en"]);
  assert.deepEqual(staleBoard.notices.map(row => row.text), ["Hill walk café"]);

  const contestedBytes = layout([scenario.cast.contestedEnA, scenario.cast.contestedEnB]);
  const contestedData = scenario.build(4096, contestedBytes);
  const contestedReport = withdrawalRegister(contestedData, area, 200);
  assert.equal(contestedReport.rows[0]?.status, "contested");
  assert.equal(contestedReport.rows[0]?.candidates.length, 2);
  assert.equal(contestedReport.rows[0]?.proofs.length, 2);
  const contestedBoard = assembleBoard(contestedData, area, 1, ...window, ["en"]);
  assert.equal(contestedBoard.notices.length, 1);

  const ghost = { ...scenario.cast.validEn, revision: 99, textHash: null };
  const ghostData = scenario.build(4096, layout([ghost]));
  const ghostReport = withdrawalRegister(ghostData, area, 200);
  assert.equal(ghostReport.rows[0]?.status, "unsupported");
  assert.equal(ghostReport.rows[0]?.code, "without-evidence");
});

test("the independent complete Chinese language keeps publishing and independently verifies", () => {
  const scenario = withdrawalScenario();
  const data = scenario.build(1);
  const zhBoard = assembleBoard(data, area, 1, ...window, ["zh"]);
  assert.equal(zhBoard.notices.length, 1);
  const edition = publishBoard(zhBoard);
  assert.ok(edition);
  assert.deepEqual(verifyBoard(data, edition), { verified: true });
  const bundle = publishBundle(zhBoard, FRAME_BUDGET.batch, "zh");
  assert.equal(bundle.displayable.length, 1);
  assert.equal(bundle.language, "zh");

  const enBoard = assembleBoard(data, area, 1, ...window, ["en"]);
  assert.equal(enBoard.notices.length, 0);
  assert.equal(enBoard.unavailable[0]?.cause, "caption withdrawn");
  assert.equal(publishBoard(enBoard), null);
  const combined = assembleBoard(data, area, 1, ...window, ["zh", "en"]);
  assert.equal(publishBoard(combined), null);
});

test("withdrawal records accept the family's alias vocabulary and keep strict shape errors", () => {
  const scenario = withdrawalScenario();
  const aliased = parseRecord({
    kind: "retraction", area, display: "show", revision: 1, locale: "en",
    reviewer: "editor", reason: scenario.cast.validEn.reason, hash: scenario.cast.validEn.textHash,
  });
  assert.equal(aliased.kind, "withdrawal");
  assert.equal(aliased.author, "editor");
  assert.equal(aliased.textHash, scenario.cast.validEn.textHash);
  assert.throws(() => parseRecord({ ...scenario.cast.validEn, unexpected: true }), /unexpected record shape/);
  assert.throws(() => parseRecord({ ...scenario.cast.validEn, locale: "fr" }), /unknown caption locale/);
});

test("delivery batches respect the 8 MiB installment budget", () => {
  assert.throws(() => consumeBatches("notices", [Buffer.alloc(FRAME_BUDGET.batch + 1)]), /8 MiB/);
  assert.throws(() => consumeBatches("notices", []), /at least one/);
  const scenario = withdrawalScenario();
  const batches = [scenario.noticeBytes.subarray(0, 37), scenario.noticeBytes.subarray(37)];
  assert.deepEqual(consumeBatches("notices", batches), consume("notices", [scenario.noticeBytes]));
});

test("CLI traces withdrawals through chunked files and releases the surviving language", async t => {
  const scenario = withdrawalScenario();
  const root = await mkdtemp(join(tmpdir(), "route-withdrawal-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const routePath = join(root, "route");
  const captionPath = join(root, "captions");
  const noticePath = join(root, "notices");
  const receipt = join(root, "zh-release.json");
  await writeFile(routePath, scenario.routeBytes);
  await writeFile(captionPath, scenario.captionBytes);
  await writeFile(noticePath, scenario.noticeBytes);
  const paths = ["route=" + routePath, "editors=" + captionPath, "notices=" + noticePath];

  const report = (await command(["withdrawals", "1", area, "50", ...paths])) as WithdrawalRegisterReport;
  assert.equal(report.total, 2);
  assert.equal(report.effective, 1);
  assert.equal(report.rows.find(row => row.locale === "en")?.status, "effective");
  const aliasReport = (await command(["withdrawal", "2", area, "200", ...paths])) as WithdrawalRegisterReport;
  assert.equal(aliasReport.total, 2);
  await assert.rejects(command(["withdrawals", "1", area, "0", ...paths]), /invalid|cap/);

  const view = await command(["board", "1", area, "1", "10", "120", "zh,en", ...paths]) as {
    notices: Array<{ requested: string; text: string }>;
    unavailable: Array<{ language: string; cause: string }>;
  };
  assert.deepEqual(view.notices.map(row => row.requested), ["zh"]);
  assert.equal(view.unavailable[0]?.language, "en");
  assert.equal(view.unavailable[0]?.cause, "caption withdrawn");

  const explained = await command(["explain", "1", area, "1", "10", "120", "show", "en", ...paths]) as {
    found: boolean; publicText: string | null; reasons: string[];
  };
  assert.equal(explained.found, true);
  assert.equal(explained.publicText, null);
  assert.match(explained.reasons[0] ?? "", /withdrawn/);

  const saved = await command(["save", "1", area, "1", "10", "120", "zh", receipt, ...paths]) as {
    saved: boolean; edition: { notices: Array<{ requested: string }> };
  };
  assert.equal(saved.saved, true);
  assert.equal(saved.edition.notices.length, 1);
  assert.equal(saved.edition.notices[0]?.requested, "zh");
  assert.deepEqual(await command(["verify", "4096", receipt, ...paths]), { verified: true });
  assert.deepEqual(JSON.parse(await readFile(receipt, "utf-8")).notices.map((row: { requested: string }) => row.requested), ["zh"]);

  const bundle = await command(["bundle", "1", area, "1", "10", "120", "zh", "8192000", ...paths]) as {
    bundle: { displayable: unknown[] }; byteDigest: string;
  };
  assert.equal(bundle.bundle.displayable.length, 1);
  assert.match(bundle.byteDigest, /^[a-f0-9]{64}$/);
});
