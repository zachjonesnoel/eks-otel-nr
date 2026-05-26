#!/usr/bin/env bash
# deploy.sh — bootstrap SSM parameters, run cdk deploy, and record a NR
# Change Tracking event on success.
#
# Usage:
#   ./scripts/deploy.sh [staging|production] [--skip-ssm] [--skip-nr-ct]
#
# Required env vars:
#   NEW_RELIC_LICENSE_KEY   — NR ingest license key
#   NEW_RELIC_API_KEY       — NR User API key (for Change Tracking)
#   NEW_RELIC_ACCOUNT_ID    — NR account ID
#
# Optional env vars:
#   NR_ENTITY_GUID          — entity GUID for Change Tracking (skip CT if unset)
#   AWS_PROFILE             — AWS CLI profile (uses default credential chain if unset)
#   CDK_DEPLOY_ACCOUNT      — AWS account ID override
#   CDK_DEPLOY_REGION       — AWS region override (default: us-east-1)
#   DEPLOY_CHANGELOG        — passed to NR Change Tracking as changelog text
#   DEPLOY_DEEP_LINK        — URL to CI run / PR
#   DEPLOY_USER             — identity label (defaults to $USER)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CDK_DIR="$(cd "$SCRIPT_DIR/../cdk" && pwd)"

ENVIRONMENT="${1:-staging}"
SKIP_SSM=false
SKIP_NR_CT=false

shift || true
while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-ssm)   SKIP_SSM=true;   shift ;;
    --skip-nr-ct) SKIP_NR_CT=true; shift ;;
    *) echo "Unknown flag: $1"; exit 1 ;;
  esac
done

: "${NEW_RELIC_LICENSE_KEY:?Set NEW_RELIC_LICENSE_KEY}"
: "${NEW_RELIC_API_KEY:?Set NEW_RELIC_API_KEY}"
: "${NEW_RELIC_ACCOUNT_ID:?Set NEW_RELIC_ACCOUNT_ID}"

CDK_DEPLOY_REGION="${CDK_DEPLOY_REGION:-us-east-1}"
DEPLOY_USER="${DEPLOY_USER:-${USER:-cdk}}"

SSM_LICENSE_KEY_PATH="/eks-otel-nr/${ENVIRONMENT}/nr-license-key"
SSM_API_KEY_PATH="/eks-otel-nr/${ENVIRONMENT}/nr-api-key"
SSM_ACCOUNT_ID_PATH="/eks-otel-nr/${ENVIRONMENT}/nr-account-id"

# ── Step 1: Populate SSM parameters ──────────────────────────────────────────
if [[ "$SKIP_SSM" == "false" ]]; then
  echo "==> Populating SSM parameters for ${ENVIRONMENT}..."
  # NOTE: license-key is "String" (not "SecureString") because the OtelDemo
  # stack reads it via `ssm.StringParameter.valueForStringParameter`, which
  # synthesizes a CFN parameter of type AWS::SSM::Parameter::Value<String>.
  # CloudFormation rejects SecureString for that parameter type, and the
  # value also ends up in a K8s Secret manifest (base64-plaintext in etcd)
  # so the SSM-side encryption-at-rest is not load-bearing.
  aws ssm put-parameter \
    --name "$SSM_LICENSE_KEY_PATH" \
    --value "$NEW_RELIC_LICENSE_KEY" \
    --type "String" \
    --overwrite \
    --region "$CDK_DEPLOY_REGION"

  aws ssm put-parameter \
    --name "$SSM_API_KEY_PATH" \
    --value "$NEW_RELIC_API_KEY" \
    --type "SecureString" \
    --overwrite \
    --region "$CDK_DEPLOY_REGION"

  aws ssm put-parameter \
    --name "$SSM_ACCOUNT_ID_PATH" \
    --value "$NEW_RELIC_ACCOUNT_ID" \
    --type "String" \
    --overwrite \
    --region "$CDK_DEPLOY_REGION"

  echo "    SSM parameters written."
fi

# ── Step 2: CDK deploy ────────────────────────────────────────────────────────
echo ""
echo "==> Running CDK deploy for environment: ${ENVIRONMENT}"
echo "    Region: ${CDK_DEPLOY_REGION}"

(
  cd "$CDK_DIR"
  export CDK_DEPLOY_REGION
  export NR_ENTITY_GUID="${NR_ENTITY_GUID:-}"
  export DEPLOY_CHANGELOG="${DEPLOY_CHANGELOG:-Deployed via deploy.sh}"
  export DEPLOY_DEEP_LINK="${DEPLOY_DEEP_LINK:-}"
  export DEPLOY_USER="$DEPLOY_USER"

  npm run "deploy:${ENVIRONMENT}" -- --require-approval never
)

echo ""
echo "==> CDK deploy complete."

# ── Step 3: NR Change Tracking ────────────────────────────────────────────────
if [[ "$SKIP_NR_CT" == "false" ]] && [[ -n "${NR_ENTITY_GUID:-}" ]]; then
  echo ""
  echo "==> Recording NR Change Tracking event..."

  # Read the demo version from cdk.json
  DEMO_VERSION=$(jq -r ".context.${ENVIRONMENT}.demoVersion" "$CDK_DIR/cdk.json")
  CLUSTER_NAME=$(jq -r ".context.${ENVIRONMENT}.clusterName" "$CDK_DIR/cdk.json")

  "$SCRIPT_DIR/nr-change-tracking.sh" \
    --entity-guid  "$NR_ENTITY_GUID"  \
    --version      "$DEMO_VERSION"    \
    --env          "$ENVIRONMENT"     \
    --description  "CDK deploy of otel-demo@${DEMO_VERSION} to ${CLUSTER_NAME} (${ENVIRONMENT})" \
    --changelog    "${DEPLOY_CHANGELOG:-}" \
    --deep-link    "${DEPLOY_DEEP_LINK:-}" \
    --group-id     "eks-otel-nr-${ENVIRONMENT}" \
    --user         "$DEPLOY_USER" \
    --type         ROLLING
else
  echo ""
  echo "(Skipping NR Change Tracking — set NR_ENTITY_GUID to enable)"
fi

echo ""
echo "==> Deploy finished successfully."
echo "    Access the Astronomy Shop:"
echo "    kubectl -n otel-demo port-forward svc/frontend-proxy 8080:8080"
echo "    then open http://localhost:8080"
