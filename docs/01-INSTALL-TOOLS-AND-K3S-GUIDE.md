# Local PC Setup Guide: Node.js, Grafana `k6`, Docker & `K3s` Kubernetes

You can start learning **immediately** with **only Node.js 20+** (`npm run coach`, `npm test`, `npm start` require zero extra tools!).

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
sudo gpg -k
sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg \
  --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" \
  | sudo tee /etc/apt/sources.list.d/k6.list
sudo apt-get update && sudo apt-get install -y k6
```

### macOS
```bash
brew install k6
```

Verify:
```bash
k6 version
npm run bench:k6
```

---

## 3. Install `K3s` Kubernetes Locally (Two Safe Ways)

### Option A (Recommended for Laptops — `k3d`: Real Multi-Node `K3s` Inside Docker)
Runs a real 3-node `K3s` cluster inside Docker containers (works on Linux, macOS, and Windows WSL2 without modifying host systemd services, and deletes cleanly in 1 command):

```bash
# 1. Install kubectl (if missing)
curl -LO "https://dl.k8s.io/release/$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/amd64/kubectl"
sudo install -o root -g root -m 0755 kubectl /usr/local/bin/kubectl && rm kubectl

# 2. Install k3d (official K3s-in-Docker wrapper)
curl -s https://raw.githubusercontent.com/k3d-io/k3d/main/install.sh | bash

# 3. Create a 3-node K3s cluster (1 control-plane + 2 worker nodes)
k3d cluster create system-design-lab --agents 2

# 4. Build this repo's non-root container & import into K3s
docker build -t system-design-k6-labs:local .
k3d image import system-design-k6-labs:local -c system-design-lab
```

### Option B (Native Linux `K3s` — Bare-Metal / Linux VPS Style)
Installs lightweight native `K3s` directly on Ubuntu/Debian/Mint (`~512MB–1GB` RAM):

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

## 4. Hands-On Kubernetes Practice Drills (Deploy, Scale & Break Under `k6` Load!)

Once either `k3d` (Option A) or native `K3s` (Option B) is running:

```bash
# 1. Deploy 3 non-root replicas with CPU/memory limits & readiness probes
kubectl apply -f k8s/lab-deployment.yaml
kubectl get pods -w

# 2. Forward port 4300 locally
kubectl port-forward svc/system-design-labs 4300:4300 &

# 3. Run k6 load against the Kubernetes service!
BASE_URL=http://127.0.0.1:4300 k6 run k6/load-test-all-labs.js

# 4. CHAOS DRILL: Kill 1 pod mid-traffic & watch Kubernetes self-heal via readinessProbe!
kubectl delete pod -l app=system-design-labs --field-selector=status.phase=Running | head -n 1
kubectl get pods

# 5. Scale horizontally to 5 stateless waiters
kubectl scale deployment/system-design-labs --replicas=5

# 6. Clean up when finished
kubectl delete -f k8s/lab-deployment.yaml
# (If using k3d): k3d cluster delete system-design-lab
```
