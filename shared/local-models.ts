export interface LocalModelSetupStatus {
    runtime: 'missing' | 'stopped' | 'running' | 'unsupported';
    message: string;
    models: {
        id: string;
        name: string;
        sizeBytes: number;
        quality: 'unverified' | 'failed';
    }[];
    catalog: {
        id: string;
        name: string;
        downloadBytes: number;
        minimumMemoryBytes: number;
        installed: boolean;
        quality: 'unverified' | 'failed';
        message?: string;
    }[];
    job?: {
        id: string;
        modelId: string;
        state: 'starting' | 'downloading' | 'verifying' | 'complete' | 'failed' | 'cancelled';
        message: string;
        completedBytes?: number;
        totalBytes?: number;
    };
}
