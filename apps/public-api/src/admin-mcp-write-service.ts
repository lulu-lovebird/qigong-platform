/**
 * Phase 2A controlled write execution service for Admin MCP.
 * Enforces live super_admin authorization, write scopes, optimistic revision checks,
 * persistent idempotency, and server-side statement deadlines via qigong_api_runtime.
 * Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 */
import { withRequestContext } from '@qigong/database';
import type { Pool } from 'pg';
import { z } from 'zod';
import { adminMcpLimits } from './admin-mcp-contract.js';
import { adminMcpReadContextSchema, type AdminMcpReadContext } from './admin-mcp-dispatch.js';
import {
  buildInviteRevealUrls,
  encryptInviteRevealPayload,
  generateInviteRawToken,
  isInviteChannelTransportConfigured,
  type AdminMcpInviteChannel
} from './admin-mcp-invite-reveal.js';
import {
  adminMcpPhase2ScopesFor,
  canonicalJsonHash,
  operationTypeRequiredScope,
  parseAdminMcpPhase2Call,
  type AdminMcpPhase2ErrorCode,
  type AdminMcpPhase2Response,
  type AdminMcpPhase2ToolName
} from './admin-mcp-write-contract.js';
import type { InviteTransports } from './channel-invites.js';

export interface AdminMcpPhase2ServiceOptions {
  readonly pool: Pool;
  /** HTTPS public origin for Web Admin approval links (e.g. https://checkin.baiyinqigong.org). */
  readonly publicOrigin: string;
  /** Optional 32-byte AES-256-GCM key required to commit invite_create with one-time Web Admin reveal. */
  readonly inviteRevealKey?: Buffer;
  /** Configured LINE LIFF ID (required for LINE invite creation). */
  readonly lineLiffId?: string;
  /** Configured Telegram/WhatsApp invite transports (required for channel invite creation). */
  readonly inviteTransports?: InviteTransports;
}

const allowedInviteRegionCodes = new Set([
  'tw-general',
  'my-general',
  'sg-general',
  'hk-general',
  'other-general'
]);

const regionItemSchema = z
  .object({
    regionId: z.uuid(),
    code: z.string(),
    nameZhTw: z.string(),
    nameEn: z.string().nullable().optional()
  })
  .loose();

const inviteStateSchema = z
  .object({
    inviteId: z.uuid(),
    channel: z.enum(['line', 'telegram', 'whatsapp']),
    label: z.string(),
    regionId: z.uuid(),
    regionCode: z.string(),
    status: z.enum(['active', 'expired', 'revoked', 'exhausted']),
    expiresAt: z.string(),
    maxUses: z.number().int().min(1),
    usedCount: z.number().int().min(0),
    revision: z.number().int().min(1),
    revokedAt: z.string().nullable()
  })
  .strict();

const feelingTagCatalogSchema = z
  .object({
    version: z.number().int().min(1),
    tags: z.array(
      z
        .object({
          id: z.uuid(),
          nameZhTw: z.string(),
          nameEn: z.string(),
          nameZhCn: z.string().nullable(),
          sortOrder: z.number().int().min(1),
          active: z.boolean()
        })
        .strict()
    )
  })
  .strict();

const venueDetailSchema = z
  .object({
    venueId: z.uuid(),
    regionId: z.uuid(),
    regionCode: z.string(),
    code: z.string(),
    nameZhTw: z.string(),
    nameEn: z.string().nullable(),
    address: z.string(),
    latitude: z.number(),
    longitude: z.number(),
    radiusMeters: z.number().int(),
    timezone: z.string(),
    activeTimeRules: z.record(z.string(), z.unknown()),
    isActive: z.boolean(),
    version: z.number().int().min(1),
    hasAttendance: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string()
  })
  .strict();

const achievementDraftEnvelopeSchema = z
  .object({
    draft: z
      .object({
        id: z.uuid(),
        subject: z.enum(['rule', 'activity', 'challenge', 'event']),
        code: z.string(),
        year: z.number().int().nullable(),
        config: z.record(z.string(), z.unknown()),
        revision: z.number().int().min(1),
        state: z.enum(['draft', 'archived'])
      })
      .loose(),
    publicationReview: z
      .object({
        draftId: z.uuid(),
        revision: z.number().int().min(1),
        subject: z.enum(['rule', 'activity', 'challenge', 'event']),
        code: z.string(),
        year: z.number().int().nullable(),
        configHash: z.string().regex(/^[a-f0-9]{64}$/),
        baseHash: z.string().regex(/^[a-f0-9]{64}$/),
        sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
        effectiveDate: z.iso.date(),
        eligible: z.boolean(),
        blockedReason: z.string().nullable()
      })
      .loose()
  })
  .strict();

const guidanceStateSchema = z
  .object({
    campaignId: z.uuid(),
    revision: z.number().int().min(1),
    title: z.string(),
    from: z.iso.date(),
    until: z.iso.date(),
    timezone: z.string(),
    isActive: z.boolean(),
    entryCount: z.number().int().min(0)
  })
  .strict();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const pgErrorCode = (error: unknown): string | null => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
};

const pgErrorMessage = (error: unknown): string => (error instanceof Error ? error.message : '');

