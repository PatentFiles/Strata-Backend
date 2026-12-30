export type ReadinessErrorClassification = {
  retryable: boolean;
  stage: string | null;
  code: string;
};
export function classifyReadinessError(error: unknown): ReadinessErrorClassification;
