import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function parseVaultKey(value: string): Buffer {
  const key = /^[a-f\d]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  if (key.length !== 32) throw new Error('INTERVIEW_VAULT_KEY must contain a 32-byte key encoded as 64 hex characters or base64.');
  return key;
}

/** The vault key never enters SQLite or a plaintext configuration file. */
export function loadVaultKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  if (env.INTERVIEW_VAULT_KEY) return parseVaultKey(env.INTERVIEW_VAULT_KEY);
  if (process.platform !== 'darwin') throw new Error('Set INTERVIEW_VAULT_KEY to a 32-byte hex/base64 key. macOS uses Keychain automatically.');
  const service = 'Interview Master Local Vault';
  const account = 'vault-key-v1';
  try {
    const value = execFileSync('/usr/bin/security', ['find-generic-password', '-s', service, '-a', account, '-w'], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    return parseVaultKey(value);
  } catch (error) {
    // Only item-not-found authorizes creation. A locked or denied Keychain must fail closed.
    if ((error as { status?: number }).status !== 44) throw new Error('Could not read the Interview Master vault key from macOS Keychain. Unlock Keychain and retry.');
    const key = randomBytes(32);
    execFileSync('/usr/bin/security', ['add-generic-password', '-s', service, '-a', account, '-w', key.toString('base64')], { timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
    return key;
  }
}

export interface EncryptedBackup { version: 1; algorithm: 'AES-256-GCM'; kdf: 'scrypt'; salt: string; iv: string; tag: string; ciphertext: string }
function backupKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolveKey, reject) => scrypt(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolveKey(key)));
}
export async function encryptBackup(value: unknown, passphrase: string): Promise<EncryptedBackup> {
  const salt = randomBytes(16), iv = randomBytes(12);
  const key = await backupKey(passphrase, salt);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from('interview-master-backup:v1'));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return { version: 1, algorithm: 'AES-256-GCM', kdf: 'scrypt', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') };
  } finally { key.fill(0); }
}
export async function decryptBackup(backup: EncryptedBackup, passphrase: string): Promise<unknown> {
  const salt = Buffer.from(backup.salt, 'base64'), iv = Buffer.from(backup.iv, 'base64'), tag = Buffer.from(backup.tag, 'base64');
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) throw new Error('Invalid encrypted backup.');
  const key = await backupKey(passphrase, salt);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from('interview-master-backup:v1'));
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(backup.ciphertext, 'base64')), decipher.final()]).toString('utf8'));
  } finally { key.fill(0); }
}

export class VaultStore {
  private readonly db: DatabaseSync;
  private readonly key: Buffer;
  constructor(path = resolve('.data', 'vault.sqlite'), key = loadVaultKey()) {
    if (key.length !== 32) throw new Error('Vault encryption requires exactly 32 key bytes.');
    this.key = Buffer.from(key);
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; CREATE TABLE IF NOT EXISTS records (owner TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, iv BLOB NOT NULL, tag BLOB NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(owner,kind,id))');
  }

  private aad(owner: string, kind: string, id: string) { return Buffer.from(JSON.stringify([owner, kind, id])); }
  private decode<T>(owner: string, kind: string, id: string, row: Record<string, unknown>): T {
    const decipher = createDecipheriv('aes-256-gcm', this.key, row.iv as Uint8Array);
    decipher.setAAD(this.aad(owner, kind, id));
    decipher.setAuthTag(row.tag as Uint8Array);
    return JSON.parse(Buffer.concat([decipher.update(row.payload as Uint8Array), decipher.final()]).toString('utf8')) as T;
  }
  get<T>(owner: string, kind: string, id: string): T | undefined {
    const row = this.db.prepare('SELECT iv, tag, payload FROM records WHERE owner=? AND kind=? AND id=?').get(owner, kind, id);
    return row ? this.decode<T>(owner, kind, id, row) : undefined;
  }
  list<T>(owner: string, kind: string): T[] {
    return this.db.prepare('SELECT id, iv, tag, payload FROM records WHERE owner=? AND kind=? ORDER BY rowid').all(owner, kind).map(row => this.decode<T>(owner, kind, String(row.id), row));
  }
  put<T>(owner: string, kind: string, id: string, value: T): T {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(this.aad(owner, kind, id));
    const payload = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    this.db.prepare('INSERT INTO records(owner,kind,id,iv,tag,payload) VALUES(?,?,?,?,?,?) ON CONFLICT(owner,kind,id) DO UPDATE SET iv=excluded.iv,tag=excluded.tag,payload=excluded.payload').run(owner, kind, id, iv, cipher.getAuthTag(), payload);
    return value;
  }
  delete(owner: string, kind: string, id: string) { this.db.prepare('DELETE FROM records WHERE owner=? AND kind=? AND id=?').run(owner, kind, id); }
  deleteOwner(owner: string) { this.db.prepare('DELETE FROM records WHERE owner=?').run(owner); }
  transaction<T>(run: () => T): T {
    const nested=this.db.isTransaction;
    const savepoint=`nested_${randomUUID().replaceAll('-','')}`;
    this.db.exec(nested?`SAVEPOINT ${savepoint}`:'BEGIN IMMEDIATE');
    try { const value = run(); this.db.exec(nested?`RELEASE SAVEPOINT ${savepoint}`:'COMMIT'); return value; }
    catch (error) { if(nested){this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);}else this.db.exec('ROLLBACK'); throw error; }
  }
  close() { this.db.close(); this.key.fill(0); }
}
