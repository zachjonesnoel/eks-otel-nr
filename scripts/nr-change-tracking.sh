#!/usr/bin/env bash
# nr-change-tracking.sh — record a Change Tracking event in New Relic via
# NerdGraph using the changeTrackingCreateEvent mutation.
# (changeTrackingCreateDeployment is deprecated; this script no longer calls it.)
#
# Usage:
#   ./scripts/nr-change-tracking.sh <flags>
#
# Category / type:
#   --category   deployment | feature_flag | operational    (default: deployment)
#   --type       <type>     varies by category. Examples:
#                  deployment   : BASIC | ROLLING | CANARY | BLUE_GREEN | SHADOW | OTHER
#                  feature_flag : BASIC
#                  operational  : OTHER | CRASH | SERVER_REBOOT | SCHEDULED_MAINTENANCE_PERIOD
#                Strings are normalised to NerdGraph's canonical title-case form.
#
# Entity targeting (one is required):
#   --entity-guid         <guid>     resolves to entitySearch.query  "id = '<guid>'"
#   --entity-search-query <NRQL>     raw entitySearch.query string, e.g.
#                                    "name LIKE '%infra-fail-oom%' AND type IN ('INFRA-KUBERNETES_POD','INFRA-CONTAINER','INFRA-KUBERNETES_DAEMONSET')"
#
# Common metadata:
#   --description       "text"
#   --short-description "text"
#   --group-id          "id"
#   --user              "name"
#   --env               "staging|production"   (recorded as customAttribute)
#
# Deployment-specific (categoryFields.deployment.*):
#   --version    "v"
#   --changelog  "text"
#   --deep-link  "url"
#
# Feature-flag-specific (categoryFields.featureFlag.*):
#   --feature-flag-id "id"           name of the actual flagd flag
#
# Custom attributes:
#   --custom key=value               repeatable. Booleans (true/false) and integers
#                                    are sent as their typed values; everything else
#                                    is sent as a string.
#
# Required env vars:
#   NEW_RELIC_API_KEY  — NR User API key (not the ingest license key)
set -euo pipefail

: "${NEW_RELIC_API_KEY:?Set NEW_RELIC_API_KEY before running this script}"

CATEGORY="deployment"
TYPE=""
ENTITY_GUID=""
ENTITY_SEARCH_QUERY=""
DESCRIPTION=""
SHORT_DESCRIPTION=""
CHANGELOG=""
DEEP_LINK=""
GROUP_ID=""
USER_LABEL="${USER:-cdk}"
ENVIRONMENT=""
VERSION=""
FEATURE_FLAG_ID=""
CUSTOM_ATTRS_JSON='{}'

usage() { sed -n '2,50p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }

# Set a custom attribute on the running JSON blob, coercing bool/int to typed values.
add_custom_attr() {
  local kv="$1"
  local k="${kv%%=*}"
  local v="${kv#*=}"
  [[ -z "$k" || "$k" == "$kv" ]] && { echo "ERROR: --custom expects key=value, got '$kv'"; exit 1; }
  CUSTOM_ATTRS_JSON=$(jq --arg k "$k" --arg v "$v" '
    .[$k] = (
      if   $v == "true"  then true
      elif $v == "false" then false
      elif ($v | test("^-?[0-9]+$"))         then ($v | tonumber)
      elif ($v | test("^-?[0-9]*\\.[0-9]+$")) then ($v | tonumber)
      else $v
      end
    )' <<<"$CUSTOM_ATTRS_JSON")
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --category)             CATEGORY="$2";             shift 2 ;;
    --type)                 TYPE="$2";                 shift 2 ;;
    --entity-guid)          ENTITY_GUID="$2";          shift 2 ;;
    --entity-search-query)  ENTITY_SEARCH_QUERY="$2";  shift 2 ;;
    --description)          DESCRIPTION="$2";          shift 2 ;;
    --short-description)    SHORT_DESCRIPTION="$2";    shift 2 ;;
    --changelog)            CHANGELOG="$2";            shift 2 ;;
    --deep-link)            DEEP_LINK="$2";            shift 2 ;;
    --group-id)             GROUP_ID="$2";             shift 2 ;;
    --user)                 USER_LABEL="$2";           shift 2 ;;
    --env)                  ENVIRONMENT="$2";          shift 2 ;;
    --version)              VERSION="$2";              shift 2 ;;
    --feature-flag-id)      FEATURE_FLAG_ID="$2";      shift 2 ;;
    --custom)               add_custom_attr "$2";      shift 2 ;;
    -h|--help)              usage ;;
    *) echo "Unknown flag: $1" >&2; usage ;;
  esac
done

# ── Normalise category + type to NerdGraph canonical strings ────────────────
CATEGORY_LC=$(printf '%s' "$CATEGORY" | tr '[:upper:]' '[:lower:]' | tr -d ' _-')
TYPE_LC=$(printf    '%s' "$TYPE"     | tr '[:upper:]' '[:lower:]' | tr -d ' _-')

