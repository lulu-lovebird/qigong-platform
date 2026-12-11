/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting */
import { Buffer } from 'node:buffer';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  adminMcpLimits,
  adminMcpReadRowSchemas,
  parseAdminMcpCall,
  parseAdminMcpReadResult,
  type AdminMcpCall,
  type AdminMcpReadResult as CanonicalReadResult
} from './admin-mcp-contract.js';

export const adminMcpReadMaximumLimit = adminMcpLimits.maximumRows;
export const adminMcpReadMaximumBytes = adminMcpLimits.maximumOutputBytes;
export const adminMcpImplementedReadTools = Object.freeze([
  'dashboard_get_summary',
  'learners_search',
  'learners_get',
  'applications_list',
  'invites_list',
  'guidance_list',
  'guidance_get',
  'venues_list',
  'attendance_search',
  'attendance_get_summary',
  'audit_search'
] as const);
export type AdminMcpImplementedReadTool = (typeof adminMcpImplementedReadTools)[number];
export type AdminMcpReadRequest = Extract<AdminMcpCall, { tool: AdminMcpImplementedReadTool }>;
export type AdminMcpReadBinding = Readonly<{ principalId: string; clientId: string }>;

/** Selectors only, never authorization evidence. All date ranges are half-open. */
export type AdminMcpPaginatedReadQuery =
  | Readonly<{
      operation: 'learners_search';
      regionId: string;
      query: string;
      after: string | null;
      fetchLimit: number;
    }>
  | Readonly<{
      operation: 'applications_list';
      regionId: string;
      status: 'pending';
      after: string | null;
      fetchLimit: number;
    }>
  | Readonly<{
      operation: 'invites_list';
      regionId: string;
      channel: 'line' | 'telegram' | 'whatsapp';
      status: 'active' | 'expired' | 'revoked' | 'exhausted';
      after: string | null;
      fetchLimit: number;
    }>
  | Readonly<{
      operation: 'guidance_list';
      from: string;
      until: string;
      timezone: string;
      after: string | null;
      fetchLimit: number;
    }>
  | Readonly<{
      operation: 'guidance_get';
      campaignId: string;
      after: string | null;
      fetchLimit: number;
    }>
  | Readonly<{
      operation: 'venues_list';
      regionId: string;
      after: string | null;
      fetchLimit: number;
    }>
  | Readonly<{
      operation: 'attendance_search';
      regionId: string;
      from: string;
      until: string;
      timezone: string;
      venueId: string | null;
      learnerId: string | null;
      after: string | null;
      fetchLimit: number;
    }>
  | Readonly<{
      operation: 'audit_search';
      regionId: string;
      from: string;
      until: string;
      timezone: string;
      targetId: string | null;
      after: string | null;
      fetchLimit: number;
    }>;

export type AdminMcpSingleReadQuery =
  | Readonly<{
      operation: 'dashboard_get_summary';
      regionId: string;
      from: string;
      until: string;
      timezone: string;
    }>
  | Readonly<{
      operation: 'learners_get';
      learnerId: string;
    }>
  | Readonly<{
      operation: 'attendance_get_summary';
      regionId: string;
      from: string;
      until: string;
      timezone: string;
      venueId: string | null;
    }>;

export type AdminMcpReadQuery = AdminMcpPaginatedReadQuery | AdminMcpSingleReadQuery;
export type AdminMcpReadPage = Pick<CanonicalReadResult, 'data' | 'nextCursor' | 'truncated'>;

export const isPaginatedAdminMcpReadQuery = (
  query: AdminMcpReadQuery
): query is AdminMcpPaginatedReadQuery => 'fetchLimit' in query;

export const parseAdminMcpReadRequest = (input: unknown): AdminMcpReadRequest => {
  try {
    const call = parseAdminMcpCall(input);
    if (call.tool === 'admin_get_capabilities') throw new Error();
    return call;
  } catch {
    throw new Error('invalid_request');
  }
};

// Process-local authenticated cursors. Restart invalidates outstanding cursors; multi-process
// production wiring needs a reviewed shared signing-key lifecycle before it can be enabled.
// Never use a cursor as authorization. Every page still needs a fresh authorized backend read.
const cursorKey = randomBytes(32);
const cursorTtlMs = 300_000;
const cursorSchema = z
  .object({
    v: z.literal(2),
    b: z.string().length(43),
    a: z.string().min(1).max(36),
    e: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
  })
  .strict();
