import * as https from 'https';

interface HandlerEvent {
  RequestType: 'Create' | 'Update' | 'Delete';
  ResourceProperties: {
    NrApiKey: string;
    EntityGuid: string;
    Version: string;
    Environment: string;
    ClusterName: string;
    Description?: string;
    Changelog?: string;
    DeepLink?: string;
    GroupId?: string;
    DeploymentType?: string;
    User?: string;
  };
}

const CREATE_EVENT_MUTATION = `
mutation CreateEvent($event: ChangeTrackingChangeEventInput!) {
  changeTrackingCreateEvent(changeTrackingEvent: $event) {
    changeTrackingEvent {
      changeTrackingId
      category
      type
      entity { guid name }
      timestamp
    }
  }
}
`;

// NerdGraph categoryAndTypeData.kind.type values for category="Deployment".
const DEPLOYMENT_TYPE_MAP: Record<string, string> = {
  BASIC: 'Basic',
  BLUE_GREEN: 'Blue Green',
  CANARY: 'Canary',
  OTHER: 'Other',
  ROLLING: 'Rolling',
  SHADOW: 'Shadow',
};

async function callNerdGraph(apiKey: string, query: string, variables: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ query, variables });
    const req = https.request({
      method: 'POST',
      hostname: 'api.newrelic.com',
      path: '/graphql',
      headers: {
        'Content-Type': 'application/json',
        'Api-Key': apiKey,
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.errors) {
            reject(new Error(`NerdGraph errors: ${JSON.stringify(parsed.errors)}`));
          } else {
            resolve(parsed.data);
          }
        } catch (e) {
          reject(new Error(`Failed to parse NerdGraph response: ${data}`));
        }
      });
    });

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

export async function handler(event: HandlerEvent): Promise<{ PhysicalResourceId: string; Data?: Record<string, string> }> {
  console.log('Event:', JSON.stringify(event, null, 2));

  // Only record events on Create and Update; no-op on Delete
  if (event.RequestType === 'Delete') {
    return { PhysicalResourceId: 'nr-change-tracking-noop' };
  }

  const {
    NrApiKey, EntityGuid, Version, Environment, ClusterName,
    Description, Changelog, DeepLink, GroupId, DeploymentType, User,
  } = event.ResourceProperties;

  const nrType = DEPLOYMENT_TYPE_MAP[(DeploymentType ?? 'ROLLING').toUpperCase()] ?? 'Rolling';

  const deploymentFields: Record<string, string> = { version: Version };
  if (Changelog) deploymentFields.changelog = Changelog;
  if (DeepLink)  deploymentFields.deepLink  = DeepLink;

  const changeTrackingEvent = {
    categoryAndTypeData: {
      kind: { category: 'Deployment', type: nrType },
      categoryFields: { deployment: deploymentFields },
    },
    entitySearch: { query: `id = '${EntityGuid}'` },
    user:        User ?? 'cdk-deployment',
    description: Description ?? `Deployed ${Version} to ${Environment} (${ClusterName})`,
    groupId:     GroupId ?? `${ClusterName}-${Environment}`,
    customAttributes: {
      environment: Environment,
      clusterName: ClusterName,
    },
  };

  try {
    const result = await callNerdGraph(NrApiKey, CREATE_EVENT_MUTATION, { event: changeTrackingEvent });
    console.log('Change tracking result:', JSON.stringify(result, null, 2));

    const ev = (result as {
      changeTrackingCreateEvent?: { changeTrackingEvent?: { changeTrackingId?: string; entity?: { guid?: string } } };
    }).changeTrackingCreateEvent?.changeTrackingEvent;

    return {
      PhysicalResourceId: ev?.changeTrackingId ?? `nr-ct-${Date.now()}`,
      Data: {
        ChangeTrackingId: ev?.changeTrackingId ?? '',
        EntityGuid:       ev?.entity?.guid    ?? '',
      },
    };
  } catch (err) {
    // Non-fatal: change tracking failure should not block a deployment
    console.error('Failed to record NR change tracking event:', err);
    return {
      PhysicalResourceId: `nr-ct-failed-${Date.now()}`,
      Data: { ChangeTrackingId: '', EntityGuid: '' },
    };
  }
}
