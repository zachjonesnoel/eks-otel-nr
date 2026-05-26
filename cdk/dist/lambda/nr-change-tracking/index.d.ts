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
export declare function handler(event: HandlerEvent): Promise<{
    PhysicalResourceId: string;
    Data?: Record<string, string>;
}>;
export {};
