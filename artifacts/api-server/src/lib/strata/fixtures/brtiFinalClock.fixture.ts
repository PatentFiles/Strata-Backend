import {isCurrentDecisionBrti as check, type DecisionBrtiEvent} from "../../brtiDecisionPublisher";

type Observation = (event: DecisionBrtiEvent, at: number, eligible: boolean) => void;
let observe: Observation | undefined;
export function recordFinalBrtiCheck(callback: Observation | undefined) { observe = callback; }

export function isCurrentDecisionBrti(event: DecisionBrtiEvent): boolean {
  if (!observe) return check(event);
  // Sample wall time once for this synchronous check and its test receipt.
  const now = Date.now, at = now();
  let eligible: boolean;
  try {
    Date.now = () => at;
    eligible = check(event);
  } finally {
    Date.now = now;
  }
  observe(event, at, eligible);
  return eligible;
}
