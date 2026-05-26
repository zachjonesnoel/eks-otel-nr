# eks-otel-nr

OpenTelemetry Astronomy Shop on Amazon EKS — provisioned with AWS CDK, observed with New Relic.

Extends the [newrelic/opentelemetry-demo](../opentelemetry-demo/newrelic/README.md) Kubernetes setup with:
- **CDK IaC** — EKS cluster + Helm chart deployments as typed TypeScript stacks
- **CDK context parameters** — all environment-specific values (instance types, replica counts, NR keys via SSM) are CDK context, not hard-coded
- **Two environments** — `staging` and `production` deployed from the same stacks
- **NR Change Tracking** — every `cdk deploy` fires a NerdGraph `changeTrackingCreateDeployment` mutation so deployments appear as markers on NR charts
- **6 error scenarios** — flagd-backed feature flags let you inject faults and correlate them with NR change markers

---

## Prerequisites

| Tool | Version |
|------|---------|
| Node.js | 20+ |
| AWS CDK | 2.170+ (`npm i -g aws-cdk`) |
| kubectl | 1.29+ |
| helm | 3.14+ |
| jq | any |
| curl | any |
| AWS credentials | configured (`aws configure` or IRSA) |

---

## Architecture

```
AWS Account
└── VPC (3 AZs, public + private subnets)
    └── EKS 1.32 cluster
        └── Managed Node Group (t3.xlarge staging / t3.2xlarge production)
            └── Namespace: otel-demo
                ├── nr-k8s-otel-collector (NRDOT gateway)
                │   ├── receives OTLP from all demo services
                │   ├── computes spanmetrics for NR summary UI
                │   └── exports traces / metrics / logs → New Relic OTLP endpoint
                ├── opentelemetry-demo Helm chart (all 20+ microservices)
                │   └── flagd (feature flags via OpenFeature)
                └── newrelic-license-key (k8s Secret, populated by CDK)
```

CDK stacks (deployed in order):

| Stack | Provisions |
|-------|-----------|
| `OtelNr-<env>-Cluster` | VPC, EKS cluster, managed node group, IRSA |
| `OtelNr-<env>-OtelDemo` | NR license key secret, nr-k8s-otel-collector Helm chart, opentelemetry-demo Helm chart, NR Change Tracking Lambda |

---

## Quick Start

### 1. Store secrets in SSM

```bash
export NEW_RELIC_LICENSE_KEY="<your-ingest-license-key>"
export NEW_RELIC_API_KEY="<your-user-api-key>"
export NEW_RELIC_ACCOUNT_ID="<your-account-id>"
export CDK_DEPLOY_REGION="us-east-1"

./scripts/deploy.sh staging
```

`deploy.sh` writes the NR keys to SSM (`/eks-otel-nr/staging/*`) before running CDK so they are never stored in code or CDK context.

### 2. Validate

```bash
kubectl -n otel-demo get pods
kubectl -n otel-demo port-forward svc/frontend-proxy 8080:8080
```

Open: <http://localhost:8080>

---

## CDK Deploy Parameters

All environment config lives in [cdk/cdk.json](cdk/cdk.json) under the `staging` and `production` context keys.

| Context key | Description | Default (staging) |
|-------------|-------------|-------------------|
| `clusterName` | EKS cluster name | `eks-otel-nr-staging` |
| `nodeInstanceType` | EC2 instance type | `t3.xlarge` |
| `nodeMinSize` | Min node count | `2` |
| `nodeMaxSize` | Max node count | `4` |
| `nodeDesiredSize` | Desired node count | `2` |
| `demoNamespace` | k8s namespace | `otel-demo` |
| `demoVersion` | opentelemetry-demo Helm chart version | `0.36.0` |
| `nrClusterName` | Cluster name reported to NR | `eks-otel-nr-staging` |
| `nrLicenseKeyParam` | SSM path for the NR license key | `/eks-otel-nr/staging/nr-license-key` |
| `nrApiKeyParam` | SSM path for the NR User API key | `/eks-otel-nr/staging/nr-api-key` |
| `nrAccountIdParam` | SSM path for the NR account ID | `/eks-otel-nr/staging/nr-account-id` |

Override any value at deploy time:

```bash
cdk deploy --all -c environment=staging -c "staging.nodeDesiredSize=3"
```

---

## New Relic Change Tracking

Change Tracking markers appear on APM, dashboards, and service maps as vertical lines that correlate metric changes with deployments.

### Automatic (via CDK)

Set `NR_ENTITY_GUID` to your application entity's GUID before deploying:

