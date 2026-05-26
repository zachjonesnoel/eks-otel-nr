"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OtelDemoHelmStack = void 0;
const cdk = require("aws-cdk-lib");
const eks = require("aws-cdk-lib/aws-eks");
const iam = require("aws-cdk-lib/aws-iam");
const ssm = require("aws-cdk-lib/aws-ssm");
class OtelDemoHelmStack extends cdk.Stack {
    constructor(scope, id, props) {
        super(scope, id, props);
        const { cluster, config } = props;
        // Fetch NR license key from SSM (must be pre-populated)
        const nrLicenseKey = ssm.StringParameter.valueForStringParameter(this, config.nrLicenseKeyParam);
        // Namespace, secret, and helm charts are all scoped to *this* stack so the
        // SSM-lookup CFN parameter (also in this stack) doesn't have to be exported
        // back into the cluster stack — that would form a dependency cycle.
        const ns = new eks.KubernetesManifest(this, 'OtelDemoNamespace', {
            cluster,
            manifest: [{
                    apiVersion: 'v1',
                    kind: 'Namespace',
                    metadata: { name: config.demoNamespace },
                }],
        });
        const nrSecret = new eks.KubernetesManifest(this, 'NrLicenseKeySecret', {
            cluster,
            manifest: [{
                    apiVersion: 'v1',
                    kind: 'Secret',
                    metadata: {
                        name: 'newrelic-license-key',
                        namespace: config.demoNamespace,
                    },
                    type: 'Opaque',
                    stringData: { 'license-key': nrLicenseKey },
                }],
        });
        nrSecret.node.addDependency(ns);
        // IRSA: SA lives in the same namespace as the helm releases, so it must be
        // created here (in OtelDemo stack) — after the namespace manifest, before
        // the helm charts that might reference it.
        const otelCollectorSa = new eks.ServiceAccount(this, 'OtelCollectorSa', {
            cluster,
            name: 'otel-collector-sa',
            namespace: config.demoNamespace,
        });
        otelCollectorSa.node.addDependency(ns);
        otelCollectorSa.addToPrincipalPolicy(new iam.PolicyStatement({
            actions: ['ssm:GetParameter', 'ssm:GetParametersByPath'],
            resources: [`arn:aws:ssm:*:*:parameter/eks-otel-nr/${config.env}/*`],
        }));
        const nrCollector = new eks.HelmChart(this, 'NrK8sOtelCollector', {
            cluster,
            chart: 'nr-k8s-otel-collector',
            repository: 'https://newrelic.github.io/helm-charts',
            namespace: config.demoNamespace,
            createNamespace: false,
            values: this.nrCollectorValues(config),
            wait: true,
            // Helm's default --timeout is 5m, which isn't enough for the chart's
            // DaemonSet+Deployment to roll across the node group with image pulls.
            // Cap below the kubectl Lambda's 15m hard limit.
            timeout: cdk.Duration.minutes(13),
        });
        nrCollector.node.addDependency(nrSecret);
        const otelDemo = new eks.HelmChart(this, 'OtelDemo', {
            cluster,
            chart: 'opentelemetry-demo',
            repository: 'https://open-telemetry.github.io/opentelemetry-helm-charts',
            version: config.demoVersion,
            namespace: config.demoNamespace,
            createNamespace: false,
            values: this.otelDemoValues(config),
            wait: false, // demo has many pods; don't block CDK on readiness
        });
        otelDemo.node.addDependency(nrCollector);
        // External access to the demo UI. The chart's frontend-proxy Service is
        // ClusterIP and its template hard-codes targetPort=port, so it cannot
        // produce a port:80 -> targetPort:8080 mapping itself. We add a sibling
        // Service in front of the same pods (selected by the chart's label) so
        // the demo is reachable at http://<elb-dns>/ without a port suffix.
        const frontendProxyLb = new eks.KubernetesManifest(this, 'FrontendProxyLb', {
            cluster,
            manifest: [{
                    apiVersion: 'v1',
                    kind: 'Service',
                    metadata: {
                        name: 'frontend-proxy-lb',
                        namespace: config.demoNamespace,
                        labels: { 'app.kubernetes.io/part-of': 'opentelemetry-demo' },
                    },
                    spec: {
                        type: 'LoadBalancer',
                        selector: { 'opentelemetry.io/name': 'frontend-proxy' },
                        ports: [{
                                name: 'http',
                                port: 80,
                                targetPort: 8080,
                                protocol: 'TCP',
                            }],
                    },
                }],
        });
        frontendProxyLb.node.addDependency(otelDemo);
        new cdk.CfnOutput(this, 'DemoNamespace', { value: config.demoNamespace });
        new cdk.CfnOutput(this, 'DemoReleaseName', { value: config.demoReleaseName });
        new cdk.CfnOutput(this, 'DemoVersion', { value: config.demoVersion });
        new cdk.CfnOutput(this, 'OtelCollectorSaArn', { value: otelCollectorSa.role.roleArn });
    }
    otelDemoValues(config) {
        const collectorGateway = 'nr-k8s-otel-collector-gateway';
        return {
            default: {
                env: [
                    {
                        name: 'OTEL_SERVICE_NAME',
                        valueFrom: { fieldRef: { apiVersion: 'v1', fieldPath: "metadata.labels['app.kubernetes.io/component']" } },
                    },
                    { name: 'OTEL_POD_NAME', valueFrom: { fieldRef: { fieldPath: 'metadata.name' } } },
                    { name: 'OTEL_POD_UID', valueFrom: { fieldRef: { fieldPath: 'metadata.uid' } } },
                    { name: 'OTEL_K8S_CONTAINER_NAME', valueFrom: { fieldRef: { apiVersion: 'v1', fieldPath: "metadata.labels['app.kubernetes.io/component']" } } },
                    { name: 'OTEL_NAMESPACE_NAME', valueFrom: { fieldRef: { fieldPath: 'metadata.namespace' } } },
                    { name: 'OTEL_CLUSTER_NAME', value: config.nrClusterName },
                    { name: 'OTEL_COLLECTOR_NAME', value: collectorGateway },
                    { name: 'OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE', value: 'delta' },
                    { name: 'OTEL_METRIC_EXPORT_INTERVAL', value: '10000' },
                    {
                        name: 'OTEL_RESOURCE_ATTRIBUTES',
                        value: [
                            'service.name=$(OTEL_SERVICE_NAME)',
                            `service.namespace=opentelemetry-demo`,
                            'service.instance.id=$(OTEL_POD_NAME)',
                            'k8s.container.name=$(OTEL_K8S_CONTAINER_NAME)',
                            'k8s.pod.name=$(OTEL_POD_NAME)',
                            'k8s.pod.uid=$(OTEL_POD_UID)',
                            'k8s.namespace.name=$(OTEL_NAMESPACE_NAME)',
                            `k8s.cluster.name=${config.nrClusterName}`,
                            `deployment.environment=${config.env}`,
                        ].join(','),
                    },
                ],
            },
            components: {
                accounting: {
                    resources: { limits: { memory: '300Mi' }, requests: { memory: '200Mi' } },
                },
                checkout: {
                    resources: { limits: { memory: '100Mi' }, requests: { memory: '50Mi' } },
                },
                // Drop the flagd-ui sidecar. The chart's default sidecar runs at a 75Mi
                // limit which OOMs on startup; the UI is not load-bearing for scenario
                // evaluation (we drive flagd via the ConfigMap), so disabling it
                // entirely is cheaper than bumping the limit.
                flagd: {
                    sidecarContainers: [],
                },
                'product-catalog': {
                    resources: { limits: { memory: '100Mi' }, requests: { memory: '50Mi' } },
                    env: [
                        { name: 'PRODUCT_CATALOG_PORT', value: '8080' },
                        { name: 'FLAGD_HOST', value: 'flagd' },
                        { name: 'FLAGD_PORT', value: '8013' },
                        { name: 'GOMEMLIMIT', value: '80MiB' },
                        { name: 'DB_CONNECTION_STRING', value: 'postgres://otelu:otelp@postgresql/otel?sslmode=disable' },
                        { name: 'OTEL_SEMCONV_STABILITY_OPT_IN', value: 'database' },
                        { name: 'OTEL_EXPORTER_OTLP_ENDPOINT', value: `http://$(OTEL_COLLECTOR_NAME):4317` },
                    ],
                },
                // load-generator patch removed: the demo chart's schema rejects
                // `additionalVolumes` / `additionalVolumeMounts` / `initContainers`
                // at components.load-generator. Without the patch, locust's
                // browser_change_currency / browser_add_to_cart spans may appear
                // unparented in NR but the demo otherwise works.
            },
            // Disable components shipped with the demo that NR replaces
            opensearch: { enabled: false },
            grafana: { enabled: false },
            prometheus: { enabled: false },
            jaeger: { enabled: false },
            'opentelemetry-collector': { enabled: false },
        };
    }
    nrCollectorValues(config) {
        // Do NOT override images.collector. The chart's default config uses legacy
        // OTel collector type names (file_log, k8s_attributes/ksm, otlp_http/newrelic)
        // which only the bundled NR collector binary still accepts; upstream contrib
        // dropped support for those names long ago, so any contrib image causes
        // immediate config-unmarshal crashes on startup.
        return {
            cluster: config.nrClusterName,
            customSecretName: 'newrelic-license-key',
            customSecretLicenseKey: 'license-key',
            deployment: {
                configMap: {
                    extraConfig: nrCollectorExtraConfig(),
                },
            },
        };
    }
}
exports.OtelDemoHelmStack = OtelDemoHelmStack;
// Minimum-viable extraConfig: wires the chart's already-defined OTLP receiver
// into three pipelines that ship straight to the chart's existing
// otlp_http/newrelic exporter. Uses only chart-default processors so we don't
// need to track which type names (legacy snake_case vs modern) the bundled
// nrdot-collector binary supports for any given chart version. Spanmetrics +
// the demo-specific OTTL transforms are out of scope for this minimum path —
// the chart's bundled binary lacks the spanmetrics connector and re-adding
// the demo transforms would require duplicating the processor name conventions
// the chart's defaults already follow.
function nrCollectorExtraConfig() {
    const otlpPipeline = {
        receivers: ['otlp'],
        processors: ['memory_limiter', 'batch'],
        exporters: ['otlp_http/newrelic'],
    };
    return {
        pipelines: {
            'traces/otel-demo': otlpPipeline,
            'metrics/otel-demo': otlpPipeline,
            'logs/otel-demo': otlpPipeline,
        },
    };
}
