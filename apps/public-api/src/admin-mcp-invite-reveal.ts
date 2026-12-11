/**
 * AES-256-GCM encryption/decryption and URL builder for Phase 2B one-time Web Admin invite reveals.
 * Raw invite tokens and invite URLs are encrypted at rest with AAD bound to (operationId, principalId)
 * and are NEVER returned to AI/MCP callers or written to logs.
 * Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { channelInviteTransportUrl, type InviteTransports } from './channel-invites.js';

export type AdminMcpInviteChannel = 'line' | 'telegram' | 'whatsapp';

export interface InviteRevealAadContext {
  readonly operationId: string;
  readonly principalId: string;
}

const inviteRevealPayloadSchema = z
  .object({
    channel: z.enum(['line', 'telegram', 'whatsapp']),
    inviteUrl: z.url(),
    transportUrl: z.url().nullable()
  })
  .strict();

export type InviteRevealPayload = z.infer<typeof inviteRevealPayloadSchema>;

/**
 * Parses a 32-byte encryption key from 64 hex chars or base64/base64url.
 * Returns null when unset/empty; throws on malformed non-empty values (fail-closed).
 */
export const parseAdminMcpInviteRevealKey = (raw: string | undefined): Buffer | null => {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    key = Buffer.from(trimmed, 'hex');
  } else if (/^[A-Za-z0-9+/_-]+=*$/.test(trimmed)) {
    const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    key = Buffer.from(normalized, 'base64');
  } else {
    throw new Error('ADMIN_MCP_INVITE_REVEAL_KEY must be a 32-byte hex or base64 key');
  }

  if (key.length !== 32) {
    throw new Error('ADMIN_MCP_INVITE_REVEAL_KEY must decode to exactly 32 bytes');
  }
  return key;
};

const aadBuffer = (ctx: InviteRevealAadContext): Buffer =>
  Buffer.from(`admin-mcp-invite-reveal:v1:${ctx.operationId}:${ctx.principalId}`, 'utf8');

export const encryptInviteRevealPayload = (
  key: Buffer,
  aadContext: InviteRevealAadContext,
  payload: InviteRevealPayload
): string => {
  if (key.length !== 32) throw new Error('invalid_reveal_key');
  const validated = inviteRevealPayloadSchema.parse(payload);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(aadBuffer(aadContext));
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(validated), 'utf8'),
    cipher.final()
  ]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
};

export const decryptInviteRevealPayload = (
  key: Buffer,
  aadContext: InviteRevealAadContext,
  encoded: string
): InviteRevealPayload => {
  if (key.length !== 32) throw new Error('invalid_reveal_key');
  const parts = encoded.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('invalid_reveal_ciphertext');
  }
  const iv = Buffer.from(parts[1]!, 'base64url');
  const tag = Buffer.from(parts[2]!, 'base64url');
  const ciphertext = Buffer.from(parts[3]!, 'base64url');
  if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
    throw new Error('invalid_reveal_ciphertext');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAAD(aadBuffer(aadContext));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return inviteRevealPayloadSchema.parse(JSON.parse(plaintext));
};

export const generateInviteRawToken = (): string => randomBytes(32).toString('base64url');

export const isInviteChannelTransportConfigured = (
  channel: AdminMcpInviteChannel,
  config: {
    readonly lineLiffId?: string;
    readonly inviteTransports?: InviteTransports;
  }
): boolean => {
  if (channel === 'line') {
    return typeof config.lineLiffId === 'string' && /^\d+-[A-Za-z0-9]+$/.test(config.lineLiffId);
  }
  const target = config.inviteTransports?.[channel];
  return (
    typeof target === 'string' &&
    channelInviteTransportUrl(channel, target, 'A'.repeat(43)) !== null
  );
};

export const buildInviteRevealUrls = (params: {
  readonly channel: AdminMcpInviteChannel;
  readonly rawToken: string;
  readonly publicOrigin: string;
  readonly lineLiffId?: string;
  readonly inviteTransports?: InviteTransports;
}): InviteRevealPayload | null => {
  const { channel, rawToken, publicOrigin, lineLiffId, inviteTransports } = params;
  if (!/^[A-Za-z0-9_-]{43}$/.test(rawToken)) return null;
  if (channel === 'line') {
    if (typeof lineLiffId !== 'string' || !/^\d+-[A-Za-z0-9]+$/.test(lineLiffId)) {
      return null;
    }
    return {
      channel: 'line',
      inviteUrl: `https://liff.line.me/${encodeURIComponent(lineLiffId)}/invite#${rawToken}`,
      transportUrl: null
    };
  }
  const transportUrl = channelInviteTransportUrl(channel, inviteTransports?.[channel], rawToken);
  if (!transportUrl) return null;
  const origin = new URL(publicOrigin).origin;
  return {
    channel,
    inviteUrl: `${origin}/${channel}/join#${rawToken}`,
    transportUrl
  };
};
