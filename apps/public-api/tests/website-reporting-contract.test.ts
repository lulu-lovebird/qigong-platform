import { describe, expect, it } from 'vitest';
import {
  websiteAchievementPath,
  websiteReportingErrorResponse,
  websiteReportingInputs as inputs,
  websiteReportingResponses as responses
} from '../src/website-reporting-contract.js';

const range = { from: '2026-11-01', until: '2026-12-01' };
const requestId = '20000000-0000-4000-8000-000000000001';
const frame = { schemaVersion: 1, requestId, asOf: '2026-12-01T01:00:00Z', nextCursor: null };
const personalWindow = { ...range, timezone: 'Asia/Taipei' };
const reportWindow = { ...personalWindow, region: null };
const email = 'learner@example.invalid';
const achievement = { code: 'monthly-practice', version: 1, title: '本月練功' };
const personal = {
  matched: true as const,
  window: personalWindow,
  today: {
    date: '2026-11-30',
    checkedIn: true,
    checkinCount: 1,
    minutes: 11,
    methods: [{ code: 'dayan_chu', title: '大雁初級', minutes: 11 }]
  },
  week: {
    start: '2026-11-30',
    end: '2026-12-06',
    checkinDays: 1,
    minutes: 11,
    days: [
      { date: '2026-11-30', checkedIn: true, minutes: 11 },
      { date: '2026-12-01', checkedIn: false, minutes: 0 },
      { date: '2026-12-02', checkedIn: false, minutes: 0 },
      { date: '2026-12-03', checkedIn: false, minutes: 0 },
      { date: '2026-12-04', checkedIn: false, minutes: 0 },
      { date: '2026-12-05', checkedIn: false, minutes: 0 },
      { date: '2026-12-06', checkedIn: false, minutes: 0 }
    ]
  },
  streaks: { currentStreak: 1, maxStreak: 4 },
  cumulative: {
    checkinCount: 12,
    checkinDays: 12,
    minutes: 413,
    firstCheckinDate: '2026-10-12',
    lastCheckinDate: '2026-11-30'
  },
  frequentMethods: [{ code: 'dayan_chu', title: '大雁初級', days: 12, minutes: 132 }],
  achievements: [{ ...achievement, period: '2026-11', earnedAt: frame.asOf }],
  achievementsTruncated: false,
  annualReview: {
    year: 2026,
    checkinDays: 12,
    minutes: 413,
    methods: [{ code: 'dayan_chu', title: '大雁初級', days: 12, minutes: 132 }]
  },
  summary: { checkinCount: 12, checkinDays: 12, minutes: 413 },
  records: [
    {
      date: range.from,
      checkinCount: 1,
      minutes: 11,
      methods: [{ code: 'dayan_chu', title: '大雁初級', minutes: 11 }]
    }
  ]
};

