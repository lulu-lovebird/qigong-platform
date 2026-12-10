import { z } from 'zod';

export const websiteReportingBasePath = '/api/website/v1';
export const websiteReportingTimezone = 'Asia/Taipei';
export const websiteReportingPageLimit = 50;
const maximumDays = 366;

const date = z.iso.date().refine((value) => value >= '0001-01-01');
const timestamp = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const code = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/);
const label = z.string().trim().min(1).max(120);
const cursor = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_-]+$/);
const region = z.uuid();
const range = { from: date, until: date };
const inRange = ({ from, until }: { from: string; until: string }) => {
  const days = (Date.parse(until) - Date.parse(from)) / 86_400_000;
  return days > 0 && days <= maximumDays;
};
const scopedRange = { ...range, region: region.optional() };
const limit = z.number().int().min(1).max(websiteReportingPageLimit);
const reportPage = {
  limit: z
    .string()
    .regex(/^[1-9][0-9]?$/)
    .transform(Number)
    .pipe(limit)
    .prefault('20'),
  cursor: cursor.optional()
};

export const websiteReportingInputs = {
  overview: z.object(scopedRange).strict().refine(inRange),
  methods: z.object(scopedRange).strict().refine(inRange),
  minutesSummary: z.object({ region: region.optional() }).strict(),
  leaderboard: z
    .object({ ...scopedRange, ...reportPage })
    .strict()
    .refine(inRange),
  achievements: z
    .object({ ...scopedRange, ...reportPage })
    .strict()
    .refine(inRange),
  achievementLeaderboard: z
    .object({ ...scopedRange, ...reportPage })
    .strict()
    .refine(inRange),
  learnerRecords: z
    .object({
      from: date.optional(),
      until: date.optional(),
      email: z
        .string()
        .trim()
        .max(254)
        .pipe(z.email())
        .transform((value) => value.toLowerCase())
        .optional(),
      limit: limit.default(20),
      cursor: cursor.optional()
    })
    .strict()
    .refine(
      (value) =>
        (value.from === undefined && value.until === undefined) ||
        (value.from !== undefined &&
          value.until !== undefined &&
          inRange({ from: value.from, until: value.until }))
    )
} as const;
export const websiteAchievementPath = z.object({ code }).strict();

const displayName = label;
const stats = z.discriminatedUnion('status', [
  z.object({ status: z.literal('available'), checkinCount: count, learnerCount: count }).strict(),
  z.object({ status: z.literal('suppressed') }).strict()
]);
const minuteStats = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('available'),
      checkinCount: count,
      learnerCount: count,
      minutes: count
    })
    .strict(),
  z.object({ status: z.literal('suppressed') }).strict()
]);
const achievement = { code, version: count.min(1), title: label };
const method = z.object({ code, title: label }).strict();
const methodWithMinutes = z.object({ code, title: label, minutes: count }).strict();
const methodSummaryItem = z
  .object({ code, title: label, days: count.min(1), minutes: count })
  .strict();
const window = { ...range, timezone: z.literal(websiteReportingTimezone) };
const reportWindow = z
  .object({ ...window, region: region.nullable() })
  .strict()
  .refine(inRange);