case "$CATEGORY_LC" in
  deployment)
    NR_CATEGORY="Deployment"
    [[ -z "$TYPE_LC" ]] && TYPE_LC="rolling"
    case "$TYPE_LC" in
      basic)     NR_TYPE="Basic" ;;
      bluegreen) NR_TYPE="Blue Green" ;;
      canary)    NR_TYPE="Canary" ;;
      rolling)   NR_TYPE="Rolling" ;;
      shadow)    NR_TYPE="Shadow" ;;
      other)     NR_TYPE="Other" ;;
      *) echo "ERROR: unknown deployment type '$TYPE'"; exit 1 ;;
    esac
    ;;
  featureflag)
    NR_CATEGORY="Feature Flag"
    [[ -z "$TYPE_LC" ]] && TYPE_LC="basic"
    case "$TYPE_LC" in
      basic) NR_TYPE="Basic" ;;
      *) echo "ERROR: feature_flag only supports type=BASIC, got '$TYPE'"; exit 1 ;;
    esac
    [[ -z "$FEATURE_FLAG_ID" ]] && { echo "ERROR: --feature-flag-id is required when --category feature_flag"; exit 1; }
    ;;
  operational)
    NR_CATEGORY="Operational"
    [[ -z "$TYPE_LC" ]] && TYPE_LC="other"
    case "$TYPE_LC" in
      crash)                      NR_TYPE="Crash" ;;
      other)                      NR_TYPE="Other" ;;
      serverreboot)               NR_TYPE="Server Reboot" ;;
      scheduledmaintenanceperiod) NR_TYPE="Scheduled Maintenance Period" ;;
      *) echo "ERROR: unknown operational type '$TYPE'"; exit 1 ;;
    esac
    ;;
  *) echo "ERROR: --category must be one of deployment|feature_flag|operational"; exit 1 ;;
esac

# ── Build entitySearch.query ────────────────────────────────────────────────
if [[ -z "$ENTITY_SEARCH_QUERY" && -n "$ENTITY_GUID" ]]; then
  ENTITY_SEARCH_QUERY="id = '${ENTITY_GUID}'"
fi
[[ -z "$ENTITY_SEARCH_QUERY" ]] && { echo "ERROR: provide --entity-guid or --entity-search-query"; exit 1; }

# ── Default optional fields ─────────────────────────────────────────────────
[[ -z "$DESCRIPTION" ]] && DESCRIPTION="${ENVIRONMENT:+${ENVIRONMENT} }${NR_CATEGORY} / ${NR_TYPE}${VERSION:+ — ${VERSION}}"
[[ -z "$GROUP_ID"    ]] && GROUP_ID="eks-otel-nr${ENVIRONMENT:+-${ENVIRONMENT}}"
[[ -n "$ENVIRONMENT" ]] && add_custom_attr "environment=${ENVIRONMENT}"

# ── Build the categoryAndTypeData object ────────────────────────────────────
case "$CATEGORY_LC" in
  deployment)
    CATEGORY_FIELDS=$(jq -n \
      --arg version   "$VERSION"   \
      --arg changelog "$CHANGELOG" \
      --arg deepLink  "$DEEP_LINK" \
      '{ deployment: ({ version: (if $version != "" then $version else "0.0.0" end) }
                       + (if $changelog != "" then {changelog: $changelog} else {} end)
                       + (if $deepLink  != "" then {deepLink:  $deepLink}  else {} end)) }')
    ;;
  featureflag)
    CATEGORY_FIELDS=$(jq -n --arg id "$FEATURE_FLAG_ID" \
      '{ featureFlag: { featureFlagId: $id } }')
    ;;
  operational)
    CATEGORY_FIELDS='null'
    ;;
esac

# ── Compose the full ChangeTrackingChangeEventInput variable ────────────────
EVENT_INPUT=$(jq -n \
  --arg category    "$NR_CATEGORY"        \
  --arg type        "$NR_TYPE"            \
  --arg query       "$ENTITY_SEARCH_QUERY"\
  --arg user        "$USER_LABEL"         \
  --arg description "$DESCRIPTION"        \
  --arg shortDesc   "$SHORT_DESCRIPTION"  \
  --arg groupId     "$GROUP_ID"           \
  --argjson customAttrs    "$CUSTOM_ATTRS_JSON" \
  --argjson categoryFields "$CATEGORY_FIELDS"   \
  '{
     categoryAndTypeData: (
       { kind: { category: $category, type: $type } }
       + (if $categoryFields != null then { categoryFields: $categoryFields } else {} end)
     ),
     entitySearch: { query: $query },
     user:        $user,
     description: $description,
     groupId:     $groupId
   }
   + (if $shortDesc   != "" then { shortDescription: $shortDesc } else {} end)
   + (if ($customAttrs | length) > 0 then { customAttributes: $customAttrs } else {} end)')

PAYLOAD=$(jq -n --argjson event "$EVENT_INPUT" '{
  query: "mutation Create($e: ChangeTrackingChangeEventInput!) { changeTrackingCreateEvent(changeTrackingEvent: $e) { changeTrackingEvent { changeTrackingId category type entity { guid name } timestamp } } }",
  variables: { e: $event }
}')

echo "Recording NR Change Tracking event..."
echo "  category: ${NR_CATEGORY}"
echo "  type:     ${NR_TYPE}"
echo "  entity:   ${ENTITY_SEARCH_QUERY}"
echo ""

RESPONSE=$(curl -sf \
  -X POST "https://api.newrelic.com/graphql" \
  -H "Content-Type: application/json" \
  -H "Api-Key: ${NEW_RELIC_API_KEY}" \
  -d "$PAYLOAD")

EVENT_ID=$(jq -r '.data.changeTrackingCreateEvent.changeTrackingEvent.changeTrackingId // empty' <<<"$RESPONSE")

if [[ -n "$EVENT_ID" ]]; then
  ENTITY_GUID_RESOLVED=$(jq -r '.data.changeTrackingCreateEvent.changeTrackingEvent.entity.guid // empty' <<<"$RESPONSE")
  echo "Change Tracking event recorded. changeTrackingId: ${EVENT_ID}"
  [[ -n "$ENTITY_GUID_RESOLVED" ]] && echo "  resolved entity: ${ENTITY_GUID_RESOLVED}"
else
  echo "ERROR: Unexpected response from NerdGraph:"
  jq . <<<"$RESPONSE"
  exit 1
fi
