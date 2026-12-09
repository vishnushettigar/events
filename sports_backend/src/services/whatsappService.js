export async function sendRegistrationConfirmation(phone) {
  const {
    WHATSAPP_ACCESS_TOKEN: accessToken,
    WHATSAPP_PHONE_NUMBER_ID: phoneNumberId,
    WHATSAPP_REGISTRATION_TEMPLATE: templateName,
    WHATSAPP_TEMPLATE_LANGUAGE: languageCode = 'en_US',
    WHATSAPP_GRAPH_API_VERSION: apiVersion = 'v27.0'
  } = process.env;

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
