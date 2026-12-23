import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLabServer } from "../src/server.mjs";

const writeRepoEvidence = process.argv.includes("--write-evidence");
const { server } = createLabServer();

server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`Started ephemeral 7-lab server on ${baseUrl} — launching 135-VU k6 multi-scenario load test...`);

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
    const allResp = await fetch(`${baseUrl}/api/all-snapshots`);
    const allSnapshots = await allResp.json();

    server.close();

    const combinedOutput = [
      stdout,
      stderr,
      "=== POST-BENCHMARK 7-LAB INVARIANT SNAPSHOT ===",
      JSON.stringify(allSnapshots, null, 2),
    ]
      .filter(Boolean)
      .join("\n");

    console.log(combinedOutput);

    // Save transient run log to OS temp directory by default so learner `git status` stays clean
    const tmpOut = path.join(os.tmpdir(), "k6-benchmark-summary.txt");
    fs.writeFileSync(tmpOut, combinedOutput, "utf8");

    if (writeRepoEvidence) {
      const evidenceDir = path.resolve("evidence");
      fs.mkdirSync(evidenceDir, { recursive: true });
      fs.writeFileSync(path.join(evidenceDir, "k6-benchmark-summary.txt"), combinedOutput, "utf8");
    }

    process.exit(code ?? 1);
  });
});