const digest = (payload: Buffer) => createHmac('sha256', cursorKey).update(payload).digest();
const selectors = (query: AdminMcpReadQuery): Record<string, unknown> => {
  switch (query.operation) {
    case 'dashboard_get_summary':
      return {
        regionId: query.regionId,
        from: query.from,
        until: query.until,
        timezone: query.timezone
      };
    case 'learners_search':
      return { regionId: query.regionId, query: query.query };
    case 'learners_get':
      return { learnerId: query.learnerId };
    case 'applications_list':
      return { regionId: query.regionId, status: query.status };
    case 'invites_list':
      return { regionId: query.regionId, channel: query.channel, status: query.status };
    case 'guidance_list':
      return { from: query.from, until: query.until, timezone: query.timezone };
    case 'guidance_get':
      return { campaignId: query.campaignId };
    case 'venues_list':
      return { regionId: query.regionId };
    case 'attendance_search':
      return {
        regionId: query.regionId,
        from: query.from,
        until: query.until,
        timezone: query.timezone,
        venueId: query.venueId,
        learnerId: query.learnerId
      };
    case 'attendance_get_summary':
      return {
        regionId: query.regionId,
        from: query.from,
        until: query.until,
        timezone: query.timezone,
        venueId: query.venueId
      };
    case 'audit_search':
      return {
        regionId: query.regionId,
        from: query.from,
        until: query.until,
        timezone: query.timezone,
        targetId: query.targetId
      };
  }
};
const bindingHash = (query: AdminMcpPaginatedReadQuery, binding: AdminMcpReadBinding) => {
  if (!z.uuid().safeParse(binding.principalId).success || !binding.clientId)
    throw new Error('invalid_request');
  return createHash('sha256')
    .update(
      JSON.stringify([
        query.operation,
        selectors(query),
        query.fetchLimit,
        binding.principalId.toLowerCase(),
        binding.clientId
      ])
    )
    .digest('base64url');
};

export const buildAdminMcpReadQuery = (
  request: AdminMcpReadRequest,
  binding: AdminMcpReadBinding
): AdminMcpReadQuery => {
  if (!z.uuid().safeParse(binding.principalId).success || !binding.clientId)
    throw new Error('invalid_request');
  switch (request.tool) {
    case 'dashboard_get_summary':
      return Object.freeze({
        operation: request.tool,
        regionId: request.arguments.regionId,
        from: request.arguments.from,
        until: request.arguments.until,
        timezone: request.arguments.timezone
      });
    case 'learners_get':
      return Object.freeze({
        operation: request.tool,
        learnerId: request.arguments.learnerId
      });
    case 'attendance_get_summary':
      return Object.freeze({
        operation: request.tool,
        regionId: request.arguments.regionId,
        from: request.arguments.from,
        until: request.arguments.until,
        timezone: request.arguments.timezone,
        venueId: request.arguments.venueId
      });
  }

  const { cursor, limit } = request.arguments;
  const base = { after: null, fetchLimit: limit + 1 };
  let query: AdminMcpPaginatedReadQuery;
  switch (request.tool) {
    case 'learners_search':
      query = {
        operation: request.tool,
        regionId: request.arguments.regionId,
        query: request.arguments.query,
        ...base
      };
      break;
    case 'applications_list':
      query = {
        operation: request.tool,
        regionId: request.arguments.regionId,
        status: request.arguments.status,
        ...base
      };
      break;
    case 'invites_list':
      query = {
        operation: request.tool,
        regionId: request.arguments.regionId,
        channel: request.arguments.channel,
        status: request.arguments.status,
        ...base
      };
      break;
    case 'guidance_list':
      query = {
        operation: request.tool,
        from: request.arguments.from,
        until: request.arguments.until,
        timezone: request.arguments.timezone,
        ...base
      };
      break;
    case 'guidance_get':
      query = { operation: request.tool, campaignId: request.arguments.campaignId, ...base };
      break;
    case 'venues_list':
      query = { operation: request.tool, regionId: request.arguments.regionId, ...base };
      break;
    case 'attendance_search':
      query = {
        operation: request.tool,
        regionId: request.arguments.regionId,
        from: request.arguments.from,
        until: request.arguments.until,
        timezone: request.arguments.timezone,
        venueId: request.arguments.venueId,
        learnerId: request.arguments.learnerId,
        ...base
      };
      break;
    case 'audit_search':
      query = {
        operation: request.tool,
        regionId: request.arguments.regionId,
        from: request.arguments.from,
        until: request.arguments.until,
        timezone: request.arguments.timezone,
        targetId: request.arguments.targetId,
        ...base
      };
      break;
  }
  const hash = bindingHash(query, binding);
  let after: string | null = null;
  if (cursor !== null) {
    try {
      const bytes = Buffer.from(cursor, 'base64url');
      if (bytes.toString('base64url') !== cursor || bytes.length <= 32) throw new Error();
      const payload = bytes.subarray(32);
      if (!timingSafeEqual(bytes.subarray(0, 32), digest(payload))) throw new Error();
      const parsed = cursorSchema.parse(JSON.parse(payload.toString('utf8')) as unknown);
      const now = Date.now();
      if (parsed.b !== hash || parsed.e <= now || parsed.e > now + cursorTtlMs) throw new Error();
      after = (request.tool === 'guidance_get' ? z.iso.date() : z.uuid()).parse(parsed.a);
    } catch {
      throw new Error('invalid_request');
    }
  }
  return Object.freeze({ ...query, after });
};

