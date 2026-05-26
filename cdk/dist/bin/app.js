#!/usr/bin/env node
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
require("source-map-support/register");
const cdk = require("aws-cdk-lib");
const eks_cluster_stack_1 = require("../lib/eks-cluster-stack");
const otel_demo_helm_stack_1 = require("../lib/otel-demo-helm-stack");
const nr_change_tracking_construct_1 = require("../lib/nr-change-tracking-construct");
const config_1 = require("../lib/config");
const app = new cdk.App();
const config = (0, config_1.resolveConfig)(app);
// Allow overriding the AWS account/region via CLI or environment
const env = {
    account: process.env.CDK_DEPLOY_ACCOUNT ?? process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEPLOY_REGION ?? process.env.CDK_DEFAULT_REGION,
};
const prefix = `OtelNr-${config.env}`;
// Stack 1: EKS cluster + VPC
const clusterStack = new eks_cluster_stack_1.EksClusterStack(app, `${prefix}-Cluster`, {
    config,
    env,
    description: `EKS cluster for opentelemetry-demo [${config.env}]`,
    tags: {
        Project: 'eks-otel-nr',
        Environment: config.env,
        ManagedBy: 'cdk',
    },
});
// Stack 2: Helm chart deployments (otel-demo + NR collector)
const helmStack = new otel_demo_helm_stack_1.OtelDemoHelmStack(app, `${prefix}-OtelDemo`, {
    cluster: clusterStack.cluster,
    config,
    env,
    description: `OpenTelemetry Astronomy Shop + NR collector [${config.env}]`,
    tags: {
        Project: 'eks-otel-nr',
        Environment: config.env,
        ManagedBy: 'cdk',
    },
});
helmStack.addDependency(clusterStack);
// NR Change Tracking — fires after every successful helm stack deploy
// Set NR_ENTITY_GUID env var or cdk context "nrEntityGuid" to activate.
const entityGuid = app.node.tryGetContext('nrEntityGuid')
    ?? process.env.NR_ENTITY_GUID;
new nr_change_tracking_construct_1.NrChangeTrackingConstruct(helmStack, 'NrChangeTracking', {
    nrApiKeyParam: config.nrApiKeyParam,
    entityGuid,
    version: config.demoVersion,
    environment: config.env,
    clusterName: config.clusterName,
    changelog: process.env.DEPLOY_CHANGELOG,
    deepLink: process.env.DEPLOY_DEEP_LINK,
    groupId: process.env.DEPLOY_GROUP_ID,
    deployedBy: process.env.DEPLOY_USER ?? process.env.USER ?? 'cdk',
    deploymentType: 'ROLLING',
});
app.synth();
