import crypto from 'node:crypto';

const ENVELOPE_PREFIX = 'v1';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

/**
 * Derives a 32-byte AES-256 key using:
 *   1. Explicit masterKeyInput argument (for testing / callers)
 *   2. process.env.INTEGRATIONS_MASTER_KEY
 *   3. process.env.SUPABASE_SERVICE_ROLE_KEY (fallback)
 * Throws a clear error if none are available.
 */
export function deriveVaultKey(masterKeyInput?: string): Buffer {
  const source = (
    masterKeyInput ??
    process.env.INTEGRATIONS_MASTER_KEY ??
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
    ''
  ).trim();

  if (!source) {
    throw new Error(
      'Missing vault encryption key: set INTEGRATIONS_MASTER_KEY or SUPABASE_SERVICE_ROLE_KEY.'
    );
  }

  return crypto.createHash('sha256').update(source, 'utf8').digest();
}

/**
 * Encrypts plaintext using AES-256-GCM with a random 12-byte IV.
 * Envelope format: `v1:<iv_b64>:<tag_b64>:<ciphertext_b64>`
 */
export function encryptSecret(
  plaintext: string,
  masterKeyInput?: string
): string {
  const key = deriveVaultKey(masterKeyInput);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return [
    ENVELOPE_PREFIX,
    iv.toString('base64'),
    tag.toString('base64'),
    encrypted.toString('base64'),
  ].join(':');
}

/**
 * Decrypts a `v1:<iv_b64>:<tag_b64>:<ciphertext_b64>` AES-256-GCM envelope.
 * Throws on invalid format, auth tag length mismatch, tampered ciphertext, or wrong key.
 */
export function decryptSecret(
  envelope: string,
  masterKeyInput?: string
): string {
  const parts = envelope.split(':');
  if (parts.length !== 4 || parts[0] !== ENVELOPE_PREFIX) {
    throw new Error('Invalid encrypted secret envelope format.');
  }

  const [, ivB64, tagB64, ciphertextB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');

  if (iv.length !== IV_BYTES) {
    throw new Error('Invalid IV length in encrypted secret envelope.');
  }
  if (tag.length !== AUTH_TAG_BYTES) {
    throw new Error('Invalid authentication tag length in encrypted secret envelope.');
  }

  const key = deriveVaultKey(masterKeyInput);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);

  return decrypted.toString('utf8');
}

/**
 * Never exposes full secret content.
 * Returns `'••••'` for strings of length <= 6, else `'••••' + last 4 characters`.
 */
export function maskSecret(plaintext: string): string {
  if (!plaintext || plaintext.length <= 6) {
    return '••••';
  }
  return `••••${plaintext.slice(-4)}`;
}
