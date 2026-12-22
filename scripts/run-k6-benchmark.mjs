import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createLabServer } from "../src/server.mjs";

const { server } = createLabServer();

server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`Started ephemeral lab server on ${baseUrl} — launching k6 multi-scenario load test...`);

  const child = spawn("k6", ["run", "--no-color", "k6/load-test-all-labs.js"], {
    env: { ...process.env, BASE_URL: baseUrl },
  });

  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => {
    stdout += d.toString("utf8");
  });
  child.stderr.on("data", (d) => {
    stderr += d.toString("utf8");
  });

  child.on("close", async (code) => {
    const snapResp = await fetch(`${baseUrl}/lab01/snapshot`);
    const snap = await snapResp.json();
    const shortenerResp = await fetch(`${baseUrl}/lab02/stats`);
    const shortenerStats = await shortenerResp.json();

    server.close();

    const combinedOutput = [
      stdout,
      stderr,
      "=== POST-BENCHMARK INVARIANT SNAPSHOT ===",
      JSON.stringify({ x402Ledger: snap, urlShortener: shortenerStats }, null, 2),
    ]
      .filter(Boolean)
      .join("\n");

    console.log(combinedOutput);

    const evidenceDir = path.resolve("evidence");
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.writeFileSync(path.join(evidenceDir, "k6-benchmark-summary.txt"), combinedOutput, "utf8");

    process.exit(code ?? 1);
  });
});
