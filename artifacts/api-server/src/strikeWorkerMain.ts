import { createServer } from "node:http";
import { strikeExecutionAuthorized, strikeLiveEnabled } from "./lib/strike/v4/activation";
import { startStrikeRuntimeIfAuthorized, strikeWorkerState } from "./lib/strike/v4/worker";

const port = Number(process.env.PORT || 8080);
if (!Number.isInteger(port) || port <= 0) throw new Error("strike_worker_port_invalid");

// Order execution for upgraded Warren lives on the Warren owner service.
// This process stays a health endpoint so two workers cannot trade one account.
const started = { mode: "DISABLED" as const, workerStarted: false as const, reason: "STRIKE_EXECUTION_HOSTED_BY_WARREN_SERVICE", ordersSubmitted: 0 as const };
void startStrikeRuntimeIfAuthorized;
void strikeExecutionAuthorized;
const server = createServer((req, res) => {
  if (req.method !== "GET" || (req.url !== "/healthz" && req.url !== "/health")) {
    res.writeHead(404, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: "not_found" }));
    return;
  }
  const state = strikeWorkerState();
  const body = {
    role: "STRIKE_WORKER",
    mode: started.mode,
    liveEnabled: strikeLiveEnabled(),
    executionAuthorized: strikeExecutionAuthorized(),
    workerStarted: started.workerStarted,
    cycles: state?.cycles ?? 0,
    lastReason: state?.lastReason ?? started.reason,
    ordersSubmitted: 0,
    financialWrites: 0,
    credentialsStored: false,
  };
  res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
});
server.listen(port, "0.0.0.0");
