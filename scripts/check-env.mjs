#!/usr/bin/env node
import { execSync } from "node:child_process";

const tools = [
  { cmd: "node --version", name: "node", required: true, hint: "Install Node.js 20+ via nvm or https://nodejs.org" },
  {
    cmd: "docker --version",
    name: "docker",
    required: true,
    hint: "Install Docker Engine / Docker Desktop, then run: npm run infra:up",
  },
  {
    cmd: "k6 version",
    name: "k6",
    required: false,
    neededFor: "120-VU multi-scenario Grafana k6 load testing against real Postgres 16 + Redis 7",
    hint: "curl -fsSL https://dl.k6.io/key.gpg | sudo gpg --dearmor -o /usr/share/keyrings/k6-archive-keyring.gpg && echo 'deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main' | sudo tee /etc/apt/sources.list.d/k6.list && sudo apt-get update && sudo apt-get install -y k6",
  },
  {
    cmd: "kubectl version --client=true",
    name: "kubectl",
    required: false,
    neededFor: "Deploying & scaling pods on K3s / k3d Kubernetes",
    hint: "See docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md",
  },
  {
    cmd: "k3d version",
    name: "k3d",
    required: false,
    neededFor: "Option A (Recommended laptop K3s cluster inside Docker)",
    hint: "curl -s https://raw.githubusercontent.com/k3d-io/k3d/main/install.sh | bash",
  },
  {
    cmd: "k3s --version",
    name: "k3s",
    required: false,
    neededFor: "Option B (Bare-metal Linux K3s Kubernetes)",
    hint: "curl -sfL https://get.k3s.io | sh -s - --write-kubeconfig-mode 644",
  },
];

console.log("\n=== System Design v3.0 Real-DB Flight Simulator — PC Environment Check ===\n");
for (const t of tools) {
  try {
    const out = execSync(t.cmd, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim().split("\n")[0];
    console.log(`  [OK]      ${t.name.padEnd(10)} -> ${out}`);
  } catch {
    const tag = t.required ? "[REQUIRED/MISSING]" : "[OPTIONAL/MISSING]";
    console.log(`  ${tag} ${t.name.padEnd(10)} -> ${t.neededFor || "Required runtime"}`);
    console.log(`                     Install: ${t.hint}\n`);
  }
}

try {
  const running = execSync("docker ps --format '{{.Names}}'", { stdio: ["ignore", "pipe", "ignore"] }).toString();
  const pgUp = running.includes("sd-labs-postgres");
  const redisUp = running.includes("sd-labs-redis");
  console.log(`\n  [INFRA]   Postgres 16 (:5434): ${pgUp ? "RUNNING" : "STOPPED"} | Redis 7 (:6384): ${redisUp ? "RUNNING" : "STOPPED"}`);
  if (!pgUp || !redisUp) {
    console.log("            Start real databases with: npm run infra:up");
  }
} catch {
  // ignore if docker daemon unavailable
}
console.log("\nFull setup & K3s guide: docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md\n");
