import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLabServer } from "../src/server.mjs";

const writeEvidence = process.argv.includes("--write-evidence");
const PORT = Number(process.env.BENCH_PORT || 4399);

function runK6Async(baseUrl) {
  return new Promise((resolve) => {
    const child = spawn("k6", ["run", "--no-color", "k6/load-test-all-labs.js"], {
      env: { ...process.env, BASE_URL: baseUrl },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      const s = d.toString();
      stdout += s;
      process.stdout.write(s);
    });
    child.stderr.on("data", (d) => {
      const s = d.toString();
      stderr += s;
      process.stderr.write(s);
    });
    child.on("close", (code) => resolve({ status: code ?? 1, output: stdout + stderr }));
  });
}

const { server, infra } = await createLabServer({ podId: "pod-a" });
await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));

const baseUrl = `http://127.0.0.1:${PORT}`;
console.log(`Running 120-VU k6 Load Benchmark against REAL Postgres 16 + Redis 7 on ${baseUrl} ...`);

const result = await runK6Async(baseUrl);
const snapRes = await fetch(`${baseUrl}/api/all-snapshots`);
const snapJson = await snapRes.json();

const outPath = writeEvidence
  ? path.resolve("evidence/k6-benchmark-summary.txt")
  : path.join(os.tmpdir(), "sd-labs-v3-k6-summary.txt");

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(
  outPath,
  `${result.output}\n=== POST-BENCHMARK REAL POSTGRES 16 + REDIS 7 SNAPSHOT ===\n${JSON.stringify(snapJson, null, 2)}\n`,
  "utf8"
);

await new Promise((resolve) => server.close(resolve));
await infra.closeAll();

if (result.status !== 0) {
  process.exit(result.status);
}
console.log(`\nReal-DB 7-Lab k6 benchmark PASSED (summary saved to ${outPath}).`);
