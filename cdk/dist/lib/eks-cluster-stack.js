"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EksClusterStack = void 0;
const cdk = require("aws-cdk-lib");
const ec2 = require("aws-cdk-lib/aws-ec2");
const eks = require("aws-cdk-lib/aws-eks");
const iam = require("aws-cdk-lib/aws-iam");
const lambda_layer_kubectl_v32_1 = require("@aws-cdk/lambda-layer-kubectl-v32");
class EksClusterStack extends cdk.Stack {
    constructor(scope, id, props) {
        super(scope, id, props);
        const { config } = props;
        this.vpc = new ec2.Vpc(this, 'Vpc', {
            maxAzs: 3,
            natGateways: 1,
            subnetConfiguration: [
                { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
                { name: 'private', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 22 },
            ],
        });
        const clusterRole = new iam.Role(this, 'ClusterRole', {
            assumedBy: new iam.ServicePrincipal('eks.amazonaws.com'),
            managedPolicies: [
                iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonEKSClusterPolicy'),
            ],
        });
        const nodeRole = new iam.Role(this, 'NodeRole', {
            assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com'),
            managedPolicies: [
                iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonEKSWorkerNodePolicy'),
                iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonEKS_CNI_Policy'),
                iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonEC2ContainerRegistryReadOnly'),
                iam.ManagedPolicy.fromAwsManagedPolicyName('CloudWatchAgentServerPolicy'),
            ],
        });
        // The nr-k8s-otel-collector chart's daemonset runs the
        // `resourcedetection/cloudproviders` processor (with `eks` + `ec2`
        // detectors) which calls ec2:DescribeInstances during startup. Without
        // this grant the processor's startup times out at 2s and the daemonset
        // pod CrashLoops before the collector ever begins receiving telemetry.
        nodeRole.addToPrincipalPolicy(new iam.PolicyStatement({
            actions: ['ec2:DescribeInstances'],
            resources: ['*'],
        }));
        this.cluster = new eks.Cluster(this, 'EksCluster', {
            clusterName: config.clusterName,
            vpc: this.vpc,
            vpcSubnets: [{ subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS }],
            version: eks.KubernetesVersion.V1_32,
            kubectlLayer: new lambda_layer_kubectl_v32_1.KubectlV32Layer(this, 'KubectlLayer'),
            role: clusterRole,
            defaultCapacity: 0, // managed by node group below
            endpointAccess: eks.EndpointAccess.PUBLIC_AND_PRIVATE,
        });
        // Custom launch template so we can raise the IMDS hop limit. The default
        // EKS-managed launch template ships HttpPutResponseHopLimit=1, which means
        // packets from inside a pod (host->pod is hop 2) are silently dropped at
        // the IMDS endpoint. The nrdot-collector daemonset's
        // resourcedetection/cloudproviders processor calls IMDS on startup, times
        // out at 2s, and CrashLoops -- taking the entire kubeletstats/hostmetrics
        // pipeline down with it. Setting the hop limit to 2 is AWS's recommended
        // value for EKS pods that need IMDS.
        //
        // Side effect: when launchTemplateSpec is set, the node group's diskSize
        // prop is rejected by CDK validation, so the EBS volume moves here too.
        const nodeLaunchTemplate = new ec2.LaunchTemplate(this, 'NodeLaunchTemplate', {
            requireImdsv2: true,
            httpPutResponseHopLimit: 2,
            blockDevices: [{
                    deviceName: '/dev/xvda', // AL2023 root device
                    volume: ec2.BlockDeviceVolume.ebs(50, {
                        volumeType: ec2.EbsDeviceVolumeType.GP3,
                        deleteOnTermination: true,
                    }),
                }],
        });
        this.cluster.addNodegroupCapacity('NodeGroup', {
            instanceTypes: [new ec2.InstanceType(config.nodeInstanceType)],
            minSize: config.nodeMinSize,
            maxSize: config.nodeMaxSize,
            desiredSize: config.nodeDesiredSize,
            nodeRole,
            subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
            amiType: eks.NodegroupAmiType.AL2023_X86_64_STANDARD,
            launchTemplateSpec: {
                id: nodeLaunchTemplate.launchTemplateId,
                version: nodeLaunchTemplate.latestVersionNumber,
            },
            labels: {
                environment: config.env,
                workload: 'otel-demo',
            },
        });
        // IRSA service account is created in OtelDemoHelmStack so it can depend on
        // the otel-demo namespace manifest (which is also created there).
        new cdk.CfnOutput(this, 'ClusterName', { value: this.cluster.clusterName });
        new cdk.CfnOutput(this, 'ClusterEndpoint', { value: this.cluster.clusterEndpoint });
    }
}
exports.EksClusterStack = EksClusterStack;