```bash
export NR_ENTITY_GUID="<entity-guid-from-nr>"
./scripts/deploy.sh staging
```

Every `cdk deploy` fires a Lambda that calls `changeTrackingCreateDeployment` in NerdGraph.

### Manual

```bash
./scripts/nr-change-tracking.sh \
  --entity-guid  "$NR_ENTITY_GUID" \
  --version      "2.2.0"           \
  --env          staging           \
  --description  "Manual hotfix deploy"
```

### Finding your entity GUID

In New Relic:  
**APM → your service → (gear icon) → Metadata** → copy the Entity GUID.

Or via NerdGraph:

```graphql
{
  actor {
    entitySearch(query: "name = 'frontend' AND type = 'SERVICE'") {
      results {
        entities { guid name }
      }
    }
  }
}
```

---

## Error Scenario Analysis

Use the six pre-built scenarios to inject faults and observe how they appear in New Relic. Each `toggle-scenario.sh` call records a Change Tracking event so the fault onset is marked on every NR chart.

| Scenario | Flags enabled | What to observe in NR |
|----------|--------------|----------------------|
| `baseline` | none | Normal service map; all SLOs green |
| `high-latency` | `adServiceManualGc`, `imageSlowLoad` | Ad-service p99 spike; Browser LCP regression |
| `cart-failure` | `cartServiceFailure` | Cart + checkout error rates → 100% |
| `payment-failure` | `paymentServiceUnreachable` | Payment error rate → 100%; zero successful checkouts |
| `catalog-failure` | `productCatalogFailure`, `recommendationServiceCacheFailure` | Two red nodes on service map; cascading trace errors |
| `cascading-failure` | catalog + ad + kafka + image | Multiple SLO breaches; use NR Lookout / AI for root cause |
| `load-flood` | `loadgeneratorFloodHomepage` | Frontend throughput spike; CPU alerts; HPA events |

### Activate a scenario

```bash
export NR_ENTITY_GUID="<guid>"
export NEW_RELIC_API_KEY="<key>"

./scripts/toggle-scenario.sh cart-failure --env staging
```

### Revert

```bash
./scripts/toggle-scenario.sh baseline --env staging
```

### Rollback a Helm deployment

```bash
export NR_ENTITY_GUID="<guid>"
./scripts/rollback.sh staging
# or: ./scripts/rollback.sh staging --revision 3
```

---

## File Structure

```
eks-otel-nr/
├── cdk/
│   ├── bin/app.ts                          # CDK app entry point
│   ├── lib/
│   │   ├── config.ts                       # EnvConfig type + resolveConfig()
│   │   ├── eks-cluster-stack.ts            # VPC, EKS cluster, node group, IRSA
│   │   ├── otel-demo-helm-stack.ts         # Helm chart deployments
│   │   └── nr-change-tracking-construct.ts # Custom Resource → Lambda → NerdGraph
│   ├── lambda/nr-change-tracking/
│   │   └── index.ts                        # Lambda that calls changeTrackingCreateDeployment
│   ├── cdk.json                            # Context parameters for all environments
│   ├── package.json
│   └── tsconfig.json
├── k8s/
│   ├── helm/
│   │   ├── values-staging.yaml             # Standalone helm values for staging
│   │   ├── values-production.yaml          # Standalone helm values for production
│   │   └── nr-k8s-otel-collector.yaml      # NR collector Helm values
│   └── feature-flags/
│       ├── flagd-config.yaml               # Default ConfigMap (baseline)
│       └── scenarios/
│           ├── baseline.yaml
│           ├── high-latency.yaml
│           ├── cart-failure.yaml
│           ├── payment-failure.yaml
│           ├── catalog-failure.yaml
│           ├── cascading-failure.yaml
│           └── load-flood.yaml
└── scripts/
    ├── deploy.sh             # SSM bootstrap + cdk deploy + NR change tracking
    ├── rollback.sh           # helm rollback + NR change tracking
    ├── toggle-scenario.sh    # Apply feature-flag scenario + NR change tracking
    └── nr-change-tracking.sh # Low-level NerdGraph change tracking call
```

---

## Cleanup

```bash
./scripts/toggle-scenario.sh baseline --env staging  # reset flags first
cdk destroy --all -c environment=staging
```

This removes the EKS cluster, VPC, and all associated AWS resources. The SSM parameters are **not** deleted automatically; remove them manually if needed:

```bash
aws ssm delete-parameters --names \
  /eks-otel-nr/staging/nr-license-key \
  /eks-otel-nr/staging/nr-api-key \
  /eks-otel-nr/staging/nr-account-id
```
