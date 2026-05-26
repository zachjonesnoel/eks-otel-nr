#!/usr/bin/env bash
# rollback.sh — roll back the Helm release to the previous revision and
# record the rollback as a NR Change Tracking event.
#
# Usage:
#   ./scripts/rollback.sh [staging|production] [--revision N]
#
# Required env vars:
#   NEW_RELIC_API_KEY    — NR User API key (for Change Tracking)
#
# Optional env vars:
#   NR_ENTITY_GUID       — skip Change Tracking if unset
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CDK_DIR="$(cd "$SCRIPT_DIR/../cdk" && pwd)"

ENVIRONMENT="${1:-staging}"
REVISION=""

shift || true
while [[ $# -gt 0 ]]; do
  case "$1" in
    --revision) REVISION="$2"; shift 2 ;;
    *) echo "Unknown flag: $1"; exit 1 ;;
  esac
done

NAMESPACE=$(jq -r ".context.${ENVIRONMENT}.demoNamespace" "$CDK_DIR/cdk.json")
RELEASE=$(jq -r ".context.${ENVIRONMENT}.demoReleaseName" "$CDK_DIR/cdk.json")
CLUSTER=$(jq -r ".context.${ENVIRONMENT}.clusterName"     "$CDK_DIR/cdk.json")

echo "==> Rolling back Helm release '${RELEASE}' in namespace '${NAMESPACE}'"
echo "    Cluster:  ${CLUSTER}"
echo "    Revision: ${REVISION:-previous}"

if [[ -n "$REVISION" ]]; then
  helm rollback "$RELEASE" "$REVISION" -n "$NAMESPACE" --wait --timeout 5m
else
  helm rollback "$RELEASE" -n "$NAMESPACE" --wait --timeout 5m
fi

CURRENT_REVISION=$(helm history "$RELEASE" -n "$NAMESPACE" --max 1 -o json \
  | jq -r '.[0].revision')

echo ""
echo "==> Rollback complete. Now at revision ${CURRENT_REVISION}."

# Record rollback in NR Change Tracking
if [[ -n "${NR_ENTITY_GUID:-}" ]] && [[ -n "${NEW_RELIC_API_KEY:-}" ]]; then
  echo ""
  echo "==> Recording NR Change Tracking (rollback) event..."

  "$SCRIPT_DIR/nr-change-tracking.sh" \
    --entity-guid  "$NR_ENTITY_GUID"  \
    --version      "rollback-r${CURRENT_REVISION}" \
    --env          "$ENVIRONMENT"     \
    --description  "Helm rollback on ${CLUSTER} (${ENVIRONMENT}) → revision ${CURRENT_REVISION}" \
    --group-id     "eks-otel-nr-${ENVIRONMENT}" \
    --type         ROLLING
fi

echo ""
echo "==> Rollback finished."
echo "    Reset feature flags to baseline:"
echo "    ./scripts/toggle-scenario.sh baseline --env ${ENVIRONMENT}"
