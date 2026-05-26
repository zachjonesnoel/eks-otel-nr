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
export declare class NrChangeTrackingConstruct extends Construct {
    readonly deploymentId: string;
    constructor(scope: Construct, id: string, props: NrChangeTrackingProps);
}
