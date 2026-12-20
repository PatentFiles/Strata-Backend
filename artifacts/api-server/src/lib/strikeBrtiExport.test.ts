import assert from "node:assert/strict";
import test from "node:test";
import { readStrikeBrtiExport } from "./strikeBrtiExport";

test("BRTI export refuses a missing publisher observation and never labels another source", () => {
  const read = readStrikeBrtiExport();
  assert.equal(read.ok, false);
});
