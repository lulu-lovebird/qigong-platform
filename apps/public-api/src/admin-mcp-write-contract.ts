/**
 * Phase 2 controlled write tool contracts for Admin MCP (opt-in behind ADMIN_MCP_WRITE_ENABLED).
 * Strict two-step human-in-the-loop flow: prepare -> Web Admin approval -> commit.
 * Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { adminMcpErrorCodes, adminMcpLimits, adminMcpReadScopes } from './admin-mcp-contract.js';

export const adminMcpWriteScopes = Object.freeze([
  'admin:guidance:manage',
  'admin:invites:manage',
  'admin:tags:manage',
  'admin:venues:manage',
  'admin:achievements:manage'
] as const);
export type AdminMcpWriteScope = (typeof adminMcpWriteScopes)[number];

export const adminMcpAllScopes = Object.freeze([
  ...adminMcpReadScopes,
  ...adminMcpWriteScopes
] as const);
export type AdminMcpAnyScope = (typeof adminMcpAllScopes)[number];

export const adminMcpPhase2ExtraErrorCodes = Object.freeze([
  'approval_required',
  'proposal_expired',
  'version_conflict',
  'idempotency_conflict',
  'outcome_unknown'
] as const);
export const adminMcpPhase2ErrorCodes = Object.freeze([
  ...adminMcpErrorCodes,
  ...adminMcpPhase2ExtraErrorCodes
] as const);
export type AdminMcpPhase2ErrorCode = (typeof adminMcpPhase2ErrorCodes)[number];

const uuid = z.uuid().toLowerCase();
const date = z.iso.date().refine((value) => value >= '2000-01-01' && value <= '2200-12-31');
const timezone = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  })
  .overwrite(
    (value) => new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone
  );
const singleLineText = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine((value) => value.trim().length > 0 && !/[\p{Cc}]/u.test(value))
    .overwrite((value) => value.trim());
const multilineGuidanceText = z
  .string()
  .min(1)
  .max(500)
  .refine((value) => value.trim().length > 0 && !/(?![\r\n\t])\p{Cc}/u.test(value))
  .overwrite((value) => value.trim());
const idempotencyKey = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);
const revision = z.number().int().min(1).max(2_147_483_647);
const reason = singleLineText(500);
const inviteChannel = z.enum(['line', 'telegram', 'whatsapp']);
const optionalSingleLineText = (maximum: number) =>
  z
    .string()
    .max(maximum)
    .refine((value) => !/[\p{Cc}]/u.test(value))
    .overwrite((value) => value.trim());

const feelingTagInput = z
  .object({
    id: uuid.optional(),
    nameZhTw: singleLineText(40),
    nameEn: singleLineText(80),
    nameZhCn: optionalSingleLineText(40).nullable().optional(),
    active: z.boolean()
  })
  .strict();

const venueCode = z
  .string()
  .min(3)
  .max(64)
  .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/);

const venueActiveTimeRules = z
  .object({
    day_of_week: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length, 'duplicate days of week'),
    start_time: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/),
    end_time: z.string().regex(/^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$/)
  })
  .strict()
  .refine((value) => value.start_time < value.end_time, 'start_time must be earlier than end_time');

const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);
const achievementCode = z.string().regex(/^[a-z][a-z0-9_]{1,79}$/);
const achievementDate = z.iso
  .date()
  .refine((value) => value >= '2000-01-01' && value <= '2201-12-31');
const achievementText = (max: number) =>
  z.string().refine((value) => [...value].length <= max && !value.includes('\0'));
const achievementBadgeIcon = z
  .string()
  .trim()
  .refine((value) => [...value].length >= 1 && [...value].length <= 16 && !/[\p{Cc}]/u.test(value));
const achievementCommonConfig = {
  nameZhTw: achievementText(160).refine((value) => value.trim().length > 0),
  nameZhCn: achievementText(160).default(''),
  nameEn: achievementText(160).default(''),
  description: achievementText(2000).default(''),
  icon: achievementBadgeIcon.optional(),
  effectiveDate: achievementDate
};
const achievementRuleConfig = z
  .object({
    ...achievementCommonConfig,
    threshold: z.number().int().min(1).max(10_000),
    methodCodes: z
      .array(achievementCode)
      .max(100)
      .refine((codes) => new Set(codes).size === codes.length, 'duplicate methodCodes')
      .overwrite((codes) => [...codes].sort())
  })
  .strict();
const achievementActivityConfig = z
  .object({
    ...achievementCommonConfig,
    startDate: achievementDate,
    endDate: achievementDate,
    timezone: z.string().min(1).max(100),
    requiredDays: z.number().int().min(1).max(367)
  })
  .strict()
  .refine(
    (value) =>
      value.effectiveDate === value.startDate &&
      value.endDate >= value.startDate &&
      value.requiredDays <=
        (Date.parse(value.endDate) - Date.parse(value.startDate)) / 86_400_000 + 1 &&
      (Date.parse(value.endDate) - Date.parse(value.startDate)) / 86_400_000 <= 366,
    'invalid activity date span or requiredDays'
  );
const achievementEventConfig = achievementActivityConfig.safeExtend({
  continuous: z.boolean().optional()
});
const achievementChallengeConfig = z
  .object({
    ...achievementCommonConfig,
    threshold: z.number().int().min(1).max(10_000),
    continuous: z.boolean().default(false),
    methodCodes: z
      .array(achievementCode)
      .min(1)
      .max(100)
      .refine((codes) => new Set(codes).size === codes.length, 'duplicate methodCodes')
      .overwrite((codes) => [...codes].sort()),
    methodMatch: z.enum(['any', 'all']).default('any'),
    startMode: z.enum(['effective', 'date']).default('effective'),
    startDate: achievementDate.nullable().default(null)
  })
  .strict()
  .refine(
    (value) =>
      value.startMode === 'effective'
        ? value.startDate === null
        : value.startDate !== null && value.startDate >= value.effectiveDate,
    'invalid challenge startMode/startDate'
  );
const achievementDraftPage = z.number().int().min(1).max(10_000).default(1);

const guidanceEntryInput = z
  .object({
    date,
    title: singleLineText(100).nullable().optional(),
    content: multilineGuidanceText
  })
  .strict();

const validCampaignSpan = (from: string, until: string) => {
  const days = (Date.parse(until) - Date.parse(from)) / 86_400_000;
  return days >= 1 && days <= 366;
};

const uniqueEntryDates = (entries: readonly { date: string }[]) =>
  new Set(entries.map((entry) => entry.date)).size === entries.length;

const phase2Inputs = {
  regions_list: z.object({}).strict().readonly(),
  guidance_get_state: z.object({ campaignId: uuid }).strict().readonly(),
  operations_get: z.object({ operationId: uuid }).strict().readonly(),
  operations_commit: z
    .object({
      operationId: uuid,
      idempotencyKey
    })
    .strict()
    .readonly(),
  guidance_prepare_create: z
    .object({
      title: singleLineText(150),
      from: date,
      until: date,
      timezone,
      active: z.boolean().default(false),
      entries: z
        .array(guidanceEntryInput)
        .max(50)
        .refine(uniqueEntryDates, 'duplicate entry dates')
        .optional(),
      reason,
      idempotencyKey
    })
    .strict()
    .refine((value) => validCampaignSpan(value.from, value.until), 'invalid campaign date range')
    .refine(
      (value) =>
        value.entries === undefined ||
        value.entries.every((entry) => entry.date >= value.from && entry.date < value.until),
      'entry dates must fall within [from, until)'
    )
    .readonly(),
  guidance_prepare_update: z
    .object({
      campaignId: uuid,
      expectedRevision: revision,
      title: singleLineText(150).optional(),
      from: date.optional(),
      until: date.optional(),
      timezone: timezone.optional(),
      active: z.boolean().optional(),
      reason,
      idempotencyKey
    })
    .strict()
    .refine(
      (value) =>
        value.title !== undefined ||
        value.from !== undefined ||
        value.until !== undefined ||
        value.timezone !== undefined ||
        value.active !== undefined,
      'at least one field must be updated'
    )
    .readonly(),
  guidance_prepare_import: z
    .object({
      campaignId: uuid,
      expectedRevision: revision,
      entries: z
        .array(guidanceEntryInput)
        .min(1)
        .max(50)
        .refine(uniqueEntryDates, 'duplicate entry dates'),
      overwriteExisting: z.boolean().default(false),
      reason,
      idempotencyKey
    })
    .strict()
    .readonly(),
  guidance_prepare_delete: z
    .object({
      campaignId: uuid,
      expectedRevision: revision,
      reason,
      idempotencyKey
    })
    .strict()
    .readonly(),
  invites_get_state: z
    .object({
      channel: inviteChannel,
      inviteId: uuid
    })
    .strict()
    .readonly(),
  invites_prepare_create: z
    .object({
      channel: inviteChannel,
      label: singleLineText(100),
      regionId: uuid,
      days: z.number().int().min(1).max(30).default(7),
      maxUses: z.number().int().min(1).max(10_000),
      reason,
      idempotencyKey
    })
    .strict()
    .readonly(),
  invites_prepare_revoke: z
    .object({
      channel: inviteChannel,
      inviteId: uuid,
      expectedRevision: revision,
      reason,
      idempotencyKey
    })
    .strict()
    .readonly(),
  feeling_tags_list: z.object({}).strict().readonly(),
  feeling_tags_prepare_save: z
    .object({
      expectedRevision: revision,
      tags: z.array(feelingTagInput).min(1).max(30),
      reason,
      idempotencyKey
    })
    .strict()
    .readonly(),
  venues_get: z
    .object({
      venueId: uuid
    })
    .strict()
    .readonly(),
  venues_prepare_create: z
    .object({
      regionId: uuid,
      code: venueCode,
      nameZhTw: singleLineText(120),
      nameEn: singleLineText(120).nullable().optional(),
      address: optionalSingleLineText(500).default(''),
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      radiusMeters: z.number().int().min(1).max(5000),
      timezone,
      activeTimeRules: venueActiveTimeRules,
      isActive: z.boolean().default(true),
      reason,
      idempotencyKey
    })
    .strict()
    .readonly(),
  venues_prepare_update: z
    .object({
      venueId: uuid,
      expectedRevision: revision,
      regionId: uuid.optional(),
      nameZhTw: singleLineText(120).optional(),
      nameEn: singleLineText(120).nullable().optional(),
      address: optionalSingleLineText(500).optional(),
      latitude: z.number().min(-90).max(90).optional(),
      longitude: z.number().min(-180).max(180).optional(),
      radiusMeters: z.number().int().min(1).max(5000).optional(),
      timezone: timezone.optional(),
      activeTimeRules: venueActiveTimeRules.optional(),
      isActive: z.boolean().optional(),
      reason,
      idempotencyKey
    })
    .strict()
    .refine(
      (value) =>
        value.regionId !== undefined ||
        value.nameZhTw !== undefined ||
        value.nameEn !== undefined ||
        value.address !== undefined ||
        value.latitude !== undefined ||
        value.longitude !== undefined ||
        value.radiusMeters !== undefined ||
        value.timezone !== undefined ||
        value.activeTimeRules !== undefined ||
        value.isActive !== undefined,
      'at least one venue field must be updated'
    )
    .readonly(),
  achievements_get_catalog: z.object({}).strict().readonly(),
  achievements_list_drafts: z
    .object({
      page: achievementDraftPage
    })
    .strict()
    .readonly(),
  achievements_get_draft: z
    .object({
      draftId: uuid
    })
    .strict()
    .readonly(),
  achievements_list_candidates: z
    .object({
      page: achievementDraftPage
    })
    .strict()
    .readonly(),
  achievements_prepare_save_draft: z
    .object({
      draftId: uuid.nullable().optional(),
      expectedRevision: z.number().int().min(0).max(2_147_483_647),
      subject: z.enum(['rule', 'activity', 'challenge', 'event']),
      code: achievementCode.nullable().optional(),
      year: z.number().int().min(2000).max(2200).nullable().optional(),
      config: z.union([
        achievementRuleConfig,
        achievementActivityConfig,
        achievementEventConfig,
        achievementChallengeConfig
      ]),
      reason,
      idempotencyKey
    })
    .strict()
    .superRefine((value, ctx) => {
      const isCreate = value.draftId === undefined || value.draftId === null;
      if (isCreate && value.expectedRevision !== 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'expectedRevision must be 0 when creating a new draft'
        });
      }
      if (!isCreate && value.expectedRevision < 1) {
        ctx.addIssue({
          code: 'custom',
          message: 'expectedRevision must be >= 1 when updating an existing draft'
        });
      }
      if (value.subject === 'rule') {
        if (
          !value.code ||
          value.code === 'seasonal_summer' ||
          value.code === 'seasonal_winter' ||
          (value.year !== undefined && value.year !== null) ||
          !achievementRuleConfig.safeParse(value.config).success
        ) {
          ctx.addIssue({ code: 'custom', message: 'invalid rule draft fields' });
        }
      } else if (value.subject === 'activity') {
        if (
          (value.code !== 'seasonal_summer' && value.code !== 'seasonal_winter') ||
          value.year === undefined ||
          value.year === null ||
          !achievementActivityConfig.safeParse(value.config).success
        ) {
          ctx.addIssue({ code: 'custom', message: 'invalid seasonal activity draft fields' });
        }
      } else if (value.subject === 'challenge') {
        const validCode = isCreate
          ? value.code === undefined || value.code === null
          : typeof value.code === 'string' && /^challenge_[a-f0-9]{32}$/.test(value.code);
        if (
          !validCode ||
          (value.year !== undefined && value.year !== null) ||
          !achievementChallengeConfig.safeParse(value.config).success
        ) {
          ctx.addIssue({ code: 'custom', message: 'invalid challenge draft fields' });
        }
      } else if (value.subject === 'event') {
        const validCode = isCreate
          ? value.code === undefined || value.code === null
          : typeof value.code === 'string' && /^event_[a-f0-9]{32}$/.test(value.code);
        if (
          !validCode ||
          (value.year !== undefined && value.year !== null) ||
          !achievementEventConfig.safeParse(value.config).success
        ) {
          ctx.addIssue({ code: 'custom', message: 'invalid independent event draft fields' });
        }
      }
    })
    .readonly(),
  achievements_prepare_archive_draft: z
    .object({
      draftId: uuid,
      expectedRevision: revision,
      reason,
      idempotencyKey
    })
    .strict()
    .readonly(),
  achievements_prepare_publication: z
    .object({
      draftId: uuid,
      expectedRevision: revision,
      expectedConfigHash: sha256Hex,
      expectedBaseHash: sha256Hex,
      expectedSourceHash: sha256Hex,
      reason,
      idempotencyKey
    })
    .strict()
    .readonly()
} as const;

export type AdminMcpPhase2ToolName = keyof typeof phase2Inputs;

export type AdminMcpPhase2Call = {
  [Name in AdminMcpPhase2ToolName]: Readonly<{
    tool: Name;
    arguments: z.infer<(typeof phase2Inputs)[Name]>;
  }>;
}[AdminMcpPhase2ToolName];

export const adminMcpPhase2ToolNames = Object.freeze(
  Object.keys(phase2Inputs) as AdminMcpPhase2ToolName[]
);

export const isAdminMcpPhase2ToolName = (value: string): value is AdminMcpPhase2ToolName =>
  Object.hasOwn(phase2Inputs, value);

const phase2RequiredScopes: Readonly<Record<AdminMcpPhase2ToolName, readonly AdminMcpAnyScope[]>> =
  Object.freeze({
    regions_list: ['admin:summary:read'],
    guidance_get_state: ['admin:guidance:read'],
    operations_get: [],
    operations_commit: [],
    guidance_prepare_create: ['admin:guidance:manage'],
    guidance_prepare_update: ['admin:guidance:manage'],
    guidance_prepare_import: ['admin:guidance:manage'],
    guidance_prepare_delete: ['admin:guidance:manage'],
    invites_get_state: ['admin:invites:read'],
    invites_prepare_create: ['admin:invites:manage'],
    invites_prepare_revoke: ['admin:invites:manage'],
    feeling_tags_list: ['admin:tags:manage'],
    feeling_tags_prepare_save: ['admin:tags:manage'],
    venues_get: ['admin:venues:read'],
    venues_prepare_create: ['admin:venues:manage'],
    venues_prepare_update: ['admin:venues:manage'],
    achievements_get_catalog: ['admin:achievements:manage'],
    achievements_list_drafts: ['admin:achievements:manage'],
    achievements_get_draft: ['admin:achievements:manage'],
    achievements_list_candidates: ['admin:achievements:manage'],
    achievements_prepare_save_draft: ['admin:achievements:manage'],
    achievements_prepare_archive_draft: ['admin:achievements:manage'],
    achievements_prepare_publication: ['admin:achievements:manage']
  });

export const adminMcpPhase2ScopesFor = (
  tool: AdminMcpPhase2ToolName
): readonly AdminMcpAnyScope[] => Object.freeze([...phase2RequiredScopes[tool]]);

export const operationTypeRequiredScope = (operationType: string): AdminMcpWriteScope | null => {
  if (operationType.startsWith('guidance_')) return 'admin:guidance:manage';
  if (operationType.startsWith('invite_')) return 'admin:invites:manage';
  if (operationType.startsWith('feeling_tags_')) return 'admin:tags:manage';
  if (operationType.startsWith('venue_')) return 'admin:venues:manage';
  if (operationType.startsWith('achievement_')) return 'admin:achievements:manage';
  return null;
};

const phase2Descriptions: Readonly<Record<AdminMcpPhase2ToolName, string>> = Object.freeze({
  regions_list:
    'List active operational regions with canonical regionId UUIDs, codes, names, and default timezones.',
  guidance_get_state:
    'Get current practice guidance campaign metadata, entry count, and optimistic concurrency revision before preparing updates or imports.',
  operations_get:
    'Inspect status, approval URL, expiry, diff preview, and saved result of a prepared Phase 2 operation owned by the current Super Admin and OAuth client.',
  operations_commit:
    'Atomically execute a Web-Admin-approved Phase 2 operation bound to the original Super Admin, OAuth client, payload hash, and revision.',
  guidance_prepare_create:
    'Prepare a human-approval proposal to create a practice guidance campaign (and optional daily entries). Does not mutate data until approved in Web Admin and committed.',
  guidance_prepare_update:
    'Prepare a human-approval proposal to patch specific fields of a practice guidance campaign with optimistic revision verification.',
  guidance_prepare_import:
    'Prepare a human-approval proposal to import up to 50 daily guidance entries into an existing campaign with optimistic revision verification.',
  guidance_prepare_delete:
    'Prepare a human-approval proposal to permanently delete a practice guidance campaign and its entries, showing full impact for Web Admin approval.',
  invites_get_state:
    'Get current invitation metadata (label, status, uses, maxUses, and optimistic concurrency revision) without ever returning raw tokens or hashes.',
  invites_prepare_create:
    'Prepare a human-approval proposal to issue a LINE, Telegram, or WhatsApp invitation. After approval and commit, the one-time invite link is revealed only in Web Admin and never returned to MCP.',
  invites_prepare_revoke:
    'Prepare a human-approval proposal to revoke an existing LINE, Telegram, or WhatsApp invitation with optimistic revision verification.',
  feeling_tags_list:
    'List all quick feeling tags (zh_TW, en, optional zh_CN, sortOrder, active) and the catalog optimistic version before preparing tag edits.',
  feeling_tags_prepare_save:
    'Prepare a human-approval proposal to add, rename, reorder, or disable quick feeling tags (max 30 tags; existing tags cannot be deleted, only deactivated).',
  venues_get:
    'Get full configuration, optimistic version, and attendance freeze status (hasAttendance) of a single practice venue.',
  venues_prepare_create:
    'Prepare a human-approval proposal to create a new practice venue with coordinates, radius, timezone, and active schedule rules.',
  venues_prepare_update:
    'Prepare a human-approval proposal to update a practice venue with optimistic version locking (code is immutable; regionId/timezone are frozen once attendance exists).',
  achievements_get_catalog:
    'Read existing achievement/activity definitions, seasonal templates, practice method codes, and supported timezones before drafting updates.',
  achievements_list_drafts:
    'List paginated achievement and activity configuration drafts (draft & archived).',
  achievements_get_draft:
    'Get a single achievement/activity draft together with its publication review hashes (configHash, baseHash, sourceHash) and eligibility.',
  achievements_list_candidates:
    'List paginated unactivated achievement/activity publication candidates awaiting activation in Web Admin.',
  achievements_prepare_save_draft:
    'Prepare a human-approval proposal to create or update an achievement/activity draft (rule, activity, challenge, or independent event). Does NOT activate live rules.',
  achievements_prepare_archive_draft:
    'Prepare a human-approval proposal to archive an existing achievement/activity draft with optimistic revision locking.',
  achievements_prepare_publication:
    'Prepare a human-approval proposal to seal a publication candidate (awaiting_activation). Final activation is strictly Web-Admin-only and is NOT available via MCP.'
});

const phase2Annotations: Readonly<
  Record<
    AdminMcpPhase2ToolName,
    Readonly<{
      readOnlyHint: boolean;
      destructiveHint: boolean;
      idempotentHint: boolean;
      openWorldHint: boolean;
    }>
  >
> = Object.freeze({
  regions_list: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  guidance_get_state: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  operations_get: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  operations_commit: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false
  },
  guidance_prepare_create: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  guidance_prepare_update: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  guidance_prepare_import: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  guidance_prepare_delete: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false
  },
  invites_get_state: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  invites_prepare_create: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  invites_prepare_revoke: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false
  },
  feeling_tags_list: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  feeling_tags_prepare_save: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  venues_get: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  venues_prepare_create: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  venues_prepare_update: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  achievements_get_catalog: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  achievements_list_drafts: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  achievements_get_draft: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  achievements_list_candidates: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  achievements_prepare_save_draft: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  },
  achievements_prepare_archive_draft: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false
  },
  achievements_prepare_publication: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  }
});

export const getAdminMcpPhase2ToolCatalog = () =>
  adminMcpPhase2ToolNames.map((name) => ({
    name,
    phase: 'controlled_write' as const,
    description: phase2Descriptions[name],
    requiredScopes: adminMcpPhase2ScopesFor(name),
    annotations: phase2Annotations[name],
    inputSchema: z.toJSONSchema(phase2Inputs[name]),
    errorCodes: adminMcpPhase2ErrorCodes,
    limits: adminMcpLimits
  }));

export const parseAdminMcpPhase2Call = (
  tool: AdminMcpPhase2ToolName,
  rawArgs: unknown
): AdminMcpPhase2Call => {
  if (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs)) {
    throw new Error('invalid_request');
  }
  const proto: unknown = Object.getPrototypeOf(rawArgs);
  if (proto !== null && proto !== Object.prototype) {
    throw new Error('invalid_request');
  }
  const args = phase2Inputs[tool].parse(rawArgs);
  return Object.freeze({ tool, arguments: args }) as AdminMcpPhase2Call;
};

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) sorted[key] = canonicalize(entry);
    }
    return sorted;
  }
  return value;
};

export const canonicalJsonHash = (value: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(canonicalize(value)))
    .digest('hex');

export type AdminMcpPhase2Response = Readonly<
  {
    schemaVersion: 1;
    requestId: string;
  } & (
    | {
        ok: true;
        data: Record<string, unknown>;
        asOf: string;
        nextCursor: null;
        truncated: false;
        warnings: readonly [];
      }
    | { ok: false; error: { code: AdminMcpPhase2ErrorCode } }
  )
>;