const nextCursor = (
  query: AdminMcpPaginatedReadQuery,
  binding: AdminMcpReadBinding,
  after: string
) => {
  const payload = Buffer.from(
    JSON.stringify({ v: 2, b: bindingHash(query, binding), a: after, e: Date.now() + cursorTtlMs })
  );
  const value = Buffer.concat([digest(payload), payload]).toString('base64url');
  if (value.length > 256) throw new Error();
  return value;
};
const sourceRecord = (input: unknown): Record<string, unknown> => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error();
  return input as Record<string, unknown>;
};
const boundedRows = (input: unknown, limit: number): unknown[] => {
  // Bound before row traversal and densify holes so they cannot bypass validation.
  if (!Array.isArray(input) || input.length > limit) throw new Error();
  return Array.from(input as unknown[]);
};
const ordered = (keys: readonly string[], after: string | null) => {
  let previous = after;
  for (const key of keys) {
    if (previous !== null && key <= previous) throw new Error();
    previous = key;
  }
};
// Backend records may contain extra private fields. The canonical allowlist strips them;
// public dispatcher results remain strict and reject extras rather than echoing raw rows.
const dashboardSummarySchema = adminMcpReadRowSchemas.dashboardSummary.unwrap().strip();
const learnerSchema = adminMcpReadRowSchemas.learner.unwrap().strip();
const applicationSchema = adminMcpReadRowSchemas.application.unwrap().strip();
const inviteSchema = adminMcpReadRowSchemas.invite.unwrap().strip();
const campaignSchema = adminMcpReadRowSchemas.campaign.unwrap().strip();
const entrySchema = adminMcpReadRowSchemas.entry.unwrap().strip();
const venueSchema = adminMcpReadRowSchemas.venue.unwrap().strip();
const attendanceSchema = adminMcpReadRowSchemas.attendance.unwrap().strip();
const attendanceSummarySchema = adminMcpReadRowSchemas.attendanceSummary.unwrap().strip();
const auditSchema = adminMcpReadRowSchemas.audit.unwrap().strip();

/**
 * Trusted backend wire data uses canonical DTO names: {items}, {campaign, entries}, or
 * a single summary/entity object for non-paginated operations.
 * No legacy isActive -> publication-status inference or inclusive-end-date guessing.
 * The backend MUST filter at source and keyset paginate with one lookahead row:
 * entity ID ascending for lists, date ascending for guidance entries.
 * Any row (including lookahead) outside the requested selectors fails the whole page.
 */
