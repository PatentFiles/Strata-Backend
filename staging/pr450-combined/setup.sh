#!/usr/bin/env bash
set -euo pipefail
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$GITHUB_REPOSITORY" = PatentFiles/Strata-Backend
tools="$(cd "$1" && pwd)"
repo="$(pwd -P)"
test "$(git rev-parse HEAD)" = e1be91ad26046e6320d8d6050fe5f1db402aaf7f
base="$(mktemp -d /tmp/strata-450-hosted.XXXXXX)"
umask 077
mkdir "$base/audit" "$base/public" "$base/control"
for f in fixture-pod-boot.mjs kind_boot_db_relay.mjs kind_transport_v2.mjs kind_runtime_identity.mjs; do
  install -m 0600 "$tools/$f" "$base/public/$f"
done
install -m 0700 "$(command -v node)" "$base/public/node"
ns="pr450-proof-$(openssl rand -hex 8)"
name="strata-pr450-$(printf '%08x' "$GITHUB_RUN_ID")"
export KUBECONFIG="$base/kubeconfig"
cat > "$base/policy.yaml" <<POLICY
apiVersion: audit.k8s.io/v1
kind: Policy
omitStages: [RequestReceived]
rules:
- level: RequestResponse
  verbs: [patch]
  namespaces: [$ns]
  resources:
  - group: apps
    resources: [deployments]
- level: None
POLICY
cat > "$base/cluster.yaml" <<KIND
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
- role: control-plane
  extraMounts:
  - hostPath: $base/policy.yaml
    containerPath: /etc/kubernetes/audit-policy.yaml
    readOnly: true
  - hostPath: $base/audit
    containerPath: /var/log/strata-audit
  - hostPath: $base/public
    containerPath: /strata-probe/public
    readOnly: true
  - hostPath: $base/control
    containerPath: /strata-probe/control
    readOnly: true
  - hostPath: $repo
    containerPath: /strata-repo
    readOnly: true
  kubeadmConfigPatches:
  - |
    kind: ClusterConfiguration
    apiServer:
      extraArgs:
      - name: audit-policy-file
        value: /etc/kubernetes/audit-policy.yaml
      - name: audit-log-path
        value: /var/log/strata-audit/apiserver.jsonl
      extraVolumes:
      - name: audit-policy
        hostPath: /etc/kubernetes/audit-policy.yaml
        mountPath: /etc/kubernetes/audit-policy.yaml
        readOnly: true
        pathType: File
      - name: audit-log
        hostPath: /var/log/strata-audit
        mountPath: /var/log/strata-audit
        readOnly: false
        pathType: Directory
KIND
cleanup() { kind delete cluster --name "$name" >/dev/null 2>&1 || true; rm -rf "$base"; }
trap cleanup EXIT
kind create cluster --name "$name" --config "$base/cluster.yaml" --wait 120s
n="$name-control-plane"
iid="$(docker inspect --format '{{.Image}}' "$n")"
image=pr450-witness-inert:fixture
docker tag "$iid" "$image"
kind load docker-image --name "$name" "$image"
k() { kubectl --context "kind-$name" --request-timeout=10s -n "$ns" "$@"; }
k create namespace "$ns"
k create namespace pr450-witness
kubectl --context "kind-$name" -n pr450-witness create serviceaccount fixture-operator
k create role fixture-patch --verb=patch --resource=deployments.apps --resource-name=held-fixture
k create rolebinding fixture-patch --role=fixture-patch --serviceaccount="pr450-witness:fixture-operator"
cat <<POLICY | k apply -f -
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: deny}
spec: {podSelector: {}, policyTypes: [Ingress, Egress], ingress: [], egress: []}
POLICY
# Isolated runner guard: the whole node network may communicate with the host for the
# API and shared Unix sockets, but Docker forwarding to any external network is denied.
bridge="$(docker network inspect kind --format '{{.Id}}')"
[[ "$bridge" =~ ^[0-9a-f]{64}$ ]]
bridge="br-${bridge:0:12}"
test -d "/sys/class/net/$bridge"
for fw in iptables ip6tables; do
  sudo "$fw" -I FORWARD 1 -i "$bridge" ! -o "$bridge" -j DROP
  sudo "$fw" -I INPUT 1 -i "$bridge" -m conntrack --ctstate NEW -j DROP
  sudo "$fw" -C FORWARD -i "$bridge" ! -o "$bridge" -j DROP
  sudo "$fw" -C INPUT -i "$bridge" -m conntrack --ctstate NEW -j DROP
done
read_cfg() { kubectl --context "kind-$name" config view --raw --flatten --minify -o json; }
api="$(read_cfg | jq -er '.clusters[0].cluster.server')"
[[ "$api" =~ ^https://127\.0\.0\.1:[0-9]+$ ]]
read_cfg | jq -er '.clusters[0].cluster["certificate-authority-data"]' | base64 -d > "$base/ca.pem"
token="$(kubectl --context "kind-$name" -n pr450-witness create token fixture-operator --duration=10m)"
printf 'header = "Authorization: Bearer %s"\n' "$token" > "$base/operator.conf"
unset token
jq -n --arg name "$name" --arg namespace "$ns" --arg work "$base" --arg kubeconfig "$KUBECONFIG" \
  --arg operatorConfig "$base/operator.conf" --arg caFile "$base/ca.pem" --arg kubeServer "$api" \
  --arg image "$image" --argjson uid "$(id -u)" --argjson gid "$(id -g)" \
  '{ $name, $namespace, $work, $kubeconfig, $operatorConfig, $caFile, $kubeServer, $image, $uid, $gid }' > "$base/config.json"
cd "$repo"
mkdir "$base/scratch"
env -i HOME="$HOME" PATH="$PATH" TMPDIR="$base/scratch" TZ=UTC \
  FIXTURE_REHEARSAL_AUTH=HOSTED_KIND_ORDERS_DISABLED_V1 FIXTURE_REHEARSAL_CFG="$base/config.json" \
  FIXTURE_HOSTED_MODULE_URL="file://$tools/host-fixture.mjs" \
  bash artifacts/api-server/scripts/run-held-transfer-recovery-matrix.sh "$FIXTURE_FEE_MODE" bootstrap-crash-after-commit
