import { describe, it, expect, vi } from 'vitest';
import { formatGuishou, sendGuishou } from '../src/guishou-digest.js';
const item = {
  ticket: 'synthetic',
  recipient: '12345',
  previous: [{ day: '2026-12-13', full: 0, checked: 0 }],
  report: {
    day: '2026-12-14',
    dayNumber: 2,
    scope: 'all-active-v1' as const,
    members: 3,
    added: 2,
    checked: 2,
    full: 1,
    partial: 1,
    other: 0,
    perfect: 1,
    awarded: 0,
    interrupted: 1,
    never: 1,
    runs: { '2': 1 },
    trend: [
      { day: '2026-12-13', full: 2, checked: 2 },
      { day: '2026-12-14', full: 1, checked: 2 }
    ]
  }
};
describe('private course digest', () => {
  it('renders only aggregates with recalculation notes and separate preview label', () => {
    const message = formatGuishou(item, true);
    for (const fragment of [
      '【驗收】',
      '全平台・全地區',
      '目前有效學員 3 人',
      '當日首次核准加入 2 人',
      '66.7%',
      '連續 2 天：1 人',
      '12-13：0／0 → 2／2',
      '下降超過',
      '三項全練 1 人'
    ])
      expect(message).toContain(fragment);
    expect(message).not.toContain(item.recipient);
    expect(message).not.toMatch(/名冊|匹配/);
    expect(formatGuishou(item, false)).not.toContain('驗收');
  });
  it('only acknowledges the pinned private chat', async () => {
    const transport = vi.fn(async () =>
      Response.json({ ok: true, result: { message_id: 1, chat: { type: 'private', id: 12345 } } })
    );
    expect(await sendGuishou('fake', item, true, transport)).toBe('accepted');
    expect(transport).toHaveBeenCalledOnce();
    expect(
      await sendGuishou('fake', item, true, async () =>
        Response.json({ ok: true, result: { message_id: 1, chat: { type: 'private', id: 999 } } })
      )
    ).toBe('unknown');
  });
  it('never replays ambiguous outcomes', async () => {
    const transport = vi.fn(async () => {
      throw Error('synthetic');
    });
    expect(await sendGuishou('fake', item, false, transport)).toBe('unknown');
    expect(transport).toHaveBeenCalledOnce();
    expect(
      await sendGuishou('fake', item, false, async () =>
        Response.json({ ok: false, error_code: 403 }, { status: 403 })
      )
    ).toBe('rejected');
  });
});
