// The wrapper preserves the existing HTTP listener type and callback.
export declare function routeListener<T extends {listen: unknown}>(
 app:T,pool:unknown,env:NodeJS.ProcessEnv
):Pick<T,'listen'>;
