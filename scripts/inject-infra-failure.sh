#!/usr/bin/env bash
# inject-infra-failure.sh — apply a Kubernetes-level failure scenario into the
# otel-demo namespace and record the change in New Relic Change Tracking.
#
# These are pod-level / kubelet-level failures (OOMKilled, CrashLoopBackOff,
# ImagePullBackOff, Pending, probe failures, eviction). They are deliberately
# distinct from feature-flag scenarios (toggle-scenario.sh) which produce
# *application* errors via flagd. Use these to exercise NR's k8s alerting
# (pod restart, container waiting reason, k8s event stream).
#
# Usage:
#   ./scripts/inject-infra-failure.sh <scenario> [--env staging|production] [--entity-guid <guid>]
#   ./scripts/inject-infra-failure.sh cleanup [--env staging|production]
#   ./scripts/inject-infra-failure.sh list
#
# Scenarios:
#   oom-killed                Container OOMKilled by exceeding memory limit
#   crashloop-backoff         Container exits 1 → CrashLoopBackOff
#   image-pull-backoff        Nonexistent image → ImagePullBackOff
#   pending-resources         Unschedulable resource request → Pending
#   probe-failure             Liveness/readiness probes always fail
#   evicted                   Ephemeral-storage limit exceeded → Evicted
#   unhealthy-daemonset       DaemonSet pods fail liveness probe on every node
#   unhealthy-hpa             HPA targets a Deployment with no resource requests
#   resource-quota-exhausted  Scoped ResourceQuota → ReplicaSet FailedCreate
#   unhealthy-statefulset     PVC references missing StorageClass → pod-0 Pending
#   cleanup                   Delete every resource with the infra-failure-scenario label
#   list                      Print the scenario catalogue and exit
#
# Required env vars (only when recording NR Change Tracking):
#   NEW_RELIC_API_KEY    NR User API key
#
# Optional env vars:
#   NR_ENTITY_GUID       NR entity GUID for change tracking (skipped if unset)
#   NR_ENV               Environment label, default 'staging'
#   KUBECONFIG           path to kubeconfig (uses default if unset)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
CDK_DIR="$REPO_ROOT/cdk"
SCENARIO_DIR="$REPO_ROOT/k8s/infra-failures/scenarios"
NAMESPACE="otel-demo"
LABEL_KEY="infra-failure-scenario"

# entitySearch query that maps infra-failure resources to their NR entities.
# `%` is treated as an explicit wildcard by NerdGraph LIKE matching.
INFRA_TYPES="'INFRA-KUBERNETES_POD','INFRA-CONTAINER','INFRA-KUBERNETES_DAEMONSET'"

VALID_SCENARIOS=(
  oom-killed
  crashloop-backoff
  image-pull-backoff
  pending-resources
  probe-failure
  evicted
  unhealthy-daemonset
  unhealthy-hpa
  resource-quota-exhausted
  unhealthy-statefulset
)

SCENARIO="${1:-}"
ENVIRONMENT="${NR_ENV:-staging}"
ENTITY_GUID="${NR_ENTITY_GUID:-}"

shift || true  # consume positional arg

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env)          ENVIRONMENT="$2"; shift 2 ;;
    --entity-guid)  ENTITY_GUID="$2"; shift 2 ;;
    --namespace)    NAMESPACE="$2";   shift 2 ;;
    -h|--help)
      sed -n '2,40p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "Unknown flag: $1" >&2; exit 1 ;;
  esac
done

print_catalogue() {
  echo "Available scenarios:"
  for s in "${VALID_SCENARIOS[@]}"; do
    desc=$(grep -m1 '^# What it does:' "$SCENARIO_DIR/$s.yaml" 2>/dev/null || true)
    next=$(grep -m1 -A1 '^# What it does:' "$SCENARIO_DIR/$s.yaml" 2>/dev/null | tail -1 | sed 's/^# *//')
    printf "  %-22s %s\n" "$s" "${next:-(see scenarios/$s.yaml)}"
  done
  echo "  cleanup                Delete every resource with label $LABEL_KEY"
}

if [[ -z "$SCENARIO" ]]; then
  echo "ERROR: scenario argument is required" >&2
  print_catalogue
  exit 1
fi

if [[ "$SCENARIO" == "list" ]]; then
  print_catalogue
  exit 0
fi

