import { createHmac } from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerWhatsAppOnboarding } from '../src/whatsapp-onboarding.js';

describe('WhatsApp webhook profile nickname capture', () => {
  it('extracts contacts[].profile.name and calls platform.refresh_verified_whatsapp_profile', async () => {
    const queries: Array<{ sql: string; values: unknown[] }> = [];
    const pool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async (sql: string, values: unknown[] = []) => {
          if (
            sql.startsWith('BEGIN') ||
            sql.startsWith('SET LOCAL') ||
            sql.includes('set_config(') ||
            sql === 'COMMIT' ||
            sql === 'ROLLBACK'
          ) {
            return { rows: [] };
          }
          queries.push({ sql, values });
          if (sql.includes('begin_whatsapp_event')) return { rows: [{ fresh: true }] };
          if (sql.includes('get_identity_locale')) return { rows: [{ locale: 'zh_TW' }] };
          return { rows: [] };
        }),
        release: vi.fn()
      }))
    };

    const appSecret = 'test-whatsapp-app-secret-123456';
    const app = Fastify({ genReqId: () => '00000000-0000-4000-8000-000000000001' });
    registerWhatsAppOnboarding(app, pool as never, {
      phoneNumberId: '1000001',
      accessToken: 'a'.repeat(30),
      graphVersion: 'v21.0',
      businessAccountId: '2000002',
      appSecret,
      verifyToken: 'v'.repeat(24),
      sendText: vi.fn(async () => {})
    });

    const payload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '2000002',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: '1000001' },
                contacts: [{ wa_id: '886912345678', profile: { name: '小雁同學' } }],
                messages: [
                  {
                    id: 'wamid.123',
                    from: '886912345678',
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'text',
                    text: { body: 'help' }
                  }
                ]
              }
            }
          ]
        }
      ]
    });

    const signature = 'sha256=' + createHmac('sha256', appSecret).update(payload).digest('hex');

    const res = await app.inject({
      method: 'POST',
      url: '/whatsapp/webhook',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signature
      },
      payload
    });

    expect(res.statusCode).toBe(200);
    const refreshCall = queries.find((q) => q.sql.includes('refresh_verified_whatsapp_profile'));
    expect(refreshCall).toBeDefined();
    expect(refreshCall?.values[0]).toBe('886912345678');
    expect(refreshCall?.values[1]).toBe('小雁同學');
  });
});
