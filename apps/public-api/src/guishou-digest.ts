import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadEnvironment } from '@qigong/config';
import { createPool, withRequestContext, type Pool } from '@qigong/database';
import { z } from 'zod';

const count = z.int().nonnegative();
const trend = z
  .array(z.strictObject({ day: z.iso.date(), checked: count, full: count }))
  .min(1)
  .max(7);
const job = z.strictObject({
  ticket: z.uuid(),
  recipient: z.string().regex(/^[1-9]\d{0,19}$/),
  previous: trend.nullable(),
  report: z.strictObject({
    day: z.iso.date(),
    dayNumber: z.int().positive(),
    scope: z.literal('all-active-v1'),
    members: count,
    added: count,
    checked: count,
    full: count,
    partial: count,
    other: count,
    perfect: count,
    awarded: count,
    interrupted: count,
    never: count,
    runs: z.record(z.string().regex(/^(?:[1-9]|1[0-8])$/), count),
    trend
  })
});
type Job = z.infer<typeof job>;
export function formatGuishou(
  { report: r, previous }: Pick<Job, 'report' | 'previous'>,
  preview: boolean
) {
  const rate = (n: number) => (r.members ? `${((100 * n) / r.members).toFixed(1)}%` : '—');
  const width = Math.max(1, ...r.trend.map((x) => x.full));
  const lines = [
    `${preview ? '【驗收】' : ''}🐢 龜壽功｜${r.day} 每日戰報`,
    `自 12/13 起第 ${r.dayNumber} 天 · 目標連續 18 天`,
    '',
    '👥 全平台・全地區',
    `目前有效學員 ${r.members} 人`,
    `當日首次核准加入 ${r.added} 人`,
    '',
    '✅ 練功狀況',
    `打卡 ${r.checked} 人（${rate(r.checked)}）｜未打卡 ${r.members - r.checked} 人`,
    `三項全練 ${r.full} 人（${rate(r.full)}）`,
    `部分完成 ${r.partial} 人｜只練其他功法 ${r.other} 人`,
    '',
    '🏅 18 天挑戰',
    `首日起全勤 ${r.perfect} 人｜目前已獲章 ${r.awarded} 人`,
    ...Object.entries(r.runs)
      .reverse()
      .map(([k, n]) => `連續 ${k}${k === '18' ? ' 天以上' : ' 天'}：${n} 人`),
    `已中斷 ${r.interrupted} 人｜尚未完整練過 ${r.never} 人`,
    '',
    '📈 近七日｜全練／打卡',
    ...r.trend.map(
      (x) =>
        `${x.day.slice(5).replace('-', '/')} ${'█'.repeat(x.full ? Math.max(1, Math.round((10 * x.full) / width)) : 0)} ${x.full}／${x.checked}`
    )
  ];
  const corrections: string[] = [];
  for (const row of r.trend) {
    const old = previous?.find((x) => x.day === row.day);
    if (old && (old.full !== row.full || old.checked !== row.checked))
      corrections.push(
        `${row.day.slice(5)}：${old.full}／${old.checked} → ${row.full}／${row.checked}`
      );
  }
  if (corrections.length) lines.push('', '📝 近期修正（含補登或有效學員變動）', ...corrections);
  const prior = r.trend.at(-2);
  const alerts: string[] = [];
  if (r.partial) alerts.push(`${r.partial} 人未練齊鳳翔與龜縮、八卦功、乾坤功，當日不計入挑戰。`);
  if (prior && r.full < prior.full * 0.9) alerts.push('完整練功人數較前日下降超過 10%。');
  if (r.interrupted) alerts.push('中斷後仍可重新累積連續 18 天。');
  if (alerts.length) lines.push('', '💡 營運提醒', ...alerts);
  lines.push(
    '',
    '各日依練功日期統計，分母為發報時全系統有效學員，含後來加入者。獲章人數以發報時為準。'
  );
  return lines.join('\n');
}

export async function sendGuishou(
  token: string,
  item: Job,
  preview: boolean,
  transport = fetch,
  stillAuthorized: () => Promise<boolean> = () => Promise.resolve(true)
) {
  const text = formatGuishou(item, preview);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (!(await stillAuthorized())) return 'rejected';
      const response = await transport(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: item.recipient, text, protect_content: true }),
        signal: AbortSignal.timeout(5000)
      });
      const body: unknown = await response.json();
      if (
        response.ok &&
        z
          .object({
            ok: z.literal(true),
            result: z.object({
              message_id: z.int(),
              chat: z.object({ id: z.int(), type: z.literal('private') })
            })
          })
          .safeParse(body)
          .data?.result.chat.id.toString() === item.recipient
      )
        return 'accepted';
      const rejection = z
        .object({
          ok: z.literal(false),
          error_code: z.literal(response.status),
          parameters: z.object({ retry_after: z.int().positive() }).optional()
        })
        .safeParse(body);
      if (!rejection.success || response.status < 400 || response.status >= 500) return 'unknown';
      const wait = rejection.data.parameters?.retry_after;
      if (response.status !== 429 || attempt !== 0 || !wait || wait > 5) return 'rejected';
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    } catch {
      return 'unknown';
    }
  }
  return 'rejected';
}

export async function deliverGuishou(pool: Pool, token: string, preview: boolean) {
  const query = (sql: string, args: unknown[]) =>
    withRequestContext(pool, 'qigong_worker_runtime', { requestId: randomUUID() }, (client) =>
      client.query<{ value: unknown }>(sql, args)
    );
  // Commit a unique reservation before making any external request. Never reclaim an uncertain send.
  const claimed = await query('SELECT ops.claim_guishou_digest($1) AS value', [preview]);
  if (claimed.rows[0]?.value === null) return 'skipped';
  const item = job.parse(claimed.rows[0]?.value);
  const outcome = await sendGuishou(token, item, preview, fetch, async () => {
    const target = await query('SELECT ops.check_guishou_target($1) AS value', [item.ticket]);
    return target.rows[0]?.value === item.recipient;
  });
  const finished = await query('SELECT ops.finish_guishou_digest($1,$2) AS value', [
    item.ticket,
    outcome
  ]);
  if (finished.rows[0]?.value !== true) throw Error('digest finish failed');
  return outcome;
}

async function run() {
  const mode = z.enum(['--preview', '--daily']).parse(process.argv[2]);
  const token = z
    .string()
    .regex(/^\d+:[A-Za-z0-9_-]{35,}$/)
    .parse(process.env.TELEGRAM_ONBOARDING_BOT_TOKEN);
  const pool = createPool(loadEnvironment(process.env));
  pool.on('error', () => {
    process.exitCode = 1;
  });
  try {
    const outcome = await deliverGuishou(pool, token, mode === '--preview');
    console.info('guishou_digest', outcome);
    if (outcome !== 'accepted') process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  void run().catch(() => {
    console.error('guishou_digest_failed');
    process.exitCode = 1;
  });
