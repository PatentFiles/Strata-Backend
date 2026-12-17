export const idleSql:string;
export const championIdleSql:string;
export function replacementReadSql(env:NodeJS.ProcessEnv):string;
export function checkReplacement(client:{query(sql:string,args?:unknown[]):Promise<any>},env:NodeJS.ProcessEnv):Promise<Record<string,boolean>>;
export function verifyReplacementSnapshot(client:{query(sql:string,args?:unknown[]):Promise<any>},env:NodeJS.ProcessEnv,readOnly:boolean):Promise<Record<string,boolean>>;
