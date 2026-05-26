import * as cdk from 'aws-cdk-lib';
export interface EnvConfig {
    env: string;
    clusterName: string;
    nodeInstanceType: string;
    nodeMinSize: number;
    nodeMaxSize: number;
    nodeDesiredSize: number;
    demoNamespace: string;
    demoReleaseName: string;
    demoVersion: string;
    nrClusterName: string;
    nrLicenseKeyParam: string;
    nrApiKeyParam: string;
    nrAccountIdParam: string;
}
export declare function resolveConfig(app: cdk.App): EnvConfig;
export declare const SCENARIOS: {
    readonly BASELINE: "baseline";
    readonly HIGH_LATENCY: "high-latency";
    readonly CART_FAILURE: "cart-failure";
    readonly PAYMENT_FAILURE: "payment-failure";
    readonly CATALOG_FAILURE: "catalog-failure";
    readonly CASCADING_FAILURE: "cascading-failure";
    readonly LOAD_FLOOD: "load-flood";
};
