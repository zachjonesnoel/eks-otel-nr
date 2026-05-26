import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as eks from 'aws-cdk-lib/aws-eks';
import { Construct } from 'constructs';
import { EnvConfig } from './config';
export interface EksClusterStackProps extends cdk.StackProps {
    config: EnvConfig;
}
export declare class EksClusterStack extends cdk.Stack {
    readonly cluster: eks.Cluster;
    readonly vpc: ec2.Vpc;
    constructor(scope: Construct, id: string, props: EksClusterStackProps);
}
