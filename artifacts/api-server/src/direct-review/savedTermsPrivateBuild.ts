import { isDeepStrictEqual } from "node:util";
import { BUILD_PROVENANCE } from "../lib/buildProvenance";
import { isUser, isDigest, policyDigest, retainedDiagnostic } from "../lib/strata/directRoundingReviewEvidence";
import { stagedService } from "./stagedService";
import type { SavedStakeReviewPort } from "./savedStakeReviewTransaction";

declare const __STRATA_PRIVATE_OWNER_BUILD__: boolean;
type Scope = Parameters<Awaited<ReturnType<SavedStakeReviewPort['checkout']>>['verifiedFor']>[0];
type Build = typeof BUILD_PROVENANCE;

// One kind of non-executing proof. These are the digests of the function
// bodies in saved-terms-reader.review.sql and saved-terms-evidence.review.sql.
// No environment input can select another gate, claim or secret.
const evidenceOnly = Object.freeze({
  login:'strata_saved_terms_reader_v1',
  writer:'strata_saved_terms_sealer_v1',
  gate:'strata_saved_terms_review.review',
  gateHash:'543e086e25b31ddeb631c72da4fce0e74cc180283d9d55137b053f327e21e2da',
  terms:'private.strata_owner_saved_terms_v1',
  seals:'strata_saved_terms_review.attested',
  immutabilityHash:'560c6b35a09d150a143294cb7905b0eb7d8ee60e8f0d32bd0bfbd4c3a0a7afa6',
});

// An identity check only. The caller still verifies the server certificate,
// dedicated login, catalog, current custody and original committed SAVE on
// the same authenticated transaction. This cannot grant a worker permission.
export function matchesPrivateEvidenceBuild(scope:Scope, b:Build, env:NodeJS.ProcessEnv) {
  if (!b || b.version!=='STRATA_BUILD_V1' || b.provenance!=='git-at-build' ||
      b.dirty!==false || b.executionAuthority!=='NONE' || !isDigest(b.sourceSha256) ||
      !b.tree || !b.revision || !/^[a-f0-9]{40}$/.test(b.tree) || !/^[a-f0-9]{40}$/.test(b.revision) ||
      !isUser(scope.custodyId) || !isDigest(scope.backendDigest) || scope.backendDigest===b.sourceSha256 ||
      env.NODE_ENV!=='production' || env.RAILWAY_GIT_REPO_OWNER!=='PatentFiles' ||
      env.RAILWAY_GIT_REPO_NAME!=='Strata-Backend' || env.RAILWAY_GIT_BRANCH!=='main' ||
      env.RAILWAY_GIT_COMMIT_SHA!==b.revision || !isUser(env.RAILWAY_DEPLOYMENT_ID) ||
      env.STRATA_DIRECT_REVIEW_CUSTODY_ID!==scope.custodyId || env.STRATA_DIRECT_OWNER_REVIEW_ENABLED!=='true' ||
      env.RAILWAY_SERVICE_ID!==stagedService.serviceId || env.RAILWAY_PROJECT_ID!==stagedService.projectId ||
      env.RAILWAY_ENVIRONMENT_ID!==stagedService.environmentId ||
      ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'].some(k=>env[k]!=='false') ||
      Object.keys(env).some(k=>/^(?:PG|KALSHI_|DATABASE_URL|V13_DISPOSABLE_DATABASE_URL|SUPABASE_SERVICE_ROLE|NODE_TLS_REJECT_UNAUTHORIZED|NODE_OPTIONS)/.test(k))) return false;
  const expected = {...stagedService,mode:'OWNER_ONLY',issuerRevision:b.revision,
    issuerSourceDigest:b.sourceSha256,documentationPolicyDigest:policyDigest,
    diagnostic:retainedDiagnostic};
  // jsonb can reorder object keys. Reject extra keys and type changes at any depth.
  return scope.tree===b.tree && isDeepStrictEqual(scope.binding,expected);
}

export function privateEvidenceContract(scope:Scope) {
  return typeof __STRATA_PRIVATE_OWNER_BUILD__!=='undefined' && __STRATA_PRIVATE_OWNER_BUILD__===true &&
    matchesPrivateEvidenceBuild(scope,BUILD_PROVENANCE,process.env) ? evidenceOnly : null;
}
