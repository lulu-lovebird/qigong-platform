import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { withRequestContext, type Pool } from '@qigong/database';
import { z } from 'zod';

export type GuidanceImageMimeType = 'image/png' | 'image/jpeg';

const MAX_GUIDANCE_IMAGE_BYTES = 2 * 1024 * 1024;
const uuidSchema = z.string().uuid();
const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

export const detectGuidanceImageMimeType = (bytes: Buffer): GuidanceImageMimeType | null => {
  if (bytes.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  return null;
};

export const validateGuidanceImageUpload = (
  dataBase64: string,
  claimedMimeType?: string
): { mimeType: GuidanceImageMimeType; buffer: Buffer } | null => {
  if (!dataBase64 || dataBase64.length > 3_000_000) return null;
  const normalizedBase64 = dataBase64.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalizedBase64)) return null;
  const buffer = Buffer.from(normalizedBase64, 'base64');
  if (buffer.length < 12 || buffer.length > MAX_GUIDANCE_IMAGE_BYTES) return null;
  const detected = detectGuidanceImageMimeType(buffer);
  if (!detected) return null;
  if (claimedMimeType && claimedMimeType !== detected) return null;
  return { mimeType: detected, buffer };
};

export const resolveGuidancePublicOrigin = (source: NodeJS.ProcessEnv = process.env): string => {
  const candidate = source.PUBLIC_ORIGIN ?? source.ADMIN_OIDC_REDIRECT_URI;
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'https:') return parsed.origin;
    } catch {
      // fall back to default production origin
    }
  }
  return 'https://checkin.baiyinqigong.org';
};

export const resolveGuidanceImageUrl = (
  urlOrPath: string | null | undefined,
  publicOrigin: string
): string | null => {
  if (!urlOrPath || typeof urlOrPath !== 'string') return null;
  const trimmed = urlOrPath.trim();
  if (!/^\/guidance\/images\/[0-9a-f-]{36}\/[0-9a-f]{64}$/i.test(trimmed)) return null;
  try {
    const originUrl = new URL(publicOrigin);
    if (originUrl.protocol !== 'https:') return null;
    return originUrl.origin + trimmed;
  } catch {
    return null;
  }
};

export const registerGuidanceImageRoutes = (app: FastifyInstance, pool: Pool): void => {
  app.get('/guidance/images/:id/:sha256', async (request, reply) => {
    const params = request.params as { id?: unknown; sha256?: unknown };
    const id = uuidSchema.safeParse(params?.id);
    const sha256 = sha256Schema.safeParse(params?.sha256);
    if (!id.success || !sha256.success) {
      return reply
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .code(404)
        .send({ error: 'guidance_image_not_found' });
    }

    try {
      const result = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id || randomUUID() },
        (client) =>
          client.query<{ mime_type: string; sha256_hex: string; data: Buffer }>(
            'SELECT mime_type, sha256_hex, data FROM core.guidance_images WHERE id = $1 AND sha256_hex = $2',
            [id.data, sha256.data]
          )
      );

      const row = result.rows[0];
      if (!row || !Buffer.isBuffer(row.data)) {
        return reply
          .header('cache-control', 'no-store')
          .header('x-content-type-options', 'nosniff')
          .code(404)
          .send({ error: 'guidance_image_not_found' });
      }

      const actualSha = createHash('sha256').update(row.data).digest('hex');
      if (actualSha !== row.sha256_hex) {
        return reply
          .header('cache-control', 'no-store')
          .header('x-content-type-options', 'nosniff')
          .code(404)
          .send({ error: 'guidance_image_not_found' });
      }

      return reply
        .header('cache-control', 'public, max-age=31536000, immutable')
        .header('x-content-type-options', 'nosniff')
        .header('cross-origin-resource-policy', 'cross-origin')
        .header(
          'content-security-policy',
          "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; sandbox"
        )
        .type(row.mime_type)
        .send(row.data);
    } catch {
      return reply
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .code(503)
        .send({ error: 'guidance_image_unavailable' });
    }
  });
};
