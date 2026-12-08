import { jest } from '@jest/globals';
import { normalizePhone, sendTemplateMessage, isWhatsappConfigured } from '../src/services/whatsappService.js';

describe('whatsappService', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    jest.restoreAllMocks();
  });

  test('normalizePhone handles common formats', () => {
    expect(normalizePhone('98765 43210')).toBe('919876543210');
    expect(normalizePhone('+91 98765-43210')).toBe('919876543210');
    expect(normalizePhone('09876543210')).toBe('919876543210');
    expect(normalizePhone('919876543210')).toBe('919876543210');
    expect(normalizePhone('0091 9876543210')).toBe('919876543210');
  });

  test('normalizePhone rejects invalid input', () => {
    expect(normalizePhone('')).toBeNull();
    expect(normalizePhone(null)).toBeNull();
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('1234567890123456')).toBeNull();
  });

  test('simulates when not configured', async () => {
    delete process.env.WHATSAPP_TOKEN;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    jest.spyOn(console, 'log').mockImplementation(() => {});
    expect(isWhatsappConfigured()).toBe(false);
    expect(await sendTemplateMessage('9876543210', 't', ['a'])).toEqual({ success: true, simulated: true });
  });

  test('posts template payload to Graph API', async () => {
    process.env.WHATSAPP_TOKEN = 'tok';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '123';
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ messages: [{ id: 'wamid.1' }] }) });
    global.fetch = fetchMock;

    const result = await sendTemplateMessage('9876543210', 'registration_confirmed', ['Ravi']);

    expect(result).toEqual({ success: true, messageId: 'wamid.1' });
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v21.0/123/messages');
    expect(opts.headers.Authorization).toBe('Bearer tok');
    const body = JSON.parse(opts.body);
    expect(body.to).toBe('919876543210');
    expect(body.template.components[0].parameters).toEqual([{ type: 'text', text: 'Ravi' }]);
  });

  test('returns failure instead of throwing on API error', async () => {
    process.env.WHATSAPP_TOKEN = 'tok';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '123';
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: { message: 'bad', code: 132000 } }) });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const result = await sendTemplateMessage('9876543210', 't');
    expect(result.success).toBe(false);
    expect(result.error).toContain('bad');
  });
});