export const createAdminMcpPhase2Service = (options: AdminMcpPhase2ServiceOptions) => {
  const origin = new URL(options.publicOrigin).origin;
  const approvalUrlFor = (operationId: string) =>
    `${origin}/admin/mcp-operations?op=${encodeURIComponent(operationId)}`;

  const decorateOperation = (raw: unknown): Record<string, unknown> => {
    if (!isRecord(raw) || typeof raw.operationId !== 'string') {
      throw new Error('invalid_operation_row');
    }
    return {
      ...raw,
      approvalUrl: approvalUrlFor(raw.operationId)
    };
  };

  return Object.freeze({
    async execute(
      tool: AdminMcpPhase2ToolName,
      rawArgs: unknown,
      rawContext: AdminMcpReadContext
    ): Promise<AdminMcpPhase2Response> {
      const parsedCtx = adminMcpReadContextSchema.safeParse(rawContext);
      const requestId = parsedCtx.success ? parsedCtx.data.requestId : rawContext.requestId;
      const fail = (code: AdminMcpPhase2ErrorCode): AdminMcpPhase2Response =>
        Object.freeze({
          schemaVersion: 1,
          requestId,
          ok: false,
          error: Object.freeze({ code })
        });
      const ok = (data: Record<string, unknown>): AdminMcpPhase2Response =>
        Object.freeze({
          schemaVersion: 1,
          requestId,
          ok: true,
          data,
          asOf: new Date().toISOString(),
          nextCursor: null,
          truncated: false,
          warnings: [] as const
        });

      if (!parsedCtx.success) return fail('permission_denied');
      const context = parsedCtx.data;
      const { authorization: auth, signal } = context;
      if (signal.aborted) return fail('cancelled');
      if (
        !auth.principalActive ||
        !auth.isSuperAdmin ||
        !auth.clientAuthorized ||
        Date.parse(auth.expiresAt) <= Date.now()
      ) {
        return fail('permission_denied');
      }
      const requiredScopes = adminMcpPhase2ScopesFor(tool);
      if (!requiredScopes.every((scope) => auth.scopes.includes(scope))) {
        return fail('permission_denied');
      }

      let call;
      try {
        call = parseAdminMcpPhase2Call(tool, rawArgs);
      } catch {
        return fail('invalid_request');
      }

      try {
        const result = await withRequestContext(
          options.pool,
          'qigong_api_runtime',
          { requestId: context.requestId, principalId: auth.principalId },
          async (client) => {
            signal.throwIfAborted();
            const deadline = Math.max(
              1,
              Math.min(adminMcpLimits.timeoutMs, Date.parse(auth.expiresAt) - Date.now())
            );
            await client.query(`SELECT set_config('statement_timeout', $1, TRUE)`, [
              String(deadline)
            ]);

            switch (call.tool) {
              case 'regions_list': {
                const res = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_regions() AS data'
                );
                return ok({ items: res.rows[0]?.data ?? [] });
              }

              case 'guidance_get_state': {
                const res = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_guidance_state($1::uuid) AS data',
                  [call.arguments.campaignId]
                );
                const state = guidanceStateSchema.parse(res.rows[0]?.data);
                return ok(state);
              }

              case 'operations_get': {
                const res = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_op_get($1::uuid, $2::text) AS data',
                  [call.arguments.operationId, auth.clientId]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'guidance_prepare_create': {
                const args = call.arguments;
                const payload = {
                  title: args.title,
                  from: args.from,
                  until: args.until,
                  timezone: args.timezone,
                  active: args.active,
                  entries: (args.entries ?? []).map((entry) => ({
                    date: entry.date,
                    title: entry.title ?? null,
                    content: entry.content
                  }))
                };
                const payloadHash = canonicalJsonHash({ type: 'guidance_create', payload });
                const preview = {
                  action: 'create_guidance_campaign',
                  title: payload.title,
                  from: payload.from,
                  until: payload.until,
                  timezone: payload.timezone,
                  active: payload.active,
                  entryCount: payload.entries.length,
                  dates: payload.entries.map((entry) => entry.date)
                };
                const res = await client.query<{ data: unknown }>(
                  `SELECT admin.mcp_op_prepare(
                    $1::text, $2::text, $3::text, $4::text, $5::uuid, $6::integer,
                    $7::jsonb, $8::text, $9::jsonb, $10::text, $11::integer
                  ) AS data`,
                  [
                    auth.clientId,
                    args.idempotencyKey,
                    'guidance_create',
                    'practice_guidance_campaign',
                    null,
                    null,
                    JSON.stringify(payload),
                    payloadHash,
                    JSON.stringify(preview),
                    args.reason,
                    900
                  ]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'guidance_prepare_update': {
                const args = call.arguments;
                const stateRes = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_guidance_state($1::uuid) AS data',
                  [args.campaignId]
                );
                const current = guidanceStateSchema.parse(stateRes.rows[0]?.data);
                if (current.revision !== args.expectedRevision) {
                  return fail('version_conflict');
                }
                const nextFrom = args.from ?? current.from;
                const nextUntil = args.until ?? current.until;
                const spanDays = (Date.parse(nextUntil) - Date.parse(nextFrom)) / 86_400_000;
                if (spanDays < 1 || spanDays > 366) {
                  return fail('invalid_request');
                }
                const payload: Record<string, unknown> = {};
                const changes: Record<string, { before: unknown; after: unknown }> = {};
                if (args.title !== undefined) {
                  payload.title = args.title;
                  changes.title = { before: current.title, after: args.title };
                }
                if (args.from !== undefined) {
                  payload.from = args.from;
                  changes.from = { before: current.from, after: args.from };
                }
                if (args.until !== undefined) {
                  payload.until = args.until;
                  changes.until = { before: current.until, after: args.until };
                }
                if (args.timezone !== undefined) {
                  payload.timezone = args.timezone;
                  changes.timezone = { before: current.timezone, after: args.timezone };
                }
                if (args.active !== undefined) {
                  payload.active = args.active;
                  changes.active = { before: current.isActive, after: args.active };
                }
                const payloadHash = canonicalJsonHash({
                  type: 'guidance_update',
                  campaignId: args.campaignId,
                  expectedRevision: args.expectedRevision,
                  payload
                });
                const preview = {
                  action: 'update_guidance_campaign',
                  campaignId: args.campaignId,
                  campaignTitle: current.title,
                  expectedRevision: args.expectedRevision,
                  changes
                };
                const res = await client.query<{ data: unknown }>(
                  `SELECT admin.mcp_op_prepare(
                    $1::text, $2::text, $3::text, $4::text, $5::uuid, $6::integer,
                    $7::jsonb, $8::text, $9::jsonb, $10::text, $11::integer
                  ) AS data`,
                  [
                    auth.clientId,
                    args.idempotencyKey,
                    'guidance_update',
                    'practice_guidance_campaign',
                    args.campaignId,
                    args.expectedRevision,
                    JSON.stringify(payload),
                    payloadHash,
                    JSON.stringify(preview),
                    args.reason,
                    900
                  ]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'guidance_prepare_import': {
                const args = call.arguments;
                const stateRes = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_guidance_state($1::uuid) AS data',
                  [args.campaignId]
                );
                const current = guidanceStateSchema.parse(stateRes.rows[0]?.data);
                if (current.revision !== args.expectedRevision) {
                  return fail('version_conflict');
                }
                if (
                  !args.entries.every(
                    (entry) => entry.date >= current.from && entry.date < current.until
                  )
                ) {
                  return fail('invalid_request');
                }
                const payload = {
                  overwriteExisting: args.overwriteExisting,
                  entries: args.entries.map((entry) => ({
                    date: entry.date,
                    title: entry.title ?? null,
                    content: entry.content
                  }))
                };
                const payloadHash = canonicalJsonHash({
                  type: 'guidance_import',
                  campaignId: args.campaignId,
                  expectedRevision: args.expectedRevision,
                  payload
                });
                const preview = {
                  action: 'import_guidance_entries',
                  campaignId: args.campaignId,
                  campaignTitle: current.title,
                  expectedRevision: args.expectedRevision,
                  overwriteExisting: args.overwriteExisting,
                  entryCount: payload.entries.length,
                  dates: payload.entries.map((entry) => entry.date)
                };
                const res = await client.query<{ data: unknown }>(
                  `SELECT admin.mcp_op_prepare(
                    $1::text, $2::text, $3::text, $4::text, $5::uuid, $6::integer,
                    $7::jsonb, $8::text, $9::jsonb, $10::text, $11::integer
                  ) AS data`,
                  [
                    auth.clientId,
                    args.idempotencyKey,
                    'guidance_import',
                    'practice_guidance_campaign',
                    args.campaignId,
                    args.expectedRevision,
                    JSON.stringify(payload),
                    payloadHash,
                    JSON.stringify(preview),
                    args.reason,
                    900
                  ]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'guidance_prepare_delete': {
                const args = call.arguments;
                const stateRes = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_guidance_state($1::uuid) AS data',
                  [args.campaignId]
                );
                const current = guidanceStateSchema.parse(stateRes.rows[0]?.data);
                if (current.revision !== args.expectedRevision) {
                  return fail('version_conflict');
                }
                const payload = { campaignId: args.campaignId };
                const payloadHash = canonicalJsonHash({
                  type: 'guidance_delete',
                  campaignId: args.campaignId,
                  expectedRevision: args.expectedRevision
                });
                const preview = {
                  action: 'delete_guidance_campaign',
                  irreversible: true,
                  campaignId: args.campaignId,
                  campaignTitle: current.title,
                  from: current.from,
                  until: current.until,
                  timezone: current.timezone,
                  active: current.isActive,
                  entryCountToDelete: current.entryCount,
                  expectedRevision: args.expectedRevision
                };
                const res = await client.query<{ data: unknown }>(
                  `SELECT admin.mcp_op_prepare(
                    $1::text, $2::text, $3::text, $4::text, $5::uuid, $6::integer,
                    $7::jsonb, $8::text, $9::jsonb, $10::text, $11::integer
                  ) AS data`,
                  [
                    auth.clientId,
                    args.idempotencyKey,
                    'guidance_delete',
                    'practice_guidance_campaign',
                    args.campaignId,
                    args.expectedRevision,
                    JSON.stringify(payload),
                    payloadHash,
                    JSON.stringify(preview),
                    args.reason,
                    900
                  ]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'invites_get_state': {
                const res = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_invite_state($1::text, $2::uuid) AS data',
                  [call.arguments.channel, call.arguments.inviteId]
                );
                const state = inviteStateSchema.parse(res.rows[0]?.data);
                return ok(state);
              }

              case 'invites_prepare_create': {
                const args = call.arguments;
                if (
                  !options.inviteRevealKey ||
                  !isInviteChannelTransportConfigured(args.channel, {
                    ...(options.lineLiffId ? { lineLiffId: options.lineLiffId } : {}),
                    ...(options.inviteTransports
                      ? { inviteTransports: options.inviteTransports }
                      : {})
                  })
                ) {
                  return fail('tool_unavailable');
                }
                const regionsRes = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_regions() AS data'
                );
                const regions = z.array(regionItemSchema).parse(regionsRes.rows[0]?.data ?? []);
                const region = regions.find(
                  (item) =>
                    item.regionId.toLowerCase() === args.regionId &&
                    allowedInviteRegionCodes.has(item.code)
                );
                if (!region) {
                  return fail('invalid_request');
                }
                const payload = {
                  channel: args.channel,
                  label: args.label,
                  regionId: args.regionId,
                  days: args.days,
                  maxUses: args.maxUses
                };
                const payloadHash = canonicalJsonHash({ type: 'invite_create', payload });
                const preview = {
                  action: 'create_invite',
                  channel: args.channel,
                  label: args.label,
                  regionId: args.regionId,
                  regionCode: region.code,
                  regionName: region.nameZhTw,
                  days: args.days,
                  maxUses: args.maxUses,
                  revealPolicy: 'web_admin_one_time_10m_encrypted'
                };
                const targetType = args.channel === 'line' ? 'line_invite' : 'channel_invite';
                const res = await client.query<{ data: unknown }>(
                  `SELECT admin.mcp_op_prepare(
                    $1::text, $2::text, $3::text, $4::text, $5::uuid, $6::integer,
                    $7::jsonb, $8::text, $9::jsonb, $10::text, $11::integer
                  ) AS data`,
                  [
                    auth.clientId,
                    args.idempotencyKey,
                    'invite_create',
                    targetType,
                    null,
                    null,
                    JSON.stringify(payload),
                    payloadHash,
                    JSON.stringify(preview),
                    args.reason,
                    900
                  ]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'invites_prepare_revoke': {
                const args = call.arguments;
                const stateRes = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_invite_state($1::text, $2::uuid) AS data',
                  [args.channel, args.inviteId]
                );
                const current = inviteStateSchema.parse(stateRes.rows[0]?.data);
                if (current.revision !== args.expectedRevision) {
                  return fail('version_conflict');
                }
                const payload = {
                  channel: args.channel,
                  inviteId: args.inviteId
                };
                const payloadHash = canonicalJsonHash({
                  type: 'invite_revoke',
                  inviteId: args.inviteId,
                  expectedRevision: args.expectedRevision,
                  payload
                });
                const preview = {
                  action: 'revoke_invite',
                  irreversible: true,
                  channel: args.channel,
                  inviteId: args.inviteId,
                  label: current.label,
                  regionId: current.regionId,
                  regionCode: current.regionCode,
                  currentStatus: current.status,
                  usedCount: current.usedCount,
                  maxUses: current.maxUses,
                  expectedRevision: args.expectedRevision
                };
                const targetType = args.channel === 'line' ? 'line_invite' : 'channel_invite';
                const res = await client.query<{ data: unknown }>(
                  `SELECT admin.mcp_op_prepare(
                    $1::text, $2::text, $3::text, $4::text, $5::uuid, $6::integer,
                    $7::jsonb, $8::text, $9::jsonb, $10::text, $11::integer
                  ) AS data`,
                  [
                    auth.clientId,
                    args.idempotencyKey,
                    'invite_revoke',
                    targetType,
                    args.inviteId,
                    args.expectedRevision,
                    JSON.stringify(payload),
                    payloadHash,
                    JSON.stringify(preview),
                    args.reason,
                    900
                  ]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'feeling_tags_list': {
                const res = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_feeling_tags() AS data'
                );
                const catalog = feelingTagCatalogSchema.parse(res.rows[0]?.data);
                return ok(catalog);
              }

              case 'feeling_tags_prepare_save': {
                const args = call.arguments;
                const currentRes = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_feeling_tags() AS data'
                );
                const current = feelingTagCatalogSchema.parse(currentRes.rows[0]?.data);
                if (current.version !== args.expectedRevision) {
                  return fail('version_conflict');
                }
                const existingById = new Map(
                  current.tags.map((tag) => [tag.id.toLowerCase(), tag])
                );
                const seenIds = new Set<string>();
                const seenLabels = new Map<string, number>();

                for (let idx = 0; idx < args.tags.length; idx++) {
                  const tag = args.tags[idx]!;
                  if (tag.id !== undefined) {
                    if (seenIds.has(tag.id) || !existingById.has(tag.id)) {
                      return fail('invalid_request');
                    }
                    seenIds.add(tag.id);
                  }
                  const effectiveZhCn =
                    tag.nameZhCn !== undefined
                      ? tag.nameZhCn === null || tag.nameZhCn.trim() === ''
                        ? null
                        : tag.nameZhCn.trim()
                      : ((tag.id ? existingById.get(tag.id)?.nameZhCn : null) ?? null);
                  const distinctLabels = new Set(
                    [tag.nameZhTw, tag.nameEn, effectiveZhCn]
                      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
                      .map((v) => v.trim().toLowerCase())
                  );
                  for (const label of distinctLabels) {
                    const prev = seenLabels.get(label);
                    if (prev !== undefined && prev !== idx) {
                      return fail('invalid_request');
                    }
                    seenLabels.set(label, idx);
                  }
                }
                // Existing tags cannot be deleted (only deactivated via active: false)
                for (const existingId of existingById.keys()) {
                  if (!seenIds.has(existingId)) {
                    return fail('invalid_request');
                  }
                }

                const dbTags = args.tags.map((tag) => ({
                  ...(tag.id !== undefined ? { id: tag.id } : {}),
                  name_zh_tw: tag.nameZhTw,
                  name_en: tag.nameEn,
                  ...(tag.nameZhCn !== undefined
                    ? {
                        name_zh_cn:
                          tag.nameZhCn === null || tag.nameZhCn.trim() === ''
                            ? null
                            : tag.nameZhCn.trim()
                      }
                    : {}),
                  active: tag.active
                }));
                const addedTags = args.tags
                  .filter((tag) => tag.id === undefined)
                  .map((tag) => ({
                    nameZhTw: tag.nameZhTw,
                    nameEn: tag.nameEn,
                    nameZhCn: tag.nameZhCn ?? null,
                    active: tag.active
                  }));
                const changedTags = args.tags
                  .filter((tag) => tag.id !== undefined)
                  .flatMap((tag) => {
                    const prev = existingById.get(tag.id!);
                    if (!prev) return [];
                    const nextZhCn =
                      tag.nameZhCn !== undefined
                        ? tag.nameZhCn === null || tag.nameZhCn.trim() === ''
                          ? null
                          : tag.nameZhCn.trim()
                        : prev.nameZhCn;
                    if (
                      prev.nameZhTw === tag.nameZhTw &&
                      prev.nameEn === tag.nameEn &&
                      prev.nameZhCn === nextZhCn &&
                      prev.active === tag.active
                    ) {
                      return [];
                    }
                    return [
                      {
                        id: tag.id!,
                        before: {
                          nameZhTw: prev.nameZhTw,
                          nameEn: prev.nameEn,
                          nameZhCn: prev.nameZhCn,
                          active: prev.active
                        },
                        after: {
                          nameZhTw: tag.nameZhTw,
                          nameEn: tag.nameEn,
                          nameZhCn: nextZhCn,
                          active: tag.active
                        }
                      }
                    ];
                  });
                const payload = { tags: dbTags };
                const payloadHash = canonicalJsonHash({
                  type: 'feeling_tags_save',
                  expectedRevision: args.expectedRevision,
                  payload
                });
                const preview = {
                  action: 'save_feeling_tags',
                  expectedRevision: args.expectedRevision,
                  existingCount: current.tags.length,
                  proposedCount: args.tags.length,
                  addedTags,
                  changedTags
                };
                const res = await client.query<{ data: unknown }>(
                  `SELECT admin.mcp_op_prepare(
                    $1::text, $2::text, $3::text, $4::text, $5::uuid, $6::integer,
                    $7::jsonb, $8::text, $9::jsonb, $10::text, $11::integer
                  ) AS data`,
                  [
                    auth.clientId,
                    args.idempotencyKey,
                    'feeling_tags_save',
                    'feeling_tag_catalog',
                    null,
                    args.expectedRevision,
                    JSON.stringify(payload),
                    payloadHash,
                    JSON.stringify(preview),
                    args.reason,
                    900
                  ]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'venues_get': {
                const res = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_venue($1::uuid) AS data',
                  [call.arguments.venueId]
                );
                const venue = venueDetailSchema.parse(res.rows[0]?.data);
                return ok(venue);
              }

              case 'venues_prepare_create': {
                const args = call.arguments;
                const regionsRes = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_regions() AS data'
                );
                const regions = z.array(regionItemSchema).parse(regionsRes.rows[0]?.data ?? []);
                const region = regions.find(
                  (item) => item.regionId.toLowerCase() === args.regionId
                );
                if (!region) {
                  return fail('invalid_request');
                }
                const payload = {
                  regionId: args.regionId,
                  code: args.code,
                  nameZhTw: args.nameZhTw,
                  nameEn: args.nameEn ?? null,
                  address: args.address,
                  latitude: args.latitude,
                  longitude: args.longitude,
                  radiusMeters: args.radiusMeters,
                  timezone: args.timezone,
                  activeTimeRules: args.activeTimeRules,
                  isActive: args.isActive
                };
                const payloadHash = canonicalJsonHash({ type: 'venue_create', payload });
                const preview = {
                  action: 'create_venue',
                  regionId: args.regionId,
                  regionCode: region.code,
                  regionName: region.nameZhTw,
                  code: args.code,
                  nameZhTw: args.nameZhTw,
                  nameEn: args.nameEn ?? null,
                  address: args.address,
                  latitude: args.latitude,
                  longitude: args.longitude,
                  radiusMeters: args.radiusMeters,
                  timezone: args.timezone,
                  activeTimeRules: args.activeTimeRules,
                  isActive: args.isActive
                };
                const res = await client.query<{ data: unknown }>(
                  `SELECT admin.mcp_op_prepare(
                    $1::text, $2::text, $3::text, $4::text, $5::uuid, $6::integer,
                    $7::jsonb, $8::text, $9::jsonb, $10::text, $11::integer
                  ) AS data`,
                  [
                    auth.clientId,
                    args.idempotencyKey,
                    'venue_create',
                    'practice_field',
                    null,
                    null,
                    JSON.stringify(payload),
                    payloadHash,
                    JSON.stringify(preview),
                    args.reason,
                    900
                  ]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'venues_prepare_update': {
                const args = call.arguments;
                const venueRes = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_venue($1::uuid) AS data',
                  [args.venueId]
                );
                const current = venueDetailSchema.parse(venueRes.rows[0]?.data);
                if (current.version !== args.expectedRevision) {
                  return fail('version_conflict');
                }
                if (
                  current.hasAttendance &&
                  ((args.regionId !== undefined && args.regionId !== current.regionId) ||
                    (args.timezone !== undefined && args.timezone !== current.timezone))
                ) {
                  return fail('version_conflict');
                }
                if (args.regionId !== undefined && args.regionId !== current.regionId) {
                  const regionsRes = await client.query<{ data: unknown }>(
                    'SELECT admin.mcp_read_regions() AS data'
                  );
                  const regions = z.array(regionItemSchema).parse(regionsRes.rows[0]?.data ?? []);
                  if (!regions.some((item) => item.regionId.toLowerCase() === args.regionId)) {
                    return fail('invalid_request');
                  }
                }
                const payload: Record<string, unknown> = {};
                const changes: Record<string, { before: unknown; after: unknown }> = {};
                const recordPatch = (key: string, before: unknown, after: unknown) => {
                  payload[key] = after;
                  changes[key] = { before, after };
                };
                if (args.regionId !== undefined)
                  recordPatch('regionId', current.regionId, args.regionId);
                if (args.nameZhTw !== undefined)
                  recordPatch('nameZhTw', current.nameZhTw, args.nameZhTw);
                if (args.nameEn !== undefined) recordPatch('nameEn', current.nameEn, args.nameEn);
                if (args.address !== undefined)
                  recordPatch('address', current.address, args.address);
                if (args.latitude !== undefined)
                  recordPatch('latitude', current.latitude, args.latitude);
                if (args.longitude !== undefined)
                  recordPatch('longitude', current.longitude, args.longitude);
                if (args.radiusMeters !== undefined)
                  recordPatch('radiusMeters', current.radiusMeters, args.radiusMeters);
                if (args.timezone !== undefined)
                  recordPatch('timezone', current.timezone, args.timezone);
                if (args.activeTimeRules !== undefined)
                  recordPatch('activeTimeRules', current.activeTimeRules, args.activeTimeRules);
                if (args.isActive !== undefined)
                  recordPatch('isActive', current.isActive, args.isActive);

                const payloadHash = canonicalJsonHash({
                  type: 'venue_update',
                  venueId: args.venueId,
                  expectedRevision: args.expectedRevision,
                  payload
                });
                const preview = {
                  action: 'update_venue',
                  venueId: args.venueId,
                  code: current.code,
                  nameZhTw: current.nameZhTw,
                  expectedRevision: args.expectedRevision,
                  hasAttendance: current.hasAttendance,
                  changes
                };
                const res = await client.query<{ data: unknown }>(
                  `SELECT admin.mcp_op_prepare(
                    $1::text, $2::text, $3::text, $4::text, $5::uuid, $6::integer,
                    $7::jsonb, $8::text, $9::jsonb, $10::text, $11::integer
                  ) AS data`,
                  [
                    auth.clientId,
                    args.idempotencyKey,
                    'venue_update',
                    'practice_field',
                    args.venueId,
                    args.expectedRevision,
                    JSON.stringify(payload),
                    payloadHash,
                    JSON.stringify(preview),
                    args.reason,
                    900
                  ]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'achievements_get_catalog': {
                const res = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_achievement_catalog() AS data'
                );
                if (!isRecord(res.rows[0]?.data)) return fail('result_unavailable');
                return ok(res.rows[0].data);
              }

              case 'achievements_list_drafts': {
                const res = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_achievement_drafts($1::integer) AS data',
                  [call.arguments.page]
                );
                if (!isRecord(res.rows[0]?.data)) return fail('result_unavailable');
                return ok(res.rows[0].data);
              }

              case 'achievements_get_draft': {
                const res = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_achievement_draft($1::uuid) AS data',
                  [call.arguments.draftId]
                );
                const envelope = achievementDraftEnvelopeSchema.parse(res.rows[0]?.data);
                return ok(envelope);
              }

              case 'achievements_list_candidates': {
                const res = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_achievement_candidates($1::integer) AS data',
                  [call.arguments.page]
                );
                if (!isRecord(res.rows[0]?.data)) return fail('result_unavailable');
                return ok(res.rows[0].data);
              }

              case 'achievements_prepare_save_draft': {
                const args = call.arguments;
                const draftId = args.draftId ?? null;
                let beforeConfig: Record<string, unknown> | null = null;
                if (draftId !== null) {
                  const existingRes = await client.query<{ data: unknown }>(
                    'SELECT admin.mcp_read_achievement_draft($1::uuid) AS data',
                    [draftId]
                  );
                  const existing = achievementDraftEnvelopeSchema.parse(existingRes.rows[0]?.data);
                  if (
                    existing.draft.state !== 'draft' ||
                    existing.draft.revision !== args.expectedRevision
                  ) {
                    return fail('version_conflict');
                  }
                  if (
                    existing.draft.subject !== args.subject ||
                    existing.draft.code !== (args.code ?? null) ||
                    existing.draft.year !== (args.year ?? null)
                  ) {
                    return fail('invalid_request');
                  }
                  beforeConfig = existing.draft.config;
                }
                const payload = {
                  expectedRevision: args.expectedRevision,
                  subject: args.subject,
                  code: args.code ?? null,
                  year: args.year ?? null,
                  config: args.config
                };
                const payloadHash = canonicalJsonHash({
                  type: 'achievement_save_draft',
                  draftId,
                  payload
                });
                const preview = {
                  action:
                    draftId === null ? 'create_achievement_draft' : 'update_achievement_draft',
                  draftId,
                  subject: args.subject,
                  code: args.code ?? null,
                  year: args.year ?? null,
                  expectedRevision: args.expectedRevision,
                  ...(beforeConfig ? { beforeConfig } : {}),
                  afterConfig: args.config,
                  activationPolicy: 'draft_only_no_live_effect'
                };
                const res = await client.query<{ data: unknown }>(
                  `SELECT admin.mcp_op_prepare(
                    $1::text, $2::text, $3::text, $4::text, $5::uuid, $6::integer,
                    $7::jsonb, $8::text, $9::jsonb, $10::text, $11::integer
                  ) AS data`,
                  [
                    auth.clientId,
                    args.idempotencyKey,
                    'achievement_save_draft',
                    'achievement_draft',
                    draftId,
                    draftId === null ? null : args.expectedRevision,
                    JSON.stringify(payload),
                    payloadHash,
                    JSON.stringify(preview),
                    args.reason,
                    900
                  ]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'achievements_prepare_archive_draft': {
                const args = call.arguments;
                const existingRes = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_achievement_draft($1::uuid) AS data',
                  [args.draftId]
                );
                const existing = achievementDraftEnvelopeSchema.parse(existingRes.rows[0]?.data);
                if (
                  existing.draft.state !== 'draft' ||
                  existing.draft.revision !== args.expectedRevision
                ) {
                  return fail('version_conflict');
                }
                const payload = { draftId: args.draftId };
                const payloadHash = canonicalJsonHash({
                  type: 'achievement_archive_draft',
                  draftId: args.draftId,
                  expectedRevision: args.expectedRevision
                });
                const preview = {
                  action: 'archive_achievement_draft',
                  draftId: args.draftId,
                  subject: existing.draft.subject,
                  code: existing.draft.code,
                  year: existing.draft.year,
                  expectedRevision: args.expectedRevision
                };
                const res = await client.query<{ data: unknown }>(
                  `SELECT admin.mcp_op_prepare(
                    $1::text, $2::text, $3::text, $4::text, $5::uuid, $6::integer,
                    $7::jsonb, $8::text, $9::jsonb, $10::text, $11::integer
                  ) AS data`,
                  [
                    auth.clientId,
                    args.idempotencyKey,
                    'achievement_archive_draft',
                    'achievement_draft',
                    args.draftId,
                    args.expectedRevision,
                    JSON.stringify(payload),
                    payloadHash,
                    JSON.stringify(preview),
                    args.reason,
                    900
                  ]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'achievements_prepare_publication': {
                const args = call.arguments;
                const existingRes = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_read_achievement_draft($1::uuid) AS data',
                  [args.draftId]
                );
                const existing = achievementDraftEnvelopeSchema.parse(existingRes.rows[0]?.data);
                const rev = existing.publicationReview;
                if (
                  rev.revision !== args.expectedRevision ||
                  rev.configHash !== args.expectedConfigHash ||
                  rev.baseHash !== args.expectedBaseHash ||
                  rev.sourceHash !== args.expectedSourceHash
                ) {
                  return fail('version_conflict');
                }
                if (!rev.eligible) {
                  return fail(
                    rev.blockedReason === 'source_changed' ? 'version_conflict' : 'invalid_request'
                  );
                }
                const payload = {
                  expectedConfigHash: args.expectedConfigHash,
                  expectedBaseHash: args.expectedBaseHash,
                  expectedSourceHash: args.expectedSourceHash
                };
                const payloadHash = canonicalJsonHash({
                  type: 'achievement_prepare_publication',
                  draftId: args.draftId,
                  expectedRevision: args.expectedRevision,
                  payload
                });
                const preview = {
                  action: 'prepare_achievement_publication_candidate',
                  draftId: args.draftId,
                  subject: rev.subject,
                  code: rev.code,
                  year: rev.year,
                  effectiveDate: rev.effectiveDate,
                  expectedRevision: args.expectedRevision,
                  expectedConfigHash: args.expectedConfigHash,
                  expectedBaseHash: args.expectedBaseHash,
                  expectedSourceHash: args.expectedSourceHash,
                  activationPolicy: 'web_admin_only_not_activated_by_mcp'
                };
                const res = await client.query<{ data: unknown }>(
                  `SELECT admin.mcp_op_prepare(
                    $1::text, $2::text, $3::text, $4::text, $5::uuid, $6::integer,
                    $7::jsonb, $8::text, $9::jsonb, $10::text, $11::integer
                  ) AS data`,
                  [
                    auth.clientId,
                    args.idempotencyKey,
                    'achievement_prepare_publication',
                    'achievement_publication_candidate',
                    args.draftId,
                    args.expectedRevision,
                    JSON.stringify(payload),
                    payloadHash,
                    JSON.stringify(preview),
                    args.reason,
                    900
                  ]
                );
                return ok(decorateOperation(res.rows[0]?.data));
              }

              case 'operations_commit': {
                const args = call.arguments;
                const opRes = await client.query<{ data: unknown }>(
                  'SELECT admin.mcp_op_get($1::uuid, $2::text) AS data',
                  [args.operationId, auth.clientId]
                );
                const existing = opRes.rows[0]?.data;
                if (!isRecord(existing) || typeof existing.operationType !== 'string') {
                  return fail('result_unavailable');
                }
                const requiredWriteScope = operationTypeRequiredScope(existing.operationType);
                if (requiredWriteScope === null || !auth.scopes.includes(requiredWriteScope)) {
                  return fail('permission_denied');
                }

                if (existing.operationType.startsWith('guidance_')) {
                  const commitRes = await client.query<{ data: unknown }>(
                    'SELECT admin.mcp_op_commit_guidance($1::uuid, $2::text, $3::text) AS data',
                    [args.operationId, auth.clientId, args.idempotencyKey]
                  );
                  const outcome = commitRes.rows[0]?.data;
                  if (!isRecord(outcome)) return fail('outcome_unknown');
                  if (typeof outcome.errorCode === 'string') {
                    const code = outcome.errorCode as AdminMcpPhase2ErrorCode;
                    return fail(code);
                  }
                  if (outcome.status === 'succeeded' && isRecord(outcome.operation)) {
                    return ok(decorateOperation(outcome.operation));
                  }
                  return fail('outcome_unknown');
                }

                if (existing.operationType === 'invite_create') {
                  let rawToken: string | null = null;
                  let revealCiphertext: string | null = null;
                  if (existing.status === 'approved') {
                    const preview = isRecord(existing.preview) ? existing.preview : null;
                    const channel: AdminMcpInviteChannel | null =
                      preview &&
                      (preview.channel === 'line' ||
                        preview.channel === 'telegram' ||
                        preview.channel === 'whatsapp')
                        ? preview.channel
                        : null;
                    if (!options.inviteRevealKey || channel === null) {
                      return fail('tool_unavailable');
                    }
                    rawToken = generateInviteRawToken();
                    const urls = buildInviteRevealUrls({
                      channel,
                      rawToken,
                      publicOrigin: origin,
                      ...(options.lineLiffId ? { lineLiffId: options.lineLiffId } : {}),
                      ...(options.inviteTransports
                        ? { inviteTransports: options.inviteTransports }
                        : {})
                    });
                    if (!urls) return fail('tool_unavailable');
                    revealCiphertext = encryptInviteRevealPayload(
                      options.inviteRevealKey,
                      { operationId: args.operationId, principalId: auth.principalId },
                      urls
                    );
                  }

                  const commitRes = await client.query<{ data: unknown }>(
                    `SELECT admin.mcp_op_commit_invite(
                      $1::uuid, $2::text, $3::text, $4::text, $5::text, 600
                    ) AS data`,
                    [
                      args.operationId,
                      auth.clientId,
                      args.idempotencyKey,
                      rawToken,
                      revealCiphertext
                    ]
                  );
                  const outcome = commitRes.rows[0]?.data;
                  if (!isRecord(outcome)) return fail('outcome_unknown');
                  if (typeof outcome.errorCode === 'string') {
                    const code = outcome.errorCode as AdminMcpPhase2ErrorCode;
                    return fail(code);
                  }
                  if (outcome.status === 'succeeded' && isRecord(outcome.operation)) {
                    const decorated = decorateOperation(outcome.operation);
                    return ok({
                      ...decorated,
                      revealUrl: approvalUrlFor(args.operationId)
                    });
                  }
                  return fail('outcome_unknown');
                }

                if (existing.operationType === 'invite_revoke') {
                  const commitRes = await client.query<{ data: unknown }>(
                    `SELECT admin.mcp_op_commit_invite(
                      $1::uuid, $2::text, $3::text, NULL, NULL, 600
                    ) AS data`,
                    [args.operationId, auth.clientId, args.idempotencyKey]
                  );
                  const outcome = commitRes.rows[0]?.data;
                  if (!isRecord(outcome)) return fail('outcome_unknown');
                  if (typeof outcome.errorCode === 'string') {
                    const code = outcome.errorCode as AdminMcpPhase2ErrorCode;
                    return fail(code);
                  }
                  if (outcome.status === 'succeeded' && isRecord(outcome.operation)) {
                    return ok(decorateOperation(outcome.operation));
                  }
                  return fail('outcome_unknown');
                }

                if (existing.operationType === 'feeling_tags_save') {
                  const commitRes = await client.query<{ data: unknown }>(
                    'SELECT admin.mcp_op_commit_feeling_tags($1::uuid, $2::text, $3::text) AS data',
                    [args.operationId, auth.clientId, args.idempotencyKey]
                  );
                  const outcome = commitRes.rows[0]?.data;
                  if (!isRecord(outcome)) return fail('outcome_unknown');
                  if (typeof outcome.errorCode === 'string') {
                    const code = outcome.errorCode as AdminMcpPhase2ErrorCode;
                    return fail(code);
                  }
                  if (outcome.status === 'succeeded' && isRecord(outcome.operation)) {
                    return ok(decorateOperation(outcome.operation));
                  }
                  return fail('outcome_unknown');
                }

                if (
                  existing.operationType === 'venue_create' ||
                  existing.operationType === 'venue_update'
                ) {
                  const commitRes = await client.query<{ data: unknown }>(
                    'SELECT admin.mcp_op_commit_venue($1::uuid, $2::text, $3::text) AS data',
                    [args.operationId, auth.clientId, args.idempotencyKey]
                  );
                  const outcome = commitRes.rows[0]?.data;
                  if (!isRecord(outcome)) return fail('outcome_unknown');
                  if (typeof outcome.errorCode === 'string') {
                    const code = outcome.errorCode as AdminMcpPhase2ErrorCode;
                    return fail(code);
                  }
                  if (outcome.status === 'succeeded' && isRecord(outcome.operation)) {
                    return ok(decorateOperation(outcome.operation));
                  }
                  return fail('outcome_unknown');
                }

                if (
                  existing.operationType === 'achievement_save_draft' ||
                  existing.operationType === 'achievement_archive_draft' ||
                  existing.operationType === 'achievement_prepare_publication'
                ) {
                  const commitRes = await client.query<{ data: unknown }>(
                    'SELECT admin.mcp_op_commit_achievement($1::uuid, $2::text, $3::text) AS data',
                    [args.operationId, auth.clientId, args.idempotencyKey]
                  );
                  const outcome = commitRes.rows[0]?.data;
                  if (!isRecord(outcome)) return fail('outcome_unknown');
                  if (typeof outcome.errorCode === 'string') {
                    const code = outcome.errorCode as AdminMcpPhase2ErrorCode;
                    return fail(code);
                  }
                  if (outcome.status === 'succeeded' && isRecord(outcome.operation)) {
                    return ok(decorateOperation(outcome.operation));
                  }
                  return fail('outcome_unknown');
                }

                return fail('tool_unavailable');
              }
            }
          }
        );
        return result;
      } catch (error) {
        if (signal.aborted) return fail('cancelled');
        const code = pgErrorCode(error);
        const message = pgErrorMessage(error);
        if (code === '42501') return fail('permission_denied');
        if (code === 'P0002') return fail('result_unavailable');
        if (code === '23505' || message.includes('idempotency_conflict'))
          return fail('idempotency_conflict');
        if (code === '40001') return fail('version_conflict');
        if (code === '54000') return fail('rate_limited');
        if (code === '22023') return fail('invalid_request');
        if (code === '57014') return fail('timeout');
        return fail('service_unavailable');
      }
    }
  });
};

export type AdminMcpPhase2Service = ReturnType<typeof createAdminMcpPhase2Service>;
