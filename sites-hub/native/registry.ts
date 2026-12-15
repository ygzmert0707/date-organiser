import { base64url, decodeBase64url, decodeUtf8, utf8 } from './encoding';
import type { AiMapping } from './federation';
import type { NativeInstallation } from './supabase';

type Query = {
  bind(...params: Array<string | number | null>): Query;
  first<Row>(): Promise<Row | null>;
  all<Row>(): Promise<{ results: Row[] }>;
  run(): Promise<unknown>;
};
export type NativeDatabase = { prepare(sql: string): Query; batch(statements: Query[]): Promise<unknown> };
type InstallationRow = {
  origin: string;
  subject: string;
  configuration: string;
  active: 0 | 1;
  identity_provider_id: string | null;
  service_account_id: string | null;
};
type MembershipRow = { email: string; site_user_id: string; origin: string; role: 'owner' | 'partner'; active: 0 | 1 };
export type SiteIdentity = { email: string; id: string };

export function createRegistry(db: NativeDatabase, secret: string) {
  const purpose = 'date-organiser:installation:v1';
  const key = crypto.subtle.digest('SHA-256', utf8.encode(purpose + '\0' + secret)).then(bytes =>
    crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']));
  const parameters = (origin: string, iv: Uint8Array<ArrayBuffer>) => ({
    name: 'AES-GCM', iv, additionalData: utf8.encode(purpose + '\0' + origin),
  });

  async function seal(config: NativeInstallation) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt(parameters(config.supabaseUrl, iv), await key, utf8.encode(JSON.stringify(config)));
    return base64url(iv) + '.' + base64url(new Uint8Array(bytes));
  }

  async function open(row: InstallationRow): Promise<NativeInstallation> {
    const [iv, cipher] = row.configuration.split('.');
    const bytes = await crypto.subtle.decrypt(parameters(row.origin, decodeBase64url(iv)), await key, decodeBase64url(cipher));
    return JSON.parse(decodeUtf8.decode(bytes)) as NativeInstallation;
  }

  function member(email: string) {
    return db.prepare('SELECT * FROM space_members WHERE email = ?').bind(email).first<MembershipRow>();
  }

  function installation(origin: string) {
    return db.prepare('SELECT * FROM installations WHERE origin = ?').bind(origin).first<InstallationRow>();
  }

  function bySiteUser(id: string) {
    return db.prepare('SELECT * FROM space_members WHERE site_user_id = ?').bind(id).first<MembershipRow>();
  }

  function partnerForOrigin(origin: string) {
    return db.prepare("SELECT * FROM space_members WHERE origin = ? AND role = 'partner'").bind(origin).first<MembershipRow>();
  }

  async function reserveOwner(config: NativeInstallation, owner: SiteIdentity) {
    const origin = config.supabaseUrl;
    const encrypted = await seal(config);
    try {
      await db.batch([
        db.prepare('INSERT INTO installations (origin, subject, configuration) VALUES (?, ?, ?)')
          .bind(origin, 'date-organiser:' + crypto.randomUUID(), encrypted),
        db.prepare("INSERT INTO space_members (email, site_user_id, origin, role) VALUES (?, ?, ?, 'owner')")
          .bind(owner.email, owner.id, origin),
      ]);
      return true;
    } catch (error) {
      const existing = await member(owner.email);
      if (existing?.origin === origin && existing.site_user_id === owner.id && existing.role === 'owner' && !existing.active) {
        return true;
      }
      if (existing || await bySiteUser(owner.id) || await installation(origin)) return false;
      throw error;
    }
  }

  async function activateOwner(config: NativeInstallation, owner: SiteIdentity) {
    await db.batch([
      db.prepare('UPDATE installations SET configuration = ?, active = 1 WHERE origin = ? AND active = 0')
        .bind(await seal(config), config.supabaseUrl),
      db.prepare("UPDATE space_members SET active = 1 WHERE email = ? AND site_user_id = ? AND origin = ? AND role = 'owner'")
        .bind(owner.email, owner.id, config.supabaseUrl),
    ]);
  }

  async function reservePartner(origin: string, partner: SiteIdentity) {
    try {
      await db.prepare("INSERT INTO space_members (email, site_user_id, origin, role) VALUES (?, ?, ?, 'partner')")
        .bind(partner.email, partner.id, origin).run();
      return true;
    } catch (error) {
      const existing = await member(partner.email);
      if (existing?.origin === origin && existing.site_user_id === partner.id && existing.role === 'partner') return true;
      const currentPartner = await partnerForOrigin(origin);
      if (existing || currentPartner || await bySiteUser(partner.id)) return false;
      throw error;
    }
  }

  function activatePartner(origin: string, partner: SiteIdentity) {
    return db.prepare("UPDATE space_members SET active = 1 WHERE email = ? AND site_user_id = ? AND origin = ? AND role = 'partner'")
      .bind(partner.email, partner.id, origin).run();
  }

  function setAiMapping(origin: string, mapping: AiMapping) {
    return db.prepare('UPDATE installations SET identity_provider_id = ?, service_account_id = ? WHERE origin = ? AND active = 1')
      .bind(mapping.identityProviderId, mapping.serviceAccountId, origin).run();
  }

  function connectedAfter(cursor: string, limit: number) {
    return db.prepare(`SELECT * FROM installations WHERE active = 1 AND origin > ?
      AND identity_provider_id IS NOT NULL AND service_account_id IS NOT NULL ORDER BY origin LIMIT ?`)
      .bind(cursor, limit).all<InstallationRow>();
  }

  return { member, installation, bySiteUser, partner: partnerForOrigin, reserveOwner, activateOwner, reservePartner, activatePartner, setAiMapping, connectedAfter, open };
}