export const decodeAdminMcpReadPage = (
  input: unknown,
  query: AdminMcpReadQuery,
  binding: AdminMcpReadBinding
): AdminMcpReadPage => {
  try {
    const source = sourceRecord(input);
    const metadata = {
      asOf: new Date().toISOString(),
      nextCursor: null,
      truncated: false,
      warnings: []
    };

    if (!isPaginatedAdminMcpReadQuery(query)) {
      const call = parseAdminMcpReadRequest({
        tool: query.operation,
        arguments: selectors(query)
      });
      let data: CanonicalReadResult['data'];
      switch (query.operation) {
        case 'dashboard_get_summary':
          data = dashboardSummarySchema.parse(source);
          break;
        case 'learners_get':
          data = learnerSchema.parse(source);
          break;
        case 'attendance_get_summary':
          data = attendanceSummarySchema.parse(source);
          break;
      }
      const page = parseAdminMcpReadResult(call, { data, ...metadata });
      if (Buffer.byteLength(JSON.stringify(page), 'utf8') > adminMcpReadMaximumBytes)
        throw new Error();
      return Object.freeze({
        data: page.data,
        truncated: false,
        nextCursor: null
      });
    }

    const limit = query.fetchLimit - 1;
    if (!Number.isInteger(limit) || limit < 1 || limit > adminMcpReadMaximumLimit)
      throw new Error();
    const call = parseAdminMcpReadRequest({
      tool: query.operation,
      arguments: { ...selectors(query), cursor: null, limit }
    });
    let data: CanonicalReadResult['data'];
    let keys: string[];
    switch (query.operation) {
      case 'learners_search': {
        const rows = boundedRows(source.items, query.fetchLimit).map((row) =>
          learnerSchema.parse(row)
        );
        for (const row of rows)
          parseAdminMcpReadResult(call, { data: { items: [row] }, ...metadata });
        keys = rows.map((row) => row.learnerId);
        data = { items: rows.slice(0, limit) };
        break;
      }
      case 'applications_list': {
        const rows = boundedRows(source.items, query.fetchLimit).map((row) =>
          applicationSchema.parse(row)
        );
        for (const row of rows)
          parseAdminMcpReadResult(call, { data: { items: [row] }, ...metadata });
        keys = rows.map((row) => row.applicationId);
        data = { items: rows.slice(0, limit) };
        break;
      }
      case 'invites_list': {
        const rows = boundedRows(source.items, query.fetchLimit).map((row) =>
          inviteSchema.parse(row)
        );
        for (const row of rows)
          parseAdminMcpReadResult(call, { data: { items: [row] }, ...metadata });
        keys = rows.map((row) => row.inviteId);
        data = { items: rows.slice(0, limit) };
        break;
      }
      case 'guidance_list': {
        const rows = boundedRows(source.items, query.fetchLimit).map((row) =>
          campaignSchema.parse(row)
        );
        // Validate lookahead too, independently of the public maximumRows/limit cap.
        for (const row of rows)
          parseAdminMcpReadResult(call, { data: { items: [row] }, ...metadata });
        keys = rows.map((row) => row.campaignId);
        data = { items: rows.slice(0, limit) };
        break;
      }
      case 'guidance_get': {
        const campaign = campaignSchema.parse(source.campaign);
        const rows = boundedRows(source.entries, query.fetchLimit).map((row) =>
          entrySchema.parse(row)
        );
        for (const row of rows)
          parseAdminMcpReadResult(call, { data: { campaign, entries: [row] }, ...metadata });
        keys = rows.map((row) => row.date);
        data = { campaign, entries: rows.slice(0, limit) };
        break;
      }
      case 'venues_list': {
        const rows = boundedRows(source.items, query.fetchLimit).map((row) =>
          venueSchema.parse(row)
        );
        for (const row of rows)
          parseAdminMcpReadResult(call, { data: { items: [row] }, ...metadata });
        keys = rows.map((row) => row.venueId);
        data = { items: rows.slice(0, limit) };
        break;
      }
      case 'attendance_search': {
        const rows = boundedRows(source.items, query.fetchLimit).map((row) =>
          attendanceSchema.parse(row)
        );
        for (const row of rows)
          parseAdminMcpReadResult(call, { data: { items: [row] }, ...metadata });
        keys = rows.map((row) => row.attendanceId);
        data = { items: rows.slice(0, limit) };
        break;
      }
      case 'audit_search': {
        const rows = boundedRows(source.items, query.fetchLimit).map((row) =>
          auditSchema.parse(row)
        );
        for (const row of rows)
          parseAdminMcpReadResult(call, { data: { items: [row] }, ...metadata });
        keys = rows.map((row) => row.auditId);
        data = { items: rows.slice(0, limit) };
        break;
      }
    }
    ordered(keys, query.after);
    const truncated = keys.length > limit;
    const lastKey = keys[limit - 1];
    const page = parseAdminMcpReadResult(call, {
      data,
      ...metadata,
      truncated,
      nextCursor: truncated && lastKey !== undefined ? nextCursor(query, binding, lastKey) : null
    });
    if (Buffer.byteLength(JSON.stringify(page), 'utf8') > adminMcpReadMaximumBytes)
      throw new Error();
    return Object.freeze({
      data: page.data,
      truncated: page.truncated,
      nextCursor: page.nextCursor
    });
  } catch {
    throw new Error('invalid_read_result');
  }
};