describe('Website reporting wire contract', () => {
  it('requires explicit valid half-open date ranges up to 366 days', () => {
    expect(inputs.overview.safeParse({ from: '2024-01-01', until: '2025-01-01' }).success).toBe(
      true
    );
    expect(inputs.overview.safeParse({ from: '2024-01-01', until: '2025-01-02' }).success).toBe(
      false
    );
    for (const patch of [
      { from: '0000-01-01' },
      { from: '2026-11-31' },
      { from: range.until },
      { until: '2026-10-01' },
      { until: undefined },
      { timezone: 'UTC' },
      { region: 'taiwan' }
    ])
      expect(inputs.overview.safeParse({ ...range, ...patch }).success).toBe(false);
    expect(inputs.overview.parse({ ...range, region: requestId }).region).toBe(requestId);
  });

  it('validates GET pagination and identifier syntax without coercing ambiguous values', () => {
    for (const schema of [inputs.leaderboard, inputs.achievements, inputs.achievementLeaderboard]) {
      expect(schema.parse(range).limit).toBe(20);
      expect(schema.parse({ ...range, limit: '50', cursor: 'next_2' }).limit).toBe(50);
      for (const limit of [0, '0', '51', 20, ' 20', '020', '2e1', ['20']])
        expect(schema.safeParse({ ...range, limit }).success).toBe(false);
      for (const cursor of ['', 'a==', 'a b', 'a'.repeat(513)])
        expect(schema.safeParse({ ...range, cursor }).success).toBe(false);
    }
    expect(inputs.methods.safeParse({ ...range, cursor: 'abc' }).success).toBe(false);
    expect(websiteAchievementPath.parse({ code: achievement.code }).code).toBe(achievement.code);
    expect(websiteAchievementPath.safeParse({ code: '../private' }).success).toBe(false);
  });

  it('takes optional POST email/range and integer limit without accepting region or identity overrides', () => {
    expect(inputs.learnerRecords.parse({}).limit).toBe(20);
    expect(
      inputs.learnerRecords.parse({ ...range, email: ' Learner+tag@EXAMPLE.invalid ', limit: 50 })
        .email
    ).toBe('learner+tag@example.invalid');
    expect(inputs.learnerRecords.safeParse({ from: range.from }).success).toBe(false);
    expect(inputs.learnerRecords.safeParse({ until: range.until }).success).toBe(false);
    for (const patch of [
      { email: 'not-an-email' },
      { limit: '20' },
      { limit: 51 },
      { region: requestId },
      { personId: requestId },
      { isSuperAdmin: true }
    ])
      expect(inputs.learnerRecords.safeParse({ ...range, email, ...patch }).success).toBe(false);
  });

  it('accepts aggregate responses, never returns hidden counts, and rejects pagination for overview', () => {
    const data = {
      window: reportWindow,
      totals: { status: 'available', checkinCount: 7, learnerCount: 5 },
      days: [{ date: range.from, totals: { status: 'suppressed' } }]
    };
    expect(responses.overview.safeParse({ ...frame, data }).success).toBe(true);
    expect(responses.overview.safeParse({ ...frame, data, nextCursor: 'more' }).success).toBe(
      false
    );
    expect(
      responses.overview.safeParse({
        ...frame,
        data: {
          ...data,
          days: [{ date: range.from, totals: { status: 'suppressed', learnerCount: 1 } }]
        }
      }).success
    ).toBe(false);
    expect(
      responses.methods.safeParse({
        ...frame,
        data: {
          window: reportWindow,
          items: [
            {
              code: 'practice',
              title: '練功',
              totals: { status: 'available', checkinCount: 3, learnerCount: 2 }
            }
          ]
        }
      }).success
    ).toBe(true);
    expect(
      responses.achievements.safeParse({
        ...frame,
        data: {
          window: reportWindow,
          items: [{ ...achievement, recipients: { status: 'suppressed' } }]
        }
      }).success
    ).toBe(true);
  });

  it('distinguishes ranked and unranked achievement lists and excludes internal identity fields', () => {
    const displayName = '雲雀';
    const data = {
      window: reportWindow,
      achievement,
      board: { mode: 'recipients', items: [{ displayName }] }
    };
    expect(responses.achievementLeaderboard.safeParse({ ...frame, data }).success).toBe(true);
    expect(
      responses.achievementLeaderboard.safeParse({
        ...frame,
        data: { ...data, board: { mode: 'ranked', items: [{ rank: 1, score: 10, displayName }] } }
      }).success
    ).toBe(true);
    expect(
      responses.achievementLeaderboard.safeParse({
        ...frame,
        data: { ...data, board: { ...data.board, items: [{ rank: 1, displayName }] } }
      }).success
    ).toBe(false);
    const ranked = { window: reportWindow, items: [{ rank: 1, displayName, checkinDays: 10 }] };
    expect(
      responses.leaderboard.safeParse({ ...frame, nextCursor: 'more', data: ranked }).success
    ).toBe(true);
    expect(
      responses.leaderboard.safeParse({
        ...frame,
        data: { ...ranked, items: [{ ...ranked.items[0], learnerId: requestId }] }
      }).success
    ).toBe(false);
    expect(
      responses.leaderboard.safeParse({
        ...frame,
        data: { ...ranked, items: Array(51).fill(ranked.items[0]) }
      }).success
    ).toBe(false);
  });

  it('rejects contact, private journal, location and unexpected nested fields in personal responses', () => {
    expect(responses.learnerRecords.safeParse({ ...frame, data: { matched: false } }).success).toBe(
      true
    );
    expect(
      responses.learnerRecords.safeParse({ ...frame, nextCursor: 'page_2', data: personal }).success
    ).toBe(true);
    for (const extra of [{ email }, { phone: '+12025550124' }, { personId: requestId }])
      expect(
        responses.learnerRecords.safeParse({ ...frame, data: { ...personal, ...extra } }).success
      ).toBe(false);
    for (const extra of [
      { journal: 'private' },
      { latitude: 25 },
      { longitude: 121 },
      { platformSubject: 'private' }
    ])
      expect(
        responses.learnerRecords.safeParse({
          ...frame,
          data: { ...personal, records: [{ ...personal.records[0], ...extra }] }
        }).success
      ).toBe(false);
  });

  it('allows only stable error codes and no identity-match hints', () => {
    const body = { schemaVersion: 1, requestId, error: { code: 'records_unavailable' } };
    expect(websiteReportingErrorResponse.safeParse(body).success).toBe(true);
    expect(
      websiteReportingErrorResponse.safeParse({ ...body, error: { code: 'ambiguous_email' } })
        .success
    ).toBe(false);
    expect(
      websiteReportingErrorResponse.safeParse({ ...body, error: { ...body.error, message: email } })
        .success
    ).toBe(false);
  });
});
