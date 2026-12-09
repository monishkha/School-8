import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const envPath = path.resolve(__dirname, '..', '.env');

const ENV_PRIORITY_KEYS = new Set([
  'SUPER_ADMIN_EMAIL',
  'SUPER_ADMIN_PASSWORD',
  'SUPER_ADMIN_PASSCODE',
  'SESSION_SECRET',
]);

const parsed = dotenv.config({ path: envPath }).parsed;
if (parsed) {
  for (const [key, value] of Object.entries(parsed)) {
    const existing = process.env[key];
    if (
      (ENV_PRIORITY_KEYS.has(key) && String(value).trim() !== '') ||
      existing === undefined ||
      String(existing).trim() === ''
    ) {
      process.env[key] = value;
    }
  }
}
