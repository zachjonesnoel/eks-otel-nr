"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NrChangeTrackingConstruct = void 0;
const cdk = require("aws-cdk-lib");
const iam = require("aws-cdk-lib/aws-iam");
const lambda = require("aws-cdk-lib/aws-lambda");
const nodejs = require("aws-cdk-lib/aws-lambda-nodejs");
const ssm = require("aws-cdk-lib/aws-ssm");
const cr = require("aws-cdk-lib/custom-resources");
const path = require("path");
const constructs_1 = require("constructs");
/**
 * CDK Construct that fires a New Relic Change Tracking event via a
 * Custom Resource Lambda after every cdk deploy.
 *
 * It is intentionally non-fatal: if the Lambda fails the deployment
 * still succeeds. The Lambda logs the error to CloudWatch instead.
 */
class NrChangeTrackingConstruct extends constructs_1.Construct {
    constructor(scope, id, props) {
        super(scope, id);
        if (!props.entityGuid) {
            // Entity GUID is required by NR; if not provided, skip silently
            this.deploymentId = 'skipped-no-entity-guid';
            return;
        }
        const nrApiKey = ssm.StringParameter.valueForStringParameter(this, props.nrApiKeyParam);
        const fn = new nodejs.NodejsFunction(this, 'Function', {
            entry: path.join(__dirname, '../lambda/nr-change-tracking/index.ts'),
            handler: 'handler',
            runtime: lambda.Runtime.NODEJS_22_X,
            timeout: cdk.Duration.seconds(30),
            bundling: {
                minify: true,
                sourceMap: false,
                target: 'node22',
                externalModules: [], // bundle everything; no extra layers needed
            },
        });
        fn.addToRolePolicy(new iam.PolicyStatement({
            actions: ['ssm:GetParameter'],
            resources: [
                `arn:aws:ssm:*:*:parameter${props.nrApiKeyParam}`,
            ],
        }));
        const provider = new cr.Provider(this, 'Provider', {
            onEventHandler: fn,
        });
        const resource = new cdk.CustomResource(this, 'Resource', {
            serviceToken: provider.serviceToken,
            properties: {
                NrApiKey: nrApiKey,
                EntityGuid: props.entityGuid,
                Version: props.version,
                Environment: props.environment,
                ClusterName: props.clusterName,
                Description: `${props.environment} deployment of otel-demo@${props.version} on ${props.clusterName}`,
                Changelog: props.changelog ?? '',
                DeepLink: props.deepLink ?? '',
                GroupId: props.groupId ?? `${props.clusterName}-${props.environment}`,
                User: props.deployedBy ?? 'cdk',
                DeploymentType: props.deploymentType ?? 'ROLLING',
                // Include timestamp so CDK sees a property change on every deploy
                // and fires the Lambda even when other props are identical
                DeployTimestamp: new Date().toISOString(),
            },
        });
        this.deploymentId = resource.getAttString('DeploymentId');
    }
}
exports.NrChangeTrackingConstruct = NrChangeTrackingConstruct;
