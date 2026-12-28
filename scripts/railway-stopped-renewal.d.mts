import type {BuildMetadata} from './build-metadata.mjs';
export function stoppedRenewalPort(env:NodeJS.ProcessEnv,build:Readonly<BuildMetadata>|null):number;
export function renewalHealthStatus(ready:boolean,method:string|undefined,url:string|undefined):200|404|503;
