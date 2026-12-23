# Local PC Setup Guide: Node.js, Grafana `k6`, Docker & `K3s` Kubernetes

You can start learning **immediately** with **only Node.js 20+** (`npm run coach`, `npm test`, and `npm start` require zero extra tools or npm dependencies!).

When you are ready to practice **real `k6` load testing** and **Kubernetes (`K3s` / `k3d`) pod scaling & chaos drills**, run `npm run env:check` (or ask your AI agent to check for you — always review `sudo` commands before running them on your machine).

---

## 1. Check What Your PC Already Has

```bash
npm run env:check
```

---

## 2. Install Grafana `k6` (For Real Load Testing)

### Ubuntu / Debian / Linux Mint
```bash
curl -fsSL https://dl.k6.io/key.gpg | sudo gpg --dearmor -o /usr/share/keyrings/k6-archive-keyring.gpg
echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" \
  | sudo tee /etc/apt/sources.list.d/k6.list
sudo apt-get update && sudo apt-get install -y k6
```

### macOS
```bash
brew install k6
```

### Windows
```powershell
winget install k6 --source winget
```

Verify:
```bash
k6 version
npm run bench:k6
```

---

## 3. Install `K3s` Kubernetes Locally (Two Safe Ways)

### Option A (Recommended for Laptops — `k3d`: Real Multi-Node `K3s` Inside Docker)
Runs a real 3-node `K3s` cluster inside Docker containers (works on Linux, macOS, and Windows WSL2 without modifying host `systemd` services, exposes `NodePort 30430` cleanly on `localhost:4300`, and deletes cleanly in 1 command):

```bash
# 1. Install kubectl (if missing)
curl -LO "https://dl.k8s.io/release/$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/amd64/kubectl"
sudo install -o root -g root -m 0755 kubectl /usr/local/bin/kubectl && rm kubectl

# 2. Install k3d (official K3s-in-Docker wrapper)
curl -s https://raw.githubusercontent.com/k3d-io/k3d/main/install.sh | bash

# 3. Create a 3-node K3s cluster (1 control-plane + 2 worker nodes) mapping localhost:4300 -> NodePort 30430
k3d cluster create system-design-lab --agents 2 -p "4300:30430@agent:0"

# 4. Build this repo's non-root container & import into K3s
docker build -t system-design-k6-labs:local .
k3d image import system-design-k6-labs:local -c system-design-lab
```

### Option B (Native Linux `K3s` — Bare-Metal / Linux VPS Style)
Installs lightweight native `K3s` directly on Ubuntu/Debian/Mint (`~512MB–1GB` RAM, exposing `NodePort` `http://127.0.0.1:30430`):

```bash
# Install native K3s with readable kubeconfig for your user
curl -sfL https://get.k3s.io | sh -s - --write-kubeconfig-mode 644
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml

# Verify node is Ready
kubectl get nodes

# Build & import local image into K3s containerd
docker build -t system-design-k6-labs:local .
docker save system-design-k6-labs:local | sudo k3s ctr images import -
```

*(To cleanly stop or uninstall native K3s later when not practicing: `/usr/local/bin/k3s-uninstall.sh`.)*

---

## 4. Hands-On Kubernetes Practice Drills (Deploy, Scale & Break Under Load!)

Once either `k3d` (Option A on `:4300`) or native `K3s` (Option B on `:30430`) is running:

```bash
# 1. Deploy 3 non-root replicas with CPU/memory limits & readiness probes
# (Stop local `npm start` first if port 4300 is already in use on your host)
kubectl apply -f k8s/lab-deployment.yaml
kubectl rollout status deployment/system-design-labs

# 2. Verify the Kubernetes Service responds through NodePort
#    - k3d Option A:   http://127.0.0.1:4300/healthz
#    - Native K3s (B): http://127.0.0.1:30430/healthz
curl -s http://127.0.0.1:4300/healthz

# 3. CHAOS DRILL: Kill EXACTLY ONE running pod & watch Kubernetes self-heal via readinessProbe!
ONE_POD=$(kubectl get pod -l app=system-design-labs --field-selector=status.phase=Running -o name | head -n 1)
echo "Deleting single pod: $ONE_POD"
kubectl delete "$ONE_POD"
kubectl get pods

# 4. Run the stateful 7-lab k6 verification against 1 replica, then observe multi-pod state split!
kubectl scale deployment/system-design-labs --replicas=1
kubectl rollout status deployment/system-design-labs
BASE_URL=http://127.0.0.1:4300 k6 run k6/load-test-all-labs.js

# 5. Scale horizontally to 5 stateless pods
kubectl scale deployment/system-design-labs --replicas=5
kubectl get pods

# 6. Clean up when finished
kubectl delete -f k8s/lab-deployment.yaml
# (If using k3d): k3d cluster delete system-design-lab
```

### Bonus Architecture Lesson: Why Step 4 Scales to `replicas=1` Before `replicas=5`
Because this repository uses **zero external daemons** on Day 1 so beginners can start in 60 seconds, each Node.js pod keeps its simulated database/cache inside its own process memory (`JS Map`).
- With `replicas=1` (or `npm run bench:k6`), `100%` of traffic hits the same in-memory ledger and all 7 stateful `k6` invariants pass (`0` overspend, `150 -> 1` Singleflight, `100%` chat delivery).
- When you scale to `replicas=3` or `replicas=5` and re-run `k6`, Kubernetes round-robins requests across 5 isolated pod memories — giving you a **live hands-on proof of Lab 06's core lesson**: horizontal stateless pods **must** share an external PostgreSQL / Redis backplane in production!
