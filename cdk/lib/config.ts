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

export function resolveConfig(app: cdk.App): EnvConfig {
  const environment = app.node.tryGetContext('environment') ?? 'staging';
  const envConfig = app.node.tryGetContext(environment) as EnvConfig | undefined;
  if (!envConfig) {
    throw new Error(`No CDK context found for environment "${environment}". Pass -c environment=staging|production`);
  }
  return envConfig;
}

// Feature flag scenario names for NR change tracking descriptions
export const SCENARIOS = {
  BASELINE:          'baseline',
  HIGH_LATENCY:      'high-latency',
  CART_FAILURE:      'cart-failure',
  PAYMENT_FAILURE:   'payment-failure',
  CATALOG_FAILURE:   'catalog-failure',
  CASCADING_FAILURE: 'cascading-failure',
  LOAD_FLOOD:        'load-flood',
} as const;
