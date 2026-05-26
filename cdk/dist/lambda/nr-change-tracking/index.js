"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handler = handler;
const https = require("https");
const NERDGRAPH_ENDPOINT = 'https://api.newrelic.com/graphql';
const CREATE_DEPLOYMENT_MUTATION = `
mutation CreateDeployment($deployment: ChangeTrackingDeploymentInput!) {
  changeTrackingCreateDeployment(deployment: $deployment) {
    deploymentId
    entityGuid
  }
}
`;
async function callNerdGraph(apiKey, query, variables) {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify({ query, variables });
        const options = {
            method: 'POST',
            hostname: 'api.newrelic.com',
            path: '/graphql',
            headers: {
                'Content-Type': 'application/json',
                'Api-Key': apiKey,
                'Content-Length': Buffer.byteLength(body),
            },
        };
        const req = https.request(options, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
                try {
                    const parsed = JSON.parse(data);
                    if (parsed.errors) {
                        reject(new Error(`NerdGraph errors: ${JSON.stringify(parsed.errors)}`));
                    }
                    else {
                        resolve(parsed.data);
                    }
                }
                catch (e) {
                    reject(new Error(`Failed to parse NerdGraph response: ${data}`));
                }
            });
        });
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}
async function handler(event) {
    console.log('Event:', JSON.stringify(event, null, 2));
    // Only record deployments on Create and Update; no-op on Delete
    if (event.RequestType === 'Delete') {
        return { PhysicalResourceId: 'nr-change-tracking-noop' };
    }
    const { NrApiKey, EntityGuid, Version, Environment, ClusterName, Description, Changelog, DeepLink, GroupId, DeploymentType, User, } = event.ResourceProperties;
    const deployment = {
        version: Version,
        entityGuid: EntityGuid,
        user: User ?? 'cdk-deployment',
        description: Description ?? `Deployed ${Version} to ${Environment} (${ClusterName})`,
        changelog: Changelog,
        deepLink: DeepLink,
        groupId: GroupId ?? `${ClusterName}-${Environment}`,
        deploymentType: DeploymentType ?? 'ROLLING',
    };
    try {
        const result = await callNerdGraph(NrApiKey, CREATE_DEPLOYMENT_MUTATION, { deployment });
        console.log('Change tracking result:', JSON.stringify(result, null, 2));
        const data = result
            .changeTrackingCreateDeployment;
        return {
            PhysicalResourceId: data?.deploymentId ?? `nr-ct-${Date.now()}`,
            Data: {
                DeploymentId: data?.deploymentId ?? '',
                EntityGuid: data?.entityGuid ?? '',
            },
        };
    }
    catch (err) {
        // Non-fatal: change tracking failure should not block a deployment
        console.error('Failed to record NR change tracking event:', err);
        return {
            PhysicalResourceId: `nr-ct-failed-${Date.now()}`,
            Data: { DeploymentId: '', EntityGuid: '' },
        };
    }
}
