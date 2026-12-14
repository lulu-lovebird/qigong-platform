const channels = ['line', 'telegram', 'whatsapp'] as const;
const stages = ['claim', 'claimed_wait', 'eligibility', 'send', 'finish'] as const;
const outcomes = [
  'ok',
  'database_error',
  'not_allowed',
  'invalid_payload',
  'lease_not_accepted',
  'failure_recorded',
  'rate_limited',
  'timeout_unconfirmed',
  'transport_unconfirmed',
  'response_unconfirmed',
  'provider_unavailable',
  'provider_rejected',
  'delivery_error'
] as const;
type Channel = (typeof channels)[number];
type Stage = (typeof stages)[number];
type Outcome = (typeof outcomes)[number];
type ProviderFailure = Extract<
  Outcome,
  | 'rate_limited'
  | 'timeout_unconfirmed'
  | 'transport_unconfirmed'
  | 'response_unconfirmed'
  | 'provider_unavailable'
  | 'provider_rejected'
>;

export const retryHintSeconds = (value: unknown): number | undefined => {
  const seconds = typeof value === 'string' && /^\d{1,5}$/.test(value) ? Number(value) : value;
  return typeof seconds === 'number' &&
    Number.isSafeInteger(seconds) &&
    seconds >= 0 &&
    seconds <= 86400
    ? seconds
    : undefined;
};

export class ReceiptProviderError extends Error {
  constructor(
    readonly reason: ProviderFailure,
    readonly confirmedParts = 0,
    readonly retryAfterSeconds?: number,
    channel: 'telegram' | 'line' = 'telegram'
  ) {
    super(
      channel === 'line' ? 'LINE practice delivery failed' : 'Telegram practice delivery failed'
    );
  }
}

export const receiptTransportFailure = (error: unknown) => {
  const name = error instanceof Error ? error.name : '';
  return name === 'TimeoutError' || name === 'AbortError'
    ? 'timeout_unconfirmed'
    : 'transport_unconfirmed';
};

// No raw exceptions, receipt IDs, destinations, content, URLs or credentials reach the sink.
export const logReceiptStage = (
  channel: Channel,
  stage: Stage,
  started: number,
  outcome: Outcome,
  details?: { claimed?: number; provider?: ReceiptProviderError }
): void => {
  if (!channels.includes(channel) || !stages.includes(stage) || !outcomes.includes(outcome)) return;
  const durationMs = Math.round(performance.now() - started);
  if (!Number.isSafeInteger(durationMs) || durationMs < 0) return;
  const claimed = details?.claimed;
  const parts = details?.provider?.confirmedParts;
  const retryAfter =
    outcome === 'rate_limited' ? retryHintSeconds(details?.provider?.retryAfterSeconds) : undefined;
  try {
    console.log(
      JSON.stringify({
        event: 'practice_receipt_stage',
        channel,
        stage,
        outcome,
        durationMs,
        ...(claimed !== undefined && Number.isInteger(claimed) && claimed >= 1 && claimed <= 20
          ? { claimed }
          : {}),
        ...(parts !== undefined && Number.isInteger(parts) && parts >= 0 && parts <= 4
          ? { confirmedParts: parts, partial: parts > 0 }
          : {}),
        ...(retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter })
      })
    );
  } catch {
    // Diagnostics must not change the existing claim/finish workflow.
  }
};

export const observeReceiptClaim = async <Result extends { rows: unknown[] }>(
  channel: Channel,
  claim: () => Promise<Result>
): Promise<Result> => {
  const started = performance.now();
  try {
    const result = await claim();
    if (result.rows.length)
      logReceiptStage(channel, 'claim', started, 'ok', { claimed: result.rows.length });
    return result;
  } catch (error) {
    logReceiptStage(channel, 'claim', started, 'database_error');
    throw error;
  }
};

export const observeReceiptGate = async <Result>(
  channel: Channel,
  stage: 'eligibility' | 'finish',
  run: () => Promise<Result>,
  accepted: (result: Result) => boolean,
  status: 'ok' | 'failure_recorded' = 'ok'
): Promise<Result> => {
  const started = performance.now();
  try {
    const result = await run();
    logReceiptStage(
      channel,
      stage,
      started,
      accepted(result) ? status : stage === 'eligibility' ? 'not_allowed' : 'lease_not_accepted'
    );
    return result;
  } catch (error) {
    logReceiptStage(channel, stage, started, 'database_error');
    throw error;
  }
};