const personalWindow = z.object(window).strict().refine(inRange);
const memberFrame = { window: reportWindow };
const outputs = {
  overview: z
    .object({
      ...memberFrame,
      totals: stats,
      days: z.array(z.object({ date, totals: stats }).strict()).max(maximumDays)
    })
    .strict(),
  methods: z
    .object({
      ...memberFrame,
      items: z.array(z.object({ ...method.shape, totals: stats }).strict()).max(200)
    })
    .strict(),
  minutesSummary: z
    .object({
      asOfDate: date,
      timezone: z.literal(websiteReportingTimezone),
      region: region.nullable(),
      week: z.object({ start: date, end: date, totals: minuteStats }).strict(),
      year: z.object({ year: count.min(1), totals: minuteStats }).strict(),
      methods: z
        .array(
          z
            .object({
              ...method.shape,
              standardMinutes: count.min(1).max(240).nullable()
            })
            .strict()
        )
        .max(200)
    })
    .strict(),
  leaderboard: z
    .object({
      ...memberFrame,
      items: z
        .array(
          z
            .object({ rank: count.min(1), displayName, checkinDays: count.min(1).max(maximumDays) })
            .strict()
        )
        .max(websiteReportingPageLimit)
    })
    .strict(),
  achievements: z
    .object({
      ...memberFrame,
      items: z
        .array(
          z
            .object({
              ...achievement,
              recipients: z.discriminatedUnion('status', [
                z.object({ status: z.literal('available'), learnerCount: count }).strict(),
                z.object({ status: z.literal('suppressed') }).strict()
              ])
            })
            .strict()
        )
        .max(websiteReportingPageLimit)
    })
    .strict(),
  achievementLeaderboard: z
    .object({
      ...memberFrame,
      achievement: z.object(achievement).strict(),
      board: z.discriminatedUnion('mode', [
        z
          .object({
            mode: z.literal('ranked'),
            items: z
              .array(z.object({ rank: count.min(1), displayName, score: count }).strict())
              .max(websiteReportingPageLimit)
          })
          .strict(),
        z
          .object({
            mode: z.literal('recipients'),
            items: z.array(z.object({ displayName }).strict()).max(websiteReportingPageLimit)
          })
          .strict()
      ])
    })
    .strict(),
  learnerRecords: z.discriminatedUnion('matched', [
    z.object({ matched: z.literal(false) }).strict(),
    z
      .object({
        matched: z.literal(true),
        window: personalWindow,
        today: z
          .object({
            date,
            checkedIn: z.boolean(),
            checkinCount: count.max(1),
            minutes: count,
            methods: z.array(methodWithMinutes).max(200)
          })
          .strict(),
        week: z
          .object({
            start: date,
            end: date,
            checkinDays: count.max(7),
            minutes: count,
            days: z
              .array(
                z
                  .object({
                    date,
                    checkedIn: z.boolean(),
                    minutes: count
                  })
                  .strict()
              )
              .length(7)
          })
          .strict(),
        streaks: z
          .object({
            currentStreak: count,
            maxStreak: count
          })
          .strict(),
        cumulative: z
          .object({
            checkinCount: count,
            checkinDays: count,
            minutes: count,
            firstCheckinDate: date.nullable(),
            lastCheckinDate: date.nullable()
          })
          .strict(),
        frequentMethods: z.array(methodSummaryItem).max(200),
        achievements: z
          .array(
            z
              .object({
                ...achievement,
                period: z.string().trim().min(1).max(64),
                earnedAt: timestamp
              })
              .strict()
          )
          .max(websiteReportingPageLimit),
        achievementsTruncated: z.boolean(),
        annualReview: z
          .object({
            year: count.min(1),
            checkinDays: count.max(366),
            minutes: count,
            methods: z.array(methodSummaryItem).max(200)
          })
          .strict(),
        summary: z
          .object({
            checkinCount: count,
            checkinDays: count.max(maximumDays),
            minutes: count
          })
          .strict(),
        records: z
          .array(
            z
              .object({
                date,
                checkinCount: count.min(1),
                minutes: count,
                methods: z.array(methodWithMinutes).max(200)
              })
              .strict()
          )
          .max(websiteReportingPageLimit)
      })
      .strict()
  ])
} as const;

const envelope = { schemaVersion: z.literal(1), requestId: z.uuid(), asOf: timestamp };
const response = <T extends z.ZodType>(data: T, nextCursor: typeof cursor | z.ZodNull) =>
  z.object({ ...envelope, data, nextCursor: nextCursor.nullable() }).strict();
export const websiteReportingResponses = {
  overview: response(outputs.overview, z.null()),
  methods: response(outputs.methods, z.null()),
  minutesSummary: response(outputs.minutesSummary, z.null()),
  leaderboard: response(outputs.leaderboard, cursor),
  achievements: response(outputs.achievements, cursor),
  achievementLeaderboard: response(outputs.achievementLeaderboard, cursor),
  learnerRecords: response(outputs.learnerRecords, cursor)
} as const;

export const websiteReportingErrorStatus = {
  invalid_request: 400,
  unauthenticated: 401,
  forbidden: 403,
  records_unavailable: 404,
  report_unavailable: 404,
  rate_limited: 429,
  service_unavailable: 503
} as const;

export const websiteReportingErrorResponse = z
  .object({
    schemaVersion: z.literal(1),
    requestId: z.uuid(),
    error: z.object({ code: z.enum(websiteReportingErrorStatusKeys()) }).strict()
  })
  .strict();

function websiteReportingErrorStatusKeys() {
  return Object.keys(websiteReportingErrorStatus) as [
    keyof typeof websiteReportingErrorStatus,
    ...(keyof typeof websiteReportingErrorStatus)[]
  ];
}
