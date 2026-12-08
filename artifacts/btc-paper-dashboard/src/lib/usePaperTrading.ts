import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@clerk/react';
import { readBrtiDisplayTick, type BrtiDisplayTick } from './brtiDisplay';
import {
  fetchOpenKxbtc15mMarket,
  type KalshiMarket,
} from './marketData';
import {
  type ModelState,
  type PaperPosition,
  type StrategySnapshot,
} from './strategy';
import type { HistoryStore } from './useHistoryStore';

export type EvaluationActivity = {
  at: number;
  state: ModelState | 'DATA ERROR';
  reason: string;
  buffer: number | null;
};

export type ForwardProgress = {
  marketPolls: number;
  evaluations: number;
  windowsObserved: number;
  passCount: number;
  watchCount: number;
  scoutTriggers: number;
  confirmTriggers: number;
  lastQualifyingTriggerAt: number | null;
  recentEvaluations: EvaluationActivity[];
};

export type PaperTradingState = {
  market: KalshiMarket | null;
  btcPrice: number | null;
  btcUpdatedAt: number | null;
  velocity: number | null;
  strategy: StrategySnapshot;
  history: PaperPosition[];
  activePosition: PaperPosition | null;
  completedTests: number;
  wins: number;
  losses: number;
  winRate: number;
  averageWin: number;
  averageLoss: number;
  expectancy: number;
  cumulativePnl: number;
  brtiStatus: 'connecting' | 'open' | 'closed' | 'error';
  marketLoading: boolean;
  marketError: string | null;
  marketUpdatedAt: number | null;
  lastPollAttemptAt: number | null;
  lastEvaluationAt: number | null;
  triggerLatestCycle: boolean;
  lastTriggerAt: number | null;
  progress: ForwardProgress;
};

const emptyStrategy: StrategySnapshot = {
  state: 'WATCH',
  dataError: true,
  direction: null,
  buffer: null,
  velocity: null,
  marketPrice: null,
  position: null,
  crossId: 0,
  note: 'Browser strategy paused: BRTI snapshots are display-only; saved history is unchanged.',
};

const emptyProgress: ForwardProgress = {
  marketPolls: 0,
  evaluations: 0,
  windowsObserved: 0,
  passCount: 0,
  watchCount: 0,
  scoutTriggers: 0,
  confirmTriggers: 0,
  lastQualifyingTriggerAt: null,
  recentEvaluations: [],
};

export function usePaperTrading(store: HistoryStore): PaperTradingState {
  const [market, setMarket] = useState<KalshiMarket | null>(null);
  const {isSignedIn,userId,getToken}=useAuth();
  const [reference,setReference]=useState<{owner:string;tick:BrtiDisplayTick}|null>(null);
  const [feedState,setFeedState]=useState<'connecting'|'closed'|'error'>('connecting');
  const [clock,setClock]=useState(Date.now);
  const history=store.paper;
  const [marketLoading, setMarketLoading] = useState(true);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [marketUpdatedAt, setMarketUpdatedAt] = useState<number | null>(null);
  const [lastPollAttemptAt, setLastPollAttemptAt] = useState<number | null>(null);
  const [progress, setProgress] = useState<ForwardProgress>(emptyProgress);
  const observedWindowTickersRef = useRef(new Set<string>());
  const marketFetchAbortRef = useRef<AbortController | null>(null);
  const recordObservedWindow = useCallback((ticker: string) => {
    if (observedWindowTickersRef.current.has(ticker)) return;
    observedWindowTickersRef.current.add(ticker);
    setProgress((current) => ({
      ...current,
      windowsObserved: current.windowsObserved + 1,
    }));
  }, []);

  const refreshMarket = useCallback(async () => {
    marketFetchAbortRef.current?.abort();
    setLastPollAttemptAt(Date.now());
    setProgress((current) => ({ ...current, marketPolls: current.marketPolls + 1 }));
    const controller = new AbortController();
    marketFetchAbortRef.current = controller;
    try {
      const nextMarket = await fetchOpenKxbtc15mMarket(controller.signal);
      if(controller.signal.aborted)return;
      setMarket(nextMarket);
      setMarketUpdatedAt(nextMarket.fetchedAt);
      recordObservedWindow(nextMarket.ticker);
      setMarketError(null);
    } catch (error) {
      if (controller.signal.aborted) return;
      setMarketError(
        error instanceof Error ? error.message : 'Unable to read Kalshi market data',
      );
    } finally {
      if (!controller.signal.aborted) setMarketLoading(false);
    }
  }, [recordObservedWindow]);

  useEffect(() => {
    void refreshMarket();
    const timer = window.setInterval(() => void refreshMarket(), 5_000);
    return () => {
      window.clearInterval(timer);
      marketFetchAbortRef.current?.abort();
    };
  }, [refreshMarket]);

  useEffect(() => {
    if(!isSignedIn||!userId)return;
    const controller=new AbortController();
    let busy=false;
    const update=async()=>{
      if(busy||controller.signal.aborted)return;
      busy=true;
      try{
        const token=await getToken();
        if(controller.signal.aborted)return;
        if(!token)throw Error('BRTI sign-in unavailable');
        const response=await fetch('/api/forward-test/settlement-reference',{
          method:'GET',headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'error',signal:controller.signal,
        });
        if(!response.ok)throw Error('BRTI reference unavailable');
        const payload:unknown=await response.json();
        if(controller.signal.aborted)return;
        const now=Date.now();
        const tick=readBrtiDisplayTick(payload,now);
        setClock(now);
        setReference(tick?{owner:userId,tick}:null);
        setFeedState('closed');
      }catch{
        if(!controller.signal.aborted){setReference(null);setFeedState('error');}
      }finally{busy=false;}
    };
    void update();
    const poll=window.setInterval(()=>void update(),5000);
    const freshness=window.setInterval(()=>setClock(Date.now()),250);
    return ()=>{controller.abort();window.clearInterval(poll);window.clearInterval(freshness);};
  },[isSignedIn,userId,getToken]);
  const tick=isSignedIn&&reference&&reference.owner===userId&&
    clock>=reference.tick.time&&clock-reference.tick.time<=3000?reference.tick:null;
  const brtiStatus=!isSignedIn?'error':tick?'open':feedState;

  const completedTests = store.metrics?.paper.completed ?? 0;
  const wins = store.metrics?.paper.wins ?? 0;
  const losses = store.metrics?.paper.losses ?? 0;
  const cumulativePnl = store.metrics?.paper.cumulativePnl ?? 0;
  const winRate = store.metrics?.paper.winRate ?? 0;
  const averageWin = store.metrics?.paper.averageWin ?? 0;
  const averageLoss = store.metrics?.paper.averageLoss ?? 0;
  const expectancy = store.metrics?.paper.expectancy ?? 0;

  return {
    market,
    btcPrice:tick?.price??null,
    btcUpdatedAt:tick?.time??null,
    velocity:null,
    strategy:emptyStrategy,
    history,
    activePosition:null,
    completedTests,
    wins,
    losses,
    winRate,
    averageWin,
    averageLoss,
    expectancy,
    cumulativePnl,
    brtiStatus,
    marketLoading,
    marketError,
    marketUpdatedAt,
    lastPollAttemptAt,
    lastEvaluationAt:null,
    triggerLatestCycle:false,
    lastTriggerAt:null,
    progress,
  };
}

export type { ModelState, PaperPosition };