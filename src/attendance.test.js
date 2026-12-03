import test from "node:test";
import assert from "node:assert/strict";
import {
  isAttendanceCoolingDown,
  normalizeUid,
  toCsvCell,
} from "./attendance.js";

test("normalizes RFID UIDs by removing separators and uppercasing", () => {
  assert.equal(normalizeUid("a1 ed:4f-1b"), "A1ED4F1B");
  assert.equal(normalizeUid("04.A2:B1-9C"), "04A2B19C");
  assert.equal(normalizeUid(undefined), "");
});

test("quotes CSV values and prevents spreadsheet formula execution", () => {
  assert.equal(toCsvCell('Siti "Maya"'), '"Siti ""Maya"""');
  assert.equal(toCsvCell("=1+1"), '"\'=1+1"');
});

test("face attendance cooldown expires after its deadline", () => {
  const cooldowns = new Map([["12345", 30_000]]);
  assert.equal(isAttendanceCoolingDown("12345", cooldowns, 29_999), true);
  assert.equal(isAttendanceCoolingDown("12345", cooldowns, 30_000), false);
  assert.equal(isAttendanceCoolingDown("67890", cooldowns, 29_999), false);
});
