// The build embeds the existing held-owner widget inside the isolated client
// closure. No dynamic script evaluation or runtime code from the network.
export function portalEntry(source:string, heldOwnerClient:string):string {
  const anchor="/* STRATA_HELD_PANEL */";
  if(source.split(anchor).length!==2 || !heldOwnerClient.includes('run("heldSave"') ||
     !heldOwnerClient.includes('run("heldLoad"') || !heldOwnerClient.includes('run("heldPreview"'))
    throw Error("portal_widget_missing");
  return source.replace(anchor,()=>heldOwnerClient);
}

export function portalPage(heldOwnerMarkup:string):string {
  if(!heldOwnerMarkup.includes('id="heldStake"') || !heldOwnerMarkup.includes('id="heldSave"'))
    throw Error("portal_markup_missing");
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>C52/53 owner review · Strata</title>
<style>
:root{color-scheme:light;--ink:#132f33;--deep:#113a3b;--accent:#006854;--line:#d3dfda;--muted:#496660}
*{box-sizing:border-box}
body{margin:0;background:#f3f6f3;color:var(--ink);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
header{background:var(--deep);color:#fff}
header>div,main{max-width:47rem;margin:auto;padding:0 1.25rem}
header>div{display:flex;align-items:center;min-height:4.5rem;gap:.65rem}
header strong{font-size:1.1rem;letter-spacing:.14em}
header span{color:#cbe5d9;font-size:.87rem;border-left:1px solid #6f9389;padding-left:.85rem}
main{padding-top:clamp(1.7rem,5vh,3.6rem);padding-bottom:3rem}
small{font-size:.75rem;letter-spacing:.1em;color:var(--accent);font-weight:750}
h1,h2,p{margin:0}
h1{font-size:clamp(1.8rem,5vw,2.55rem);letter-spacing:-.04em;line-height:1.15;margin:.4rem 0 .6rem}
h2{font-size:1.3rem;letter-spacing:-.02em;margin-bottom:.5rem}
p{color:var(--muted);max-width:60ch;overflow-wrap:anywhere}
p:empty{display:none}
.card,#heldStake{margin-top:1.25rem;padding:clamp(1.1rem,4vw,1.9rem);background:white;border:1px solid var(--line);border-radius:1rem;box-shadow:0 3px 9px #15392d05}
label{display:block;font-weight:600;margin-top:1rem}
input:not([type=checkbox]),select{display:block;width:100%;padding:.72rem .8rem;font:inherit;font-weight:400;border-radius:.55rem;border:1px solid #809a91;background:#fff;color:inherit;margin:.35rem 0}
input[type=checkbox]{vertical-align:middle;accent-color:var(--accent);width:1.18rem;height:1.18rem;margin:0 .5rem .12rem 0}
:focus-visible{outline:3px solid #4784c5;outline-offset:3px}
button{font:inherit;font-weight:650;cursor:pointer;min-height:2.9rem;border:0;border-radius:.55rem;background:var(--accent);color:white;padding:.72rem 1.3rem;margin-top:1rem}
button:enabled:hover{background:#004e40}
button:disabled{cursor:default;background:#e5ebe7;color:#526b62}
#heldLoad{background:transparent;color:var(--accent);text-decoration:underline;padding:0;min-height:2rem}
#runPanel>summary{margin:0}
#runPanel[open]>summary{margin-bottom:.65rem}
#logout{margin:0 0 0 auto;background:none;border:1px solid #98c3b8;min-height:2.4rem;padding:.38rem .75rem;font-size:.88rem}
#logout:hover{background:#215856}
#status,#heldStatus,#runStatus{font-weight:550;margin-top:1rem;color:var(--deep)}
#status[data-error],#runStatus[data-error]{color:#953819}
#heldSaved,#heldTerms,#evidence{margin-top:1rem;padding:1rem;background:#edf5f1;border-radius:.6rem;color:var(--ink);white-space:pre-line;font-variant-numeric:tabular-nums}
#heldSaved{font-weight:650}
#heldLimit,#heldTime,#clock,footer{font-size:.9rem;margin-top:.65rem}
#heldAmount,#code{max-width:16rem;font-size:1.2rem;font-variant-numeric:tabular-nums}
#heldReview label,#review label{font-weight:500}
details{margin-top:1rem}summary,a{color:var(--accent);cursor:pointer;font-weight:600}
#identifiers{font: .8rem/1.6 ui-monospace,monospace;white-space:pre-line;margin-top:.5rem}
footer{color:var(--muted);margin-top:1.4rem}
@media(max-width:32rem){button:not(#logout){width:100%}header>div,main{padding-left:1rem;padding-right:1rem}header span{display:none}}
</style>
<script defer src="/c52/client.js"></script></head><body>
<header><div>
<svg aria-hidden="true" width="31" height="31" viewBox="0 0 32 32" fill="none" stroke="#8fe4bf" stroke-width="3" stroke-linejoin="round">
<path d="M2 10 16 3 30 10 16 17Z M2 16 16 23 30 16 M2 22 16 29 30 22"/></svg>
<strong>STRATA</strong><span>Owner access</span><button type="button" id="logout" hidden>Sign out</button></div></header>
<main>
<small>CHAMPION · C52/53</small>
<h1>C52/53 stake</h1>
<p>Your saved stake loads after sign-in. To change it, enter an amount, select Review change and confirm the terms.</p>
<p role="status" aria-live="polite" id="status">Connecting to the approval service…</p>
<noscript>This page needs JavaScript to verify your account and display your settings.</noscript>
<form class="card" id="login" method="post" hidden>
<h2>Sign in to Strata</h2>
<p>This review needs a fresh sign-in and a code from your authenticator.</p>
<label>Email<input type="email" id="email" autocomplete="username" required></label>
<label>Password<input type="password" id="password" autocomplete="current-password" required></label>
<button type="submit" id="signin">Continue</button></form>
<form class="card" id="mfa" method="post" hidden>
<h2>Verify your identity</h2>
<label>Authenticator<select id="factor" required></select></label>
<label>Six-digit code<input id="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required></label>
<button type="submit" id="verify">Verify code</button></form>
<div id="lookup" hidden>
<input type="hidden" id="account" autocomplete="off">
${heldOwnerMarkup}
<details class="card" id="runPanel" hidden>
<summary>Only after ARM is ready · Direct rounding</summary>
<p>Use this step only when the Strata dashboard shows READY for C52/53. It cannot save your stake or arm your account.</p>
<button type="button" id="preview" disabled>Review armed run</button>
<div id="review" hidden>
<p id="evidence"></p>
<details><summary>Run and verification details</summary><p id="identifiers"></p></details>
<p id="clock" role="timer"></p>
<div id="decision" hidden>
<label><input type="checkbox" id="ack" autocomplete="off">I checked this account, its Direct membership and the
<a href="https://docs.kalshi.com/getting_started/fee_rounding" target="_blank" rel="noreferrer noopener">rounding rules</a>.
I approve Direct rounding for this run only.</label>
<button type="button" id="approve" disabled>Approve Direct rounding</button>
</div></div>
<p id="runStatus" role="status" aria-live="polite"></p>
</details></div>
<footer>This page cannot place orders. ARM and START are separate actions in Strata.</footer>
</main></body></html>`;
}
