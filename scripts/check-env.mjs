import { spawnSync } from "node:child_process";

const K6_LINUX_INSTALL =
  "curl -fsSL https://dl.k6.io/key.gpg | sudo gpg --dearmor -o /usr/share/keyrings/k6-archive-keyring.gpg && echo 'deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main' | sudo tee /etc/apt/sources.list.d/k6.list && sudo apt-get update && sudo apt-get install -y k6";

const tools = [
  {
    name: "node",
    args: ["--version"],
    requiredFor: "All 7 core simulations, CLI coach & browser simulator (REQUIRED)",
    installHint: "https://nodejs.org (or: nvm install 22)",
  },
  {
    name: "k6",
    args: ["version"],
    requiredFor: "Running real 135-VU load benchmarks (npm run bench:k6)",
    installHint: `Linux (apt): ${K6_LINUX_INSTALL}  |  macOS: brew install k6`,
  },
  {
    name: "docker",
    args: ["--version"],
    requiredFor: "Prometheus/Grafana observability stack & k3d laptop Kubernetes clusters",
    installHint: "Linux: curl -fsSL https://get.docker.com | sh  |  macOS/Windows: Docker Desktop",
  },
  {
    name: "kubectl",
    args: ["version", "--client"],
    requiredFor: "Interacting with local K3s / k3d Kubernetes clusters",
    installHint:
      "Linux: curl -LO \"https://dl.k8s.io/release/$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/amd64/kubectl\" && sudo install -o root -g root -m 0755 kubectl /usr/local/bin/kubectl  |  macOS: brew install kubectl",
  },
  {
    name: "k3d",
    args: ["version"],
    requiredFor: "Option A (Recommended for laptops): 3-node K3s cluster inside Docker",
    installHint: "curl -s https://raw.githubusercontent.com/k3d-io/k3d/main/install.sh | bash",
  },
  {
    name: "k3s",
    args: ["--version"],
    requiredFor: "Option B (Native Linux VPS/host): bare-metal K3s Kubernetes",
    installHint: "curl -sfL https://get.k3s.io | sh -s - --write-kubeconfig-mode 644",
  },
];

console.log("\n=== System Design Flight Simulator — PC Environment Check ===\n");

for (const tool of tools) {
  const res = spawnSync(tool.name, tool.args, { encoding: "utf8" });
  const installed = res.status === 0;
  const firstLine = ((res.stdout || res.stderr || "").split("\n")[0] || "").trim();
  if (installed) {
    console.log(`  [OK]      ${tool.name.padEnd(10)} -> ${firstLine}`);
  } else {
    console.log(`  [OPTIONAL/MISSING] ${tool.name.padEnd(8)} -> Needed for: ${tool.requiredFor}`);
    console.log(`                     Install: ${tool.installHint}\n`);
  }
}

console.log("Full step-by-step K3s / k3d / k6 setup guide: docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md\n");
