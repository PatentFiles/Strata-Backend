export type Identity = {
  version: string;
  revision: string;
  tree: string;
  sourceSha256: string;
  dirty: boolean;
  provenance: string;
  executionAuthority: string;
};
export function hostedConfigAllowed(env: NodeJS.ProcessEnv): boolean;
export function readerDeploymentIdentity(env: NodeJS.ProcessEnv, build: Identity): {
  ids: string[];
  root: string;
  issuerReviewDigest: string;
  subaccount: number;
  supabaseUrl: string;
};
