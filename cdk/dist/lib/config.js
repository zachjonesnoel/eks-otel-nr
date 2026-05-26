"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SCENARIOS = void 0;
exports.resolveConfig = resolveConfig;
function resolveConfig(app) {
    const environment = app.node.tryGetContext('environment') ?? 'staging';
    const envConfig = app.node.tryGetContext(environment);
    if (!envConfig) {
        throw new Error(`No CDK context found for environment "${environment}". Pass -c environment=staging|production`);
    }
    return envConfig;
}
// Feature flag scenario names for NR change tracking descriptions
exports.SCENARIOS = {
    BASELINE: 'baseline',
    HIGH_LATENCY: 'high-latency',
    CART_FAILURE: 'cart-failure',
    PAYMENT_FAILURE: 'payment-failure',
    CATALOG_FAILURE: 'catalog-failure',
    CASCADING_FAILURE: 'cascading-failure',
    LOAD_FLOOD: 'load-flood',
};
