import crypto from 'node:crypto';

const ENVELOPE_VERSION = 'v1';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;

const globalCryptoStore = globalThis as typeof globalThis & {
  __melodyXOAuthEphemeralKey?: Buffer;
};

function resolveEncryptionKey(): Buffer {
  const configured = process.env['OAUTH_TOKEN_ENCRYPTION_KEY']?.trim();
  if (configured) {
    // Accept 64-char hex key directly
    if (/^[0-9a-fA-F]{64}$/.test(configured)) {
      return Buffer.from(configured, 'hex');
    }
    // Accept 32-byte base64 key directly
    if (/^[A-Za-z0-9+/=]{43,44}$/.test(configured)) {
      const decoded = Buffer.from(configured, 'base64');
      if (decoded.length === 32) {
        return decoded;
      }
    }
    // Otherwise derive a fixed 32-byte key via SHA-256
    return crypto.createHash('sha256').update(configured, 'utf8').digest();
  }

  // Safe ephemeral per-process fallback (never hardcoded) for local dev/preview
  if (!globalCryptoStore.__melodyXOAuthEphemeralKey) {
    globalCryptoStore.__melodyXOAuthEphemeralKey = crypto.randomBytes(32);
  }
  return globalCryptoStore.__melodyXOAuthEphemeralKey;
}

/**
 * Encrypts an OAuth access or refresh token with AES-256-GCM.
 * Returns a versioned envelope safe for server-side session memory or locked DB storage.
 */
export function encryptOAuthToken(plaintext: string): string {
  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENVELOPE_VERSION}.${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

/**
 * Decrypts a versioned AES-256-GCM OAuth token envelope.
 * Returns null if the envelope is malformed or fails authentication verification.
 */
export function decryptOAuthToken(envelope: string | null | undefined): string | null {
  if (!envelope || typeof envelope !== 'string') return null;
  const parts = envelope.split('.');
  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) return null;

  try {
    const key = resolveEncryptionKey();
    const iv = Buffer.from(parts[1], 'base64url');
    const authTag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
      return null;
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Generates a cryptographically random PKCE verifier and S256 code challenge.
 */
export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = crypto
    .createHash('sha256')
    .update(codeVerifier, 'utf8')
    .digest('base64url');
  return { codeVerifier, codeChallenge };
}

/**
 * Returns whether a persistent encryption key has been explicitly configured via env var.
 */
export function isPersistentTokenEncryptionConfigured(): boolean {
  return Boolean(process.env['OAUTH_TOKEN_ENCRYPTION_KEY']?.trim());
}
