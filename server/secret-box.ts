import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { asErrorMessage } from './errors';

const PREFIX = 'enc:v1:';

/**
 * Encrypts small secrets for storage on disk with AES-256-GCM.
 * Values are stored as enc:v1:<iv>.<tag>.<ciphertext> (base64url parts).
 */
export class SecretBox {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) {
      throw new Error('SecretBox key must be 32 bytes.');
    }
    this.key = key;
  }

  static loadOrCreate(dataDir: string): SecretBox {
    mkdirSync(dataDir, { recursive: true });
    const keyPath = path.join(dataDir, 'secret.key');
    let key: Buffer;
    if (existsSync(keyPath)) {
      const raw = readFileSync(keyPath, 'utf8').trim();
      if (!/^[0-9a-f]{64}$/i.test(raw)) {
        throw new Error(`The secret key at ${keyPath} is not valid. Restore it from a backup or delete it to start with a new key.`);
      }
      key = Buffer.from(raw, 'hex');
    } else {
      key = randomBytes(32);
      writeFileSync(keyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
      try {
        chmodSync(keyPath, 0o600);
      } catch {
        // Windows does not enforce POSIX permissions in the same way.
      }
    }
    return new SecretBox(key);
  }

  isEncrypted(value: unknown): value is string {
    return typeof value === 'string' && value.startsWith(PREFIX);
  }

  encrypt(plain: string): string {
    if (!plain) return '';
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
  }

  decrypt(value: string): string {
    if (!value) return '';
    if (!this.isEncrypted(value)) return value;
    try {
      const [ivPart, tagPart, dataPart] = value.slice(PREFIX.length).split('.');
      if (!ivPart || !tagPart || !dataPart) throw new Error('Missing encrypted parts.');
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(ivPart, 'base64url'));
      decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64url')), decipher.final()]).toString('utf8');
    } catch (error) {
      throw new Error(`Cannot decrypt a stored secret. Check data/secret.key. (${asErrorMessage(error)})`);
    }
  }

  /** Decrypt a value if it is encrypted, otherwise return it as-is. */
  open(value: unknown): string {
    if (typeof value !== 'string') return '';
    return this.isEncrypted(value) ? this.decrypt(value) : value;
  }
}
