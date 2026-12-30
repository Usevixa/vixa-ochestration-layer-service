// node tests/chainNames.unit.mjs
import { chainLabel } from "../src/utils/chainNames.js";

const cases = [
  ["TRX", "TRON"],
  ["trc20", "TRON"],
  ["TRC-20", "TRON"],
  ["ETH", "Ethereum"],
  ["BSC", "BNB Smart Chain"],
  ["bep_20", "BNB Smart Chain"],
  ["SOL", "Solana"],
  ["MATIC", "Polygon"],
  ["ARBI", "Arbitrum One"],
  ["BTC", "Bitcoin"],
  ["NEWCHAIN", "NEWCHAIN"], // unknown → raw code
  ["  ton ", "TON"],
  [undefined, ""],
];

let failed = 0;
for (const [input, want] of cases) {
  const got = chainLabel(input);
  const ok = got === want && got.length <= 30;
  if (!ok) failed++;
  console.log(`${ok ? "✅" : "❌"} ${JSON.stringify(input)} → ${JSON.stringify(got)}${ok ? "" : `  EXPECTED ${JSON.stringify(want)}`}`);
}
console.log(`\n${cases.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
