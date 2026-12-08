import {join} from "node:path";

export function signedFixtureFence(root,url) {
  return `// The signed lifecycle test bundle is usable only in this runner's child,
// with the original loopback-only socket fence and the exact disposable DB.
const fencedConnect = net.Socket.prototype.connect;
module.exports.assertSignedFixture = () => {
  if (process.argv[1] !== ${JSON.stringify(join(root,"acceptance.cjs"))} ||
      process.env.DATABASE_URL !== ${JSON.stringify(url)} ||
      process.env.V13_DISPOSABLE_DATABASE_URL !== process.env.DATABASE_URL ||
      net.Socket.prototype.connect !== fencedConnect)
    throw Error("signed_fixture_outside_disposable_runner");
};
module.exports.assertPaperFixture = () => {
  const restricted = new URL(${JSON.stringify(url)});
  restricted.username = "strata_paper_test";
  if (process.argv[1] !== ${JSON.stringify(join(root,"paper-fixture.cjs"))} ||
      process.env.DATABASE_URL || net.Socket.prototype.connect !== fencedConnect ||
      ![${JSON.stringify(url)},restricted.href].includes(process.env.STRATA_PAPER_DATABASE_URL))
    throw Error("paper_fixture_outside_disposable_runner");
};
`;
}
