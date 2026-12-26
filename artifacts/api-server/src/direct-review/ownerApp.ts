import type {Express} from "express";
import {ownerPageScript} from "./ownerClient";
import {heldOwnerMarkup} from "./heldOwnerPanel";

/** Only the isolated issuer may serve this first-party page. The private
 * forward must terminate on loopback, with no public or shared ingress. */
export function mountOwnerApp(app:Express,authIssuer:string,publishableKey:string,price=false,held=false) {
  if(!/^https:\/\/[a-z0-9]{20}\.supabase\.co\/auth\/v1$/.test(authIssuer)||
     !/^sb_publishable_[A-Za-z0-9_-]{16,160}$/.test(publishableKey))throw Error("owner_client_configuration_required");
  const base="/rounding/direct/owner";
  app.use(base,(req,res,next)=>{
    const host=req.get("host")??"";
    if(req.socket.remoteAddress!=="127.0.0.1"||!/^127\.0\.0\.1:\d{1,5}$/.test(host)||
      req.get("x-forwarded-for")||req.get("forwarded")||req.originalUrl.includes("?")||
      (req.method==="POST"&&req.get("origin")!=="http://"+host))
      return void res.sendStatus(403);
    res.set({"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff",
      "Cross-Origin-Opener-Policy":"same-origin","X-Frame-Options":"DENY",
      "Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; "+
        "script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' "+new URL(authIssuer).origin});
    next();
  });
  app.get(base+"/client.js",(_req,res)=>{res.type("application/javascript").send(ownerPageScript(held));});
  app.get(base+"/",(_req,res)=>{res.type("html").send(`<!doctype html>
<html lang="en" data-auth="${authIssuer}" data-key="${publishableKey}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Direct rounding · Strata</title>
<style>
*{box-sizing:border-box}body{margin:auto;max-width:43rem;padding:2rem 1.3rem;background:#f4f7f6;color:#132d32;font:16px/1.5 system-ui}
h1{letter-spacing:-.04em;margin:.35rem 0}h2{font-size:1.15rem;margin:0 0 .8rem}
small{font-weight:650;color:#176361;letter-spacing:.08em}section{margin:1rem 0;padding:1.4rem;border:1px solid #d7e3df;border-radius:14px;background:white}
input:not([type=checkbox]),select{display:block;width:100%;font:inherit;padding:.55rem;border:1px solid #97abab;border-radius:6px;margin:.25rem 0 .8rem}
button{font:inherit;font-weight:600;color:white;background:#105f57;border:0;border-radius:8px;padding:.65rem 1rem;margin-top:.8rem;cursor:pointer}
button:disabled{opacity:.45;cursor:default}#revoke{background:#8e3126}#logout{color:#205854;background:#deebe7}
#evidence{white-space:pre-line;overflow-wrap:anywhere}#status{font-weight:600}a{color:#125550}
</style><script defer src="/rounding/direct/owner/client.js"></script></head><body>
<small>STRATA · OWNER ACCESS</small><h1>Direct rounding</h1>
<p>Review your commissioned account. This decision cannot authorize a release, start the bot or place an order.</p>
<section id="login"><h2>Sign in to your account</h2>
<label>Email<input id="email" type="email" autocomplete="username"></label>
<label>Password<input id="password" type="password" autocomplete="current-password"></label>
<button id="signin">Sign in</button></section>
<section id="mfa" hidden><h2>Verify your identity</h2>
<label>Enrolled authenticator<select id="factor"></select></label>
<label>Authenticator code<input id="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label>
<button id="verify">Verify code</button></section>
<section id="lookup" hidden><h2>Review account evidence</h2>
<label>Execution account ID<input id="account" spellcheck="false" autocomplete="off"></label>
${price?'<button id="policy">Preview Champion pricing</button> ':""}<button id="preview">Preview evidence</button>${held?heldOwnerMarkup:""}</section>
<section id="review" hidden><h2 id="title">Owner decision</h2><div id="evidence"></div>
<p><a href="https://docs.kalshi.com/getting_started/fee_rounding" target="_blank" rel="noreferrer noopener">Kalshi fee rounding documentation</a></p>
<p id="clock" role="timer"></p>
<label id="duration">Approval duration<select id="minutes"><option>15</option><option>30</option><option>60</option><option>120</option></select></label>
${price?'<label id="feeWindow" hidden><input type="checkbox" id="feeAck"> I approve reducing the maximum age of fee evidence from 15,000 ms to 5,000 ms for this policy.</label>':""}
<label><input type="checkbox" id="ack"><span id="attest"> I have checked this account, its Direct membership and the rounding rules.</span></label>
<div><button id="approve" disabled>Approve Direct rounding</button>
<button hidden id="revoke" disabled>Revoke my approval</button></div></section>
<p id="status" role="status" aria-live="polite">Sign in and verify your enrolled authenticator to continue.</p>
<button id="logout" hidden>Sign out</button>
</body></html>`);});
}
