import { createHash } from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerAdminGuidanceRoutes } from '../src/admin-guidance-routes.js';
import {
  registerGuidanceImageRoutes,
  resolveGuidanceImageUrl,
  validateGuidanceImageUpload
} from '../src/guidance-images.js';
import { linePracticeReceiptClient } from '../src/line-practice-receipt-client.js';
import { buildPracticeReceiptMessages } from '../src/telegram-practice-receipts.js';

const minimalPng = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

const minimalJpeg = Buffer.from('ffd8ffe000104a46494600010101004800480000ffd9', 'hex');

describe('guidance image validation and serving', () => {
  it('accepts valid PNG/JPEG/WebP bytes and rejects mismatched or invalid payloads', () => {
    const png = validateGuidanceImageUpload(minimalPng.toString('base64'), 'image/png');
    expect(png?.mimeType).toBe('image/png');

    const jpg = validateGuidanceImageUpload(minimalJpeg.toString('base64'), 'image/jpeg');
    expect(jpg?.mimeType).toBe('image/jpeg');

    expect(validateGuidanceImageUpload(minimalPng.toString('base64'), 'image/jpeg')).toBeNull();
    expect(validateGuidanceImageUpload('not-base64!!!', 'image/png')).toBeNull();
    expect(validateGuidanceImageUpload(Buffer.from('hello world!').toString('base64'))).toBeNull();
  });

  it('serves stored guidance image with immutable cache and security headers', async () => {
    const sha256 = createHash('sha256').update(minimalPng).digest('hex');
    const id = '00000000-0000-4000-8000-000000000099';
    const pool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async (sql: string) => {
          if (
            sql.startsWith('BEGIN') ||
            sql.startsWith('SET LOCAL') ||
            sql.includes('set_config(') ||
            sql === 'COMMIT' ||
            sql === 'ROLLBACK'
          ) {
            return { rows: [] };
          }
          return {
            rows: [{ mime_type: 'image/png', sha256_hex: sha256, data: minimalPng }]
          };
        }),
        release: vi.fn()
      }))
    };

    const app = Fastify({ genReqId: () => '00000000-0000-4000-8000-000000000001' });
    registerGuidanceImageRoutes(app, pool as never);

    const res = await app.inject({
      method: 'GET',
      url: `/guidance/images/${id}/${sha256}`
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.rawPayload).toEqual(minimalPng);

    const bad = await app.inject({
      method: 'GET',
      url: `/guidance/images/not-a-uuid/${sha256}`
    });
    expect(bad.statusCode).toBe(404);
  });

  it('enforces auth, CSRF, and image validation on upload-image API', async () => {
    const pool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async (sql: string) => {
          if (
            sql.startsWith('BEGIN') ||
            sql.startsWith('SET LOCAL') ||
            sql.includes('set_config(') ||
            sql === 'COMMIT' ||
            sql === 'ROLLBACK'
          ) {
            return { rows: [] };
          }
          return {
            rows: [
              {
                data: {
                  id: '00000000-0000-4000-8000-000000000088',
                  url: '/guidance/images/00000000-0000-4000-8000-000000000088/' + 'a'.repeat(64)
                }
              }
            ]
          };
        }),
        release: vi.fn()
      }))
    };

    const app = Fastify({ genReqId: () => '00000000-0000-4000-8000-000000000001' });
    registerAdminGuidanceRoutes(app, {
      pool: pool as never,
      adminOrigin: 'https://checkin.baiyinqigong.org',
      sessionFor: () => 'session-token',
      validCsrf: (req) => req.headers['x-csrf-token'] === 'ok',
      principalFor: async () => '00000000-0000-4000-8000-000000000002'
    });

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/admin/api/practice-guidance/upload-image',
      payload: { dataBase64: minimalPng.toString('base64'), mimeType: 'image/png' }
    });
    expect(noCsrf.statusCode).toBe(403);

    const ok = await app.inject({
      method: 'POST',
      url: '/admin/api/practice-guidance/upload-image',
      headers: { 'x-csrf-token': 'ok' },
      payload: { dataBase64: minimalPng.toString('base64'), mimeType: 'image/png' }
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().id).toBe('00000000-0000-4000-8000-000000000088');
  });
});

describe('practice receipt rich cards (2 texts + 2 images)', () => {
  it('builds up to 4 ordered messages with resolved HTTPS image URLs', () => {
    const id1 = '00000000-0000-4000-8000-000000000011';
    const id2 = '00000000-0000-4000-8000-000000000022';
    const sha = 'b'.repeat(64);

    const messages = buildPracticeReceiptMessages(
      {
        date: '2026-12-05',
        action: 'regular',
        locale: 'zh_TW',
        methods: ['大雁氣功'],
        currentStreak: 3,
        totalDays: 10,
        unlockedBadges: [],
        guidance: {
          title: '冬日養氣',
          content: '文字1：今日啟發內容',
          inspirationImageUrl: `/guidance/images/${id1}/${sha}`,
          groupGuideText: 'A. 今日感受\nB. 練功時段',
          groupGuideImageUrl: `/guidance/images/${id2}/${sha}`
        }
      },
      'https://checkin.baiyinqigong.org'
    );

    expect(messages).toHaveLength(4);
    expect(messages[0]).toMatchObject({ type: 'text' });
    expect((messages[0] as { text: string }).text).toContain('文字1：今日啟發內容');
    expect(messages[1]).toEqual({
      type: 'image',
      originalContentUrl: `https://checkin.baiyinqigong.org/guidance/images/${id1}/${sha}`,
      previewImageUrl: `https://checkin.baiyinqigong.org/guidance/images/${id1}/${sha}`
    });
    expect(messages[2]).toEqual({
      type: 'text',
      text: '💬【群組留言指南】\nA. 今日感受\nB. 練功時段'
    });
    expect(messages[3]).toEqual({
      type: 'image',
      originalContentUrl: `https://checkin.baiyinqigong.org/guidance/images/${id2}/${sha}`,
      previewImageUrl: `https://checkin.baiyinqigong.org/guidance/images/${id2}/${sha}`
    });
  });

  it('rejects non-https image URLs and supports multi-message LIFF receipt client', () => {
    expect(
      resolveGuidanceImageUrl(
        'http://insecure.example.com/a.png',
        'https://checkin.baiyinqigong.org'
      )
    ).toBeNull();

    const script = linePracticeReceiptClient('zh_TW');
    expect(script).toContain('lineReceiptMessageSanitize');
    expect(script).toContain('liff.sendMessages(messages)');
  });
});
