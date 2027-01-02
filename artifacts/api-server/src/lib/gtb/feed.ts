import {automatic} from "./automatic";
import { GTB, USD, flat, plan, risk, type Tape } from "./engine";
import { fetchPublicMarket, buildMarketInput, type BrtiTick } from "../strike/v4/marketFeed";
import { intelligence } from "../strike/v4/market";
import { strikeLiveBrtiTicks } from "../strike/v4/liveBrtiBuffer";

export type Observation = {
  tape: Tape; brti: number; strike: number; observedSamples: number;
};
export type Feed = () => Promise<Observation | string>;

// Independent sizing and quoting. Share the existing benchmark and Kalshi read quota only.
export async function readMarket(
  read = fetchPublicMarket, ticks: () => BrtiTick[] = strikeLiveBrtiTicks, clock = Date.now,
): Promise<Observation | string> {
  if (ticks().length < 121) return "BRTI_WARMUP";
  const listing = await read(fetch, { attempts: 1 });
  if (!listing.ok) return listing.reason;
  const samples = ticks().slice(-121);
  const now = clock();
  const last = samples.at(-1);
  if (!last || samples.length !== 121) return "BRTI_WARMUP";
  if (last.sourceAtMs > now || last.receivedAtMs > now ||
      now-last.sourceAtMs > GTB.maxSourceAgeMs || now-last.receivedAtMs > GTB.maxSourceAgeMs ||
      samples.some((v,i)=>i>0 && Math.abs(v.sourceAtMs-samples[i-1]!.sourceAtMs-1000)>500))
    return "STALE_REFERENCE";
  const frame = buildMarketInput({...listing, nowMs:now, ticks:samples, seq:1});
  if (!frame.ok) return frame.reason;
  const v = intelligence(frame.market);
  const brti = Number(last.priceUsd);
  const prior = samples.slice().reverse().find(t=>last.sourceAtMs-t.sourceAtMs>=5000);
  if (!prior || !(Number(prior.priceUsd)>0)) return "STALE_REFERENCE";
  const tape: Tape = {
    market:listing.ticker, closeMs:listing.closeMs, bookMs:listing.bookReceivedMs, sourceMs:last.sourceAtMs,
    yesBid:USD-v.noAskMicros, noBid:USD-v.yesAskMicros,
    yesDepth:Math.floor(v.book.yesBids[0]!.quantityHundredths/100),
    noDepth:Math.floor(v.book.noBids[0]!.quantityHundredths/100),
    fairYes:Math.round(v.yesProbability*USD), uncertainty:Math.ceil(v.uncertainty*USD),
    adverseYes:Math.trunc(v.continuationYesDelta*USD),
    moveBps:Math.round((brti/Number(prior.priceUsd)-1)*1000000)/100,
  };
  if (!Object.values(tape).every(v=>typeof v==="string"||Number.isFinite(v))) return "INVALID_BOOK";
  return {tape,brti,strike:Number(listing.targetUsd),observedSamples:v.observedSamples};
}

// Never cache an owner or a budget. Bound polling across tabs and users to one in-flight read.
export function sharedFeed(read: Feed = readMarket, clock=Date.now): Feed {
  let active: Promise<Observation|string> | undefined;
  let next = 0;
  return () => {
    if (!active || clock()>=next) {
      next=Infinity;
      active=Promise.resolve().then(read).catch(()=>"MARKET_UNAVAILABLE")
        .finally(()=>{next=clock()+650;});
    }
    return active;
  };
}
export function assessMarket(observation: Observation|string, budgetCents: number, now: number) {
  if (!Number.isSafeInteger(budgetCents)||budgetCents<1||budgetCents>100_000_000) throw Error("gtb_invalid_budget");
  const base={id:GTB.id,version:GTB.version,execution:"NONE" as const,asOfMs:now,budgetCents};
  if (typeof observation==="string") return {...base,state:"WAIT",reason:observation,market:null} as const;
  // A standalone initial allocation calculation. Never treat the entered amount as a verified balance.
  const {tape}=observation;
  const stake=BigInt(budgetCents)*10000n;
  const budget={stake,cash:stake,portfolioRoom:stake};
  const inventory=flat(tape.market);
  const result=plan(tape,inventory,budget,now,GTB.costAllowanceMicros);
  if (result.reason==="STALE"||result.reason==="INVALID_BOOK")
    return {...base,state:"WAIT",reason:result.reason,market:null} as const;
  const bids=automatic(tape,inventory,{...budget,spent:0n,yesPaid:0n,noPaid:0n},now);
  const bound=risk({...inventory,pending:bids},budget);
  if(result.action==="QUOTE"&&!bids.length){result.action="WAIT";result.reason="NO_SIZE";}
  return {...base,state:result.action,reason:result.reason,market:tape.market,
    closeMs:tape.closeMs,bookMs:tape.bookMs,sourceMs:tape.sourceMs,
    observedSamples:observation.observedSamples,brti:observation.brti,strike:observation.strike,
    fairYes:tape.fairYes,uncertainty:tape.uncertainty,moveBps:tape.moveBps,
    yesBid:tape.yesBid,noBid:tape.noBid,bids,
    reserveMicros:Number(bound.reserve),lossMicros:Number(bound.worst),
    costAllowanceMicros:GTB.costAllowanceMicros} as const;
}
