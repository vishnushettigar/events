/**
 * Send a test WhatsApp template message through whatsappService.
 *
 * Usage (from sports_backend/):
 *   node scripts/sendWhatsappTest.js <phone> [templateName] [languageCode] [param1 param2 ...]
 *
 * Examples:
 *   node scripts/sendWhatsappTest.js 9876543210
 *   node scripts/sendWhatsappTest.js 919876543210 registration_confirmed en Ravi
 *
 * Defaults to Meta's built-in "hello_world" template (language en_US).
 * Needs WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID in sports_backend/.env.
 * On the test number, the recipient must be a verified number on the API Setup page.
 */
import dotenv from 'dotenv';
import { isWhatsappConfigured, normalizePhone, sendTemplateMessage } from '../src/services/whatsappService.js';

dotenv.config();

const [phone, template = 'hello_world', language = 'en_US', ...params] = process.argv.slice(2);

if (!phone) {
  console.error('Usage: node scripts/sendWhatsappTest.js <phone> [templateName] [languageCode] [params...]');
  process.exit(1);
}

if (!isWhatsappConfigured()) {
  console.error('WHATSAPP_TOKEN and/or WHATSAPP_PHONE_NUMBER_ID are not set in .env. Nothing was sent.');
  process.exit(1);
}

const normalized = normalizePhone(phone);
if (!normalized) {
  console.error('That does not look like a valid phone number.');
  process.exit(1);
}

console.log(`Sending template "${template}" (${language}) to ${normalized.slice(0, 4)}******${normalized.slice(-2)} ...`);
const result = await sendTemplateMessage(phone, template, params, language);
console.log(result);
process.exit(result.success ? 0 : 1);
