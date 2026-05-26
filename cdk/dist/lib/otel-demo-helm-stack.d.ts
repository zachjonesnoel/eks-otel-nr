import * as cdk from 'aws-cdk-lib';
import * as eks from 'aws-cdk-lib/aws-eks';
import { Construct } from 'constructs';
import { EnvConfig } from './config';
export interface OtelDemoHelmStackProps extends cdk.StackProps {
    cluster: eks.Cluster;
    config: EnvConfig;
}
export declare class OtelDemoHelmStack extends cdk.Stack {
    constructor(scope: Construct, id: string, props: OtelDemoHelmStackProps);
    private otelDemoValues;
    private nrCollectorValues;
}
