#!/usr/bin/env bash
# toggle-scenario.sh — apply a feature-flag scenario and record the change
# in New Relic Change Tracking.
#
# Usage:
#   ./scripts/toggle-scenario.sh <scenario> [--env staging|production] [--entity-guid <guid>]
#
# Scenarios:
#   baseline           All flags off — normal operation
#   high-latency       Ad service GC pauses + slow image loads
#   cart-failure       Cart service fully unavailable
#   payment-failure    Payment service unreachable, all checkouts fail
#   catalog-failure    Product catalog errors + recommendation cache miss
#   cascading-failure  Multiple simultaneous failures (realistic incident)
#   load-flood         High synthetic load on the frontend
#
# Required env vars:
#   NEW_RELIC_API_KEY   — NR User API key (only needed when --entity-guid is set)
#
# Optional env vars:
#   NR_ENTITY_GUID      — NR entity GUID for change tracking (skipped if unset)
#   KUBECONFIG          — path to kubeconfig (uses default if unset)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SCENARIO_DIR="$REPO_ROOT/k8s/feature-flags/scenarios"

SCENARIO="${1:-}"
ENVIRONMENT="${NR_ENV:-staging}"
ENTITY_GUID="${NR_ENTITY_GUID:-}"
NAMESPACE="otel-demo"

shift || true  # consume positional arg

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env)          ENVIRONMENT="$2"; shift 2 ;;
    --entity-guid)  ENTITY_GUID="$2"; shift 2 ;;
    --namespace)    NAMESPACE="$2";   shift 2 ;;
    *) echo "Unknown flag: $1"; exit 1 ;;
  esac
done

VALID_SCENARIOS=(baseline high-latency cart-failure payment-failure catalog-failure cascading-failure load-flood)

if [[ -z "$SCENARIO" ]]; then
  echo "ERROR: scenario argument is required"
  echo "Valid scenarios: ${VALID_SCENARIOS[*]}"
  exit 1
fi

MANIFEST="$SCENARIO_DIR/${SCENARIO}.yaml"
if [[ ! -f "$MANIFEST" ]]; then
  echo "ERROR: scenario manifest not found: $MANIFEST"
  echo "Valid scenarios: ${VALID_SCENARIOS[*]}"
  exit 1
fi

echo "==> Applying scenario '$SCENARIO' to namespace '$NAMESPACE' (env: $ENVIRONMENT)"
kubectl apply -f "$MANIFEST" -n "$NAMESPACE"

echo ""
# The upstream opentelemetry-demo chart wraps the ConfigMap in an init container
# that copies /config-ro/demo.flagd.json into an emptyDir at pod startup; flagd
# then watches the emptyDir copy. ConfigMap edits don't propagate without a
# pod restart, so inotify alone is not enough.
echo "==> Restarting flagd to pick up the new ConfigMap..."
kubectl rollout restart deployment/flagd -n "$NAMESPACE"
kubectl rollout status  deployment/flagd -n "$NAMESPACE" --timeout=60s

# Verify the ConfigMap label matches the applied scenario
APPLIED_SCENARIO=$(kubectl get configmap flagd-config -n "$NAMESPACE" \
  -o jsonpath='{.metadata.labels.scenario}' 2>/dev/null || echo "unknown")
echo "    Active scenario label: $APPLIED_SCENARIO"

# Record in NR Change Tracking (optional — skipped if no entity GUID)
if [[ -n "$ENTITY_GUID" ]] && [[ -n "${NEW_RELIC_API_KEY:-}" ]]; then
  echo ""
  echo "==> Recording NR Change Tracking event..."
  "$SCRIPT_DIR/nr-change-tracking.sh" \
    --entity-guid  "$ENTITY_GUID"      \
    --version      "scenario:${SCENARIO}" \
    --env          "$ENVIRONMENT"      \
    --description  "Feature flag scenario changed to '${SCENARIO}' on ${ENVIRONMENT}" \
    --changelog    "flagd ConfigMap replaced and flagd Deployment rolled out to load the new flags" \
    --group-id     "eks-otel-nr-${ENVIRONMENT}-flags" \
    --type         BASIC
else
  echo ""
  echo "(Skipping NR Change Tracking — set NR_ENTITY_GUID and NEW_RELIC_API_KEY to enable)"
fi

echo ""
echo "==> Done. Scenario '$SCENARIO' is now active."
echo "    It may take 30-60 seconds for errors to appear in New Relic telemetry."
echo "    Revert with: $0 baseline --env $ENVIRONMENT"