if [[ "$SCENARIO" == "cleanup" ]]; then
  echo "==> Deleting namespaced infra-failure resources in '$NAMESPACE'"
  # Order matters: tear down workload controllers (which would otherwise
  # recreate their pods) before the pods/PVCs they own.
  kubectl delete \
    statefulset,daemonset,deployment,horizontalpodautoscaler,replicaset,pod,persistentvolumeclaim,resourcequota \
    -n "$NAMESPACE" \
    -l "$LABEL_KEY" \
    --ignore-not-found=true \
    --wait=false

  echo "==> Deleting cluster-scoped infra-failure resources"
  # PriorityClass is cluster-scoped — `-n $NAMESPACE` would silently match
  # nothing, so it has to be deleted on its own.
  kubectl delete priorityclass \
    -l "$LABEL_KEY" \
    --ignore-not-found=true \
    --wait=false

  if [[ -n "$ENTITY_GUID" ]] && [[ -n "${NEW_RELIC_API_KEY:-}" ]]; then
    CLUSTER=$(jq -r ".context.${ENVIRONMENT}.clusterName // empty" "$CDK_DIR/cdk.json")
    echo ""
    echo "==> Recording NR Change Tracking event (Operational/Other)..."
    "$SCRIPT_DIR/nr-change-tracking.sh" \
      --category     operational                            \
      --type         OTHER                                  \
      --entity-guid  "$ENTITY_GUID"                         \
      --env          "$ENVIRONMENT"                         \
      --description  "Infra-failure scenarios cleared on ${ENVIRONMENT}" \
      --short-description "infra-failure cleanup"           \
      --group-id     "eks-otel-nr-${ENVIRONMENT}-infra-failures" \
      --custom       "scenario=cleanup"                     \
      --custom       "namespace=${NAMESPACE}"               \
      --custom       "cluster_name=${CLUSTER}"
  fi

  echo ""
  echo "==> Done. Run kubectl get pods -n $NAMESPACE -l $LABEL_KEY to verify."
  exit 0
fi

# Validate scenario
if ! printf '%s\n' "${VALID_SCENARIOS[@]}" | grep -qx "$SCENARIO"; then
  echo "ERROR: unknown scenario '$SCENARIO'" >&2
  print_catalogue
  exit 1
fi

MANIFEST="$SCENARIO_DIR/${SCENARIO}.yaml"
if [[ ! -f "$MANIFEST" ]]; then
  echo "ERROR: scenario manifest not found: $MANIFEST" >&2
  exit 1
fi

echo "==> Applying infra-failure scenario '$SCENARIO' to namespace '$NAMESPACE' (env: $ENVIRONMENT)"
kubectl apply -f "$MANIFEST" -n "$NAMESPACE"

echo ""
echo "==> Resources created with label $LABEL_KEY=$SCENARIO:"
kubectl get all -n "$NAMESPACE" -l "$LABEL_KEY=$SCENARIO" 2>/dev/null || true

echo ""
echo "==> Tail the failure with:"
echo "    kubectl get pods -n $NAMESPACE -l $LABEL_KEY=$SCENARIO -w"
echo "    kubectl describe pods -n $NAMESPACE -l $LABEL_KEY=$SCENARIO | tail -40"
echo "    kubectl get events -n $NAMESPACE --field-selector involvedObject.name=infra-fail-${SCENARIO%%-*} --sort-by=.lastTimestamp"

# Record in NR Change Tracking (optional). The event targets the failing
# infra entity via entitySearch (POD / CONTAINER / DAEMONSET types) so the
# Operational / Other event lands on the resource that actually broke.
if [[ -n "${NEW_RELIC_API_KEY:-}" ]]; then
  CLUSTER=$(jq -r ".context.${ENVIRONMENT}.clusterName // empty" "$CDK_DIR/cdk.json")
  RESOURCE_PREFIX="infra-fail-${SCENARIO%%-*}"
  POD_NAMES=$(kubectl get pods -n "$NAMESPACE" -l "$LABEL_KEY=$SCENARIO" \
    -o jsonpath='{.items[*].metadata.name}' 2>/dev/null || true)

  echo ""
  echo "==> Recording NR Change Tracking event (Operational/Other)..."
  "$SCRIPT_DIR/nr-change-tracking.sh" \
    --category     operational                                                                \
    --type         OTHER                                                                      \
    --entity-search-query "name LIKE '%${RESOURCE_PREFIX}%' AND type IN (${INFRA_TYPES})"     \
    --env          "$ENVIRONMENT"                                                             \
    --description  "Infra-failure scenario '${SCENARIO}' injected on ${ENVIRONMENT}"          \
    --short-description "infra-failure: ${SCENARIO}"                                          \
    --group-id     "eks-otel-nr-${ENVIRONMENT}-infra-failures"                                \
    --custom       "scenario=${SCENARIO}"                                                     \
    --custom       "namespace=${NAMESPACE}"                                                   \
    --custom       "cluster_name=${CLUSTER}"                                                  \
    --custom       "resource_name=${RESOURCE_PREFIX}"                                         \
    --custom       "pod_names=${POD_NAMES}"
else
  echo ""
  echo "(Skipping NR Change Tracking — set NEW_RELIC_API_KEY to enable)"
fi

echo ""
echo "==> Done. Scenario '$SCENARIO' is active."
echo "    K8s events typically reach New Relic within 30-60 seconds."
echo "    Cleanup with: $0 cleanup --env $ENVIRONMENT"
