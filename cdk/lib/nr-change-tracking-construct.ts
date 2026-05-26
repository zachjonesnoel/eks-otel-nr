import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as cr from 'aws-cdk-lib/custom-resources';
import * as path from 'path';
import { Construct } from 'constructs';

export interface NrChangeTrackingProps {
  /** SSM Parameter path for the NR User API key (not the license key) */
  nrApiKeyParam: string;
  /** NR entity GUID for the application/cluster entity. Leave empty to skip. */
  entityGuid?: string;
  /** Semantic version of the deployment */
  version: string;
  /** Deployment environment label (staging, production) */
  environment: string;
  /** Cluster name for description */
  clusterName: string;
  /** Optional changelog text */
  changelog?: string;
  /** Optional deep link back to CI/CD run */
  deepLink?: string;
  /** Optional group ID to correlate multiple deployments */
  groupId?: string;
  /** IAM user / role / CI identity that triggered the deploy */
  deployedBy?: string;
  /** Deployment strategy type shown in NR */
  deploymentType?: 'BASIC' | 'BLUE_GREEN' | 'CANARY' | 'OTHER' | 'ROLLING' | 'SHADOW';
}

/**
 * CDK Construct that fires a New Relic Change Tracking event via a
 * Custom Resource Lambda after every cdk deploy.
 *
 * It is intentionally non-fatal: if the Lambda fails the deployment
 * still succeeds. The Lambda logs the error to CloudWatch instead.
 */
export class NrChangeTrackingConstruct extends Construct {
  public readonly changeTrackingId: string;

  constructor(scope: Construct, id: string, props: NrChangeTrackingProps) {
    super(scope, id);

    if (!props.entityGuid) {
      // Entity GUID is required by NR; if not provided, skip silently
      this.changeTrackingId = 'skipped-no-entity-guid';
      return;
    }

    const nrApiKey = ssm.StringParameter.valueForStringParameter(
      this, props.nrApiKeyParam,
    );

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
        NrApiKey:       nrApiKey,
        EntityGuid:     props.entityGuid,
        Version:        props.version,
        Environment:    props.environment,
        ClusterName:    props.clusterName,
        Description:    `${props.environment} deployment of otel-demo@${props.version} on ${props.clusterName}`,
        Changelog:      props.changelog    ?? '',
        DeepLink:       props.deepLink     ?? '',
        GroupId:        props.groupId      ?? `${props.clusterName}-${props.environment}`,
        User:           props.deployedBy   ?? 'cdk',
        DeploymentType: props.deploymentType ?? 'ROLLING',
        // Include timestamp so CDK sees a property change on every deploy
        // and fires the Lambda even when other props are identical
        DeployTimestamp: new Date().toISOString(),
      },
    });

    this.changeTrackingId = resource.getAttString('ChangeTrackingId');
  }
}
