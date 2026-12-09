/**
 * WhatsApp Business Cloud API service.
 *
 * Works with a number connected via coexistence (WhatsApp Business app + Cloud API).
 * Business-initiated messages MUST be pre-approved templates; free-form text only
 * works inside the 24h window after the user messaged us.
 *
 * Env vars:
 *   WHATSAPP_TOKEN                  permanent System User access token
 *                                   (WHATSAPP_ACCESS_TOKEN is accepted as an alias)
 *   WHATSAPP_PHONE_NUMBER_ID        Phone Number ID from the Meta dashboard
 *   WHATSAPP_API_VERSION            optional, default v21.0
 *   WHATSAPP_DEFAULT_COUNTRY_CODE   optional, default 91 (for 10-digit numbers)
 *
 * With no token/phone id configured, messages are logged instead of sent
 * (same development behaviour as emailService).
 */

const GRAPH_BASE = 'https://graph.facebook.com';
const REQUEST_TIMEOUT_MS = 10000;

function getConfig() {
  return {
    token: process.env.WHATSAPP_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN,
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID,
    apiVersion: process.env.WHATSAPP_API_VERSION || 'v21.0',
    defaultCountryCode: process.env.WHATSAPP_DEFAULT_COUNTRY_CODE || '91'
  };
}

export function isWhatsappConfigured() {
  const { token, phoneNumberId } = getConfig();
  return Boolean(token && phoneNumberId);
}

/**
 * Normalize a stored phone number to WhatsApp's format: digits only, with
 * country code, no "+" (e.g. "98765 43210" -> "919876543210").
 * Returns null if it cannot be a valid number.
 */
export function normalizePhone(raw) {
  if (raw === null || raw === undefined) return null;
  let digits = String(raw).replace(/\D/g, '');
  if (!digits) return null;

  const { defaultCountryCode } = getConfig();
  if (digits.startsWith('00')) digits = digits.slice(2); // 00 international prefix
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1); // trunk 0
  if (digits.length === 10) digits = defaultCountryCode + digits;

  // E.164 allows at most 15 digits; anything under 11 here has no country code
  if (digits.length < 11 || digits.length > 15) return null;
  return digits;
}

async function postMessage(payload) {
  const { token, phoneNumberId, apiVersion } = getConfig();
  const url = `${GRAPH_BASE}/${apiVersion}/${phoneNumberId}/messages`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data?.error?.message || `HTTP ${res.status}`;
    const err = new Error(`WhatsApp API error: ${message}`);
    err.status = res.status;
    err.code = data?.error?.code;
    throw err;
  }
  return data;
}

/**
 * Send a pre-approved template message.
 * @param {string} to            raw phone number (normalized internally)
 * @param {string} templateName  approved template name
 * @param {string[]} bodyParams  values for {{1}}, {{2}}... in the template body
 * @param {string} [languageCode='en']
 * @returns {Promise<{success:boolean, messageId?:string, simulated?:boolean, error?:string}>}
 *          Never throws: a failed notification must not break the calling flow.
 */
export async function sendTemplateMessage(to, templateName, bodyParams = [], languageCode = 'en') {
  const phone = normalizePhone(to);
  if (!phone) return { success: false, error: 'Invalid phone number' };

  const template = { name: templateName, language: { code: languageCode } };
  if (bodyParams.length > 0) {
    template.components = [
      {
        type: 'body',
        parameters: bodyParams.map((value) => ({ type: 'text', text: String(value) }))
      }
    ];
  }

  if (!isWhatsappConfigured()) {
    console.log(`ℹ️ [WhatsApp simulation] template "${templateName}" -> ${phone}`, bodyParams);
    return { success: true, simulated: true };
  }

  try {
    const data = await postMessage({ to: phone, type: 'template', template });
    return { success: true, messageId: data?.messages?.[0]?.id };
  } catch (error) {
    console.error(`❌ WhatsApp send failed (${templateName} -> ${phone}):`, error.message);
    return { success: false, error: error.message };
  }
}

/**
 * Send free-form text. Only delivered if the user messaged us in the last 24h;
 * otherwise Meta rejects it and you must use a template instead.
 */
export async function sendTextMessage(to, text) {
  const phone = normalizePhone(to);
  if (!phone) return { success: false, error: 'Invalid phone number' };

  if (!isWhatsappConfigured()) {
    console.log(`ℹ️ [WhatsApp simulation] text -> ${phone}: ${text}`);
    return { success: true, simulated: true };
  }

  try {
    const data = await postMessage({ to: phone, type: 'text', text: { body: text } });
    return { success: true, messageId: data?.messages?.[0]?.id };
  } catch (error) {
    console.error(`❌ WhatsApp text failed (-> ${phone}):`, error.message);
    return { success: false, error: error.message };
  }
}

/**
 * Send the same template to many recipients with a small delay between sends
 * to stay under Meta's rate limits.
 * @param {Array<{to:string, params?:string[]}>} recipients
 */
export async function sendTemplateBulk(recipients, templateName, languageCode = 'en', delayMs = 200) {
  const results = [];
  for (const r of recipients) {
    results.push({ to: r.to, ...(await sendTemplateMessage(r.to, templateName, r.params || [], languageCode)) });
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return results;
}

/**
 * Opt-in signup confirmation (static template, no variables).
 * Silently does nothing unless token, phone number id and
 * WHATSAPP_REGISTRATION_TEMPLATE are all set.
 */
export async function sendRegistrationConfirmation(phone) {
  const {
    WHATSAPP_ACCESS_TOKEN: accessTokenAlias,
    WHATSAPP_PHONE_NUMBER_ID: phoneNumberId,
    WHATSAPP_REGISTRATION_TEMPLATE: templateName,
    WHATSAPP_TEMPLATE_LANGUAGE: languageCode = 'en_US',
    WHATSAPP_GRAPH_API_VERSION: apiVersion = 'v27.0'
  } = process.env;
  const accessToken = accessTokenAlias || process.env.WHATSAPP_TOKEN;

  if (!accessToken || !phoneNumberId || !templateName) {
    return;
  }

  // The public registration form collects Indian mobile numbers without a country code.
  const mobile = typeof phone === 'string' ? phone.trim() : '';
  if (!/^(?:\+?91)?[6-9]\d{9}$/.test(mobile)) {
    throw new Error('Invalid WhatsApp recipient');
  }

  const response = await fetch(
    `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: `91${mobile.slice(-10)}`,
        type: 'template',
        template: { name: templateName, language: { code: languageCode } }
      }),
      signal: AbortSignal.timeout(5000)
    }
  );

  if (!response.ok) {
    throw new Error(`WhatsApp Cloud API returned HTTP ${response.status}`);
  }
}
