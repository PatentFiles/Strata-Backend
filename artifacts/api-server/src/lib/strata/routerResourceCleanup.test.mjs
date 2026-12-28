import test from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {buildSync} from "esbuild";
import {compileFunction} from "node:vm";
import {fileURLToPath} from "node:url";

const bundle=buildSync({stdin:{resolveDir:fileURLToPath(new URL(".",import.meta.url)),contents:
  'export {executionRouterSurface} from "./executionRouterSurface";export {warrenOwnerBoundary} from "./warrenRuntimeBoundary";'},
  platform:"node",format:"cjs",bundle:true,write:false});
const api={exports:{}};
compileFunction(bundle.outputFiles[0].text,["module","exports","fetch","console"])(
  api,api.exports,()=>assert.fail("Unexpected network call"),{warn(){}});
const {executionRouterSurface,warrenOwnerBoundary}=api.exports;

function fixture({owner=true,method="GET",path,identity="WARREN",length="2",rejectCancel=false}={}){
  path??=owner?"/api/strata/me":"/api/fixture";
  const req=Object.assign(new EventEmitter(),{method,path,originalUrl:path,headers:{authorization:"Bearer offline-fixture"}});
  const res=Object.assign(new EventEmitter(),{locals:{strata:{subject:"fixture"}},destroyed:false,writableEnded:false,
    setHeader(){},status(code){this.code=code;return this;},type(){return this;},json(value){this.value=value;},send(data){this.sent=data;}});
  const sent=Promise.withResolvers(),headers=Promise.withResolvers(),reading=Promise.withResolvers(),data=Promise.withResolvers();
  const stats={requests:0,reads:0,cancels:0};
  const body=new ReadableStream({
    async pull(controller){
      stats.reads++;reading.resolve();
      await data.promise;
      if(!stats.cancels){controller.enqueue(new TextEncoder().encode("{}"));controller.close();}
    },
    cancel(){stats.cancels++;if(rejectCancel)throw Error("synthetic disposal failure");}
  },{highWaterMark:0});
  const deps={role:"ROUTER",origin:"https://warren.invalid",warrenOrigin:"https://warren.invalid",
    championOrigin:"https://primary.invalid",db:{query:async()=>({rows:[{bot_id:"strike-quantitative-v4"}]})},
    fetch:async(_url,init)=>{
      stats.requests++;stats.signal=init.signal;sent.resolve();
      await headers.promise;
      return {body,status:200,headers:new Headers({"x-strata-execution-runtime":identity,"content-length":length})};
    }};
  const route=owner?warrenOwnerBoundary(deps):executionRouterSurface(deps);
  const run=async()=>{
    await route(req,res,()=>assert.fail("Unexpected fallback"));
    assert.equal(req.listenerCount("aborted"),0);
    assert.equal(res.listenerCount("close"),0);
  };
  const disconnect=()=>{res.destroyed=true;res.emit("close");};
  return {stats,req,res,run,disconnect,sent:sent.promise,headers,reading:reading.promise,data};
}

for(const reason of ["identity","size"])test("owner rejects and disposes unread "+reason+" response once",async()=>{
  const f=fixture({method:"POST",identity:reason==="identity"?"CHAMPION":"WARREN",length:reason==="size"?"8388609":"2",
    rejectCancel:reason==="identity"});
  f.headers.resolve();f.data.resolve();
  await f.run();
  assert.equal(f.res.code,503);
  assert.equal(f.res.value.outcomeUnknown,true);
  assert.equal(f.res.value.retryAuthorized,false);
  assert.equal(f.stats.requests,1);
  assert.equal(f.stats.reads,0);
  assert.equal(f.stats.cancels,1);
  assert.equal(f.stats.signal.aborted,false);
});

for(const owner of [false,true]){
  const name=owner?"owner":"public";
  test(name+" GET already disconnected never opens an upstream request",async()=>{
    const f=fixture({owner});
    f.disconnect();f.headers.resolve();f.data.resolve();
    await f.run();
    assert.equal(f.stats.requests,0);
  });
  for(const phase of ["headers","body"])test(name+" GET disconnect while awaiting "+phase+" stops the read",async()=>{
    const f=fixture({owner});
    const work=f.run();await f.sent;
    if(phase==="body"){f.headers.resolve();await f.reading;}
    f.disconnect();
    f.headers.resolve();f.data.resolve();
    await work;
    assert.equal(f.stats.signal.aborted,true);
    assert.equal(f.stats.cancels,1);
    assert.equal(f.stats.reads,phase==="body"?1:0);
    assert.equal(f.stats.requests,1);
    assert.equal(f.res.sent,undefined);
  });
  test(name+" successful GET keeps response and detaches both listeners",async()=>{
    const f=fixture({owner});
    f.headers.resolve();f.data.resolve();
    await f.run();
    f.disconnect();
    assert.equal(f.stats.signal.aborted,false);
    assert.equal(f.stats.cancels,0);
    assert.equal(f.res.code,200);
    assert.equal(f.res.sent.toString(),"{}");
  });
  for(const method of ["POST","PUT","PATCH","DELETE"])test(name+" response close does not abort or replay "+method,async()=>{
    const f=fixture({owner,method});
    const work=f.run();await f.sent;
    f.disconnect();f.headers.resolve();f.data.resolve();
    await work;
    assert.equal(f.stats.signal.aborted,false);
    assert.equal(f.stats.requests,1);
    assert.equal(f.stats.cancels,0);
  });
}

test("durable ARM does not inherit browser disconnect cancellation",async()=>{
  const f=fixture({method:"POST",path:"/api/strata/me/arm"});
  const work=f.run();await f.sent;
  f.req.emit("aborted");f.disconnect();f.headers.resolve();f.data.resolve();
  await work;
  assert.equal(f.stats.signal.aborted,false);
  assert.equal(f.stats.requests,1);
  assert.equal(f.stats.cancels,0);
});
