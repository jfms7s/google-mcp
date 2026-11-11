import Database from 'better-sqlite3';
import { migrate } from './schema.js';

export type Level = 'read' | 'modify' | 'delete';

export type Person = {
  id: number;
  googleSub: string;
  email: string;
  sealedRefreshToken: string;
  scopes: string[];
  createdAt: Date;
  lastSeenAt: Date | null;
};

export type TokenRow = {
  id: number;
  personId: number;
  name: string;
  level: Level;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
};

export type AllowedEntry = {
  email: string;
  addedAt: Date;
  person: { id: number; lastSeenAt: Date | null } | null;
};

export type PersonInput = {
  googleSub: string;
  email: string;
  sealedRefreshToken: string;
  scopes: string[];
};

export type Store = {
  allowEmail(email: string): void;
  disallowEmail(email: string): boolean;
  isAllowed(email: string): boolean;
  listAllowed(): AllowedEntry[];
  upsertPerson(p: PersonInput): Person;
  getPerson(id: number): Person | undefined;
  getPersonByEmail(email: string): Person | undefined;
  deletePerson(id: number): void;
  createToken(personId: number, name: string, level: Level, hash: string): TokenRow;
  listTokens(personId: number): TokenRow[];
  revokeToken(personId: number, tokenId: number): boolean;
  findActiveToken(hash: string): { token: TokenRow; person: Person } | undefined;
  touch(tokenId: number): void;
  close(): void;
};

type PersonDb = {
  id: number;
  google_sub: string;
  email: string;
  refresh_token: string;
  scopes: string;
  created_at: string;
  last_seen_at: string | null;
};

type TokenDb = {
  id: number;
  person_id: number;
  name: string;
  level: Level;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

const date = (s: string): Date => new Date(s);
const dateOrNull = (s: string | null): Date | null => (s === null ? null : new Date(s));
const norm = (email: string): string => email.trim().toLowerCase();

const toPerson = (r: PersonDb): Person => ({
  id: r.id,
  googleSub: r.google_sub,
  email: r.email,
  sealedRefreshToken: r.refresh_token,
  scopes: r.scopes === '' ? [] : r.scopes.split(' '),
  createdAt: date(r.created_at),
  lastSeenAt: dateOrNull(r.last_seen_at),
});

const toToken = (r: TokenDb): TokenRow => ({
  id: r.id,
  personId: r.person_id,
  name: r.name,
  level: r.level,
  createdAt: date(r.created_at),
  lastUsedAt: dateOrNull(r.last_used_at),
  revokedAt: dateOrNull(r.revoked_at),
});

export function openStore(path: string, now: () => Date = () => new Date()): Store {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('temp_store = MEMORY');
  migrate(db);

  const stamp = (): string => now().toISOString();

  const insertAllowed = db.prepare(
    'INSERT OR IGNORE INTO allowed_emails (email, added_at) VALUES (?, ?)',
  );
  const deleteAllowed = db.prepare('DELETE FROM allowed_emails WHERE email = ?');
  const selectAllowed = db.prepare('SELECT 1 FROM allowed_emails WHERE email = ?');
  const selectAllowedList = db.prepare(
    `SELECT a.email AS email, a.added_at AS added_at, p.id AS person_id, p.last_seen_at AS last_seen_at
     FROM allowed_emails a LEFT JOIN people p ON p.email = a.email
     ORDER BY a.email`,
  );

  const upsert = db.prepare(
    `INSERT INTO people (google_sub, email, refresh_token, scopes, created_at)
     VALUES (@googleSub, @email, @sealed, @scopes, @now)
     ON CONFLICT (google_sub) DO UPDATE SET
       email = excluded.email,
       refresh_token = excluded.refresh_token,
       scopes = excluded.scopes`,
  );
  const personBySub = db.prepare('SELECT * FROM people WHERE google_sub = ?');
  const personById = db.prepare('SELECT * FROM people WHERE id = ?');
  const personByEmail = db.prepare('SELECT * FROM people WHERE email = ?');
  const removePerson = db.prepare('DELETE FROM people WHERE id = ?');

  const insertToken = db.prepare(
    'INSERT INTO tokens (person_id, name, level, hash, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  const tokenById = db.prepare('SELECT * FROM tokens WHERE id = ?');
  const tokensByPerson = db.prepare('SELECT * FROM tokens WHERE person_id = ? ORDER BY id DESC');
  const revoke = db.prepare(
    'UPDATE tokens SET revoked_at = ? WHERE id = ? AND person_id = ? AND revoked_at IS NULL',
  );
  const activeByHash = db.prepare('SELECT * FROM tokens WHERE hash = ? AND revoked_at IS NULL');
  const touchToken = db.prepare('UPDATE tokens SET last_used_at = ? WHERE id = ?');
  const touchPerson = db.prepare(
    'UPDATE people SET last_seen_at = ? WHERE id = (SELECT person_id FROM tokens WHERE id = ?)',
  );

  const getPerson = (id: number): Person | undefined => {
    const r = personById.get(id) as PersonDb | undefined;
    return r && toPerson(r);
  };

  return {
    allowEmail: (email) => {
      insertAllowed.run(norm(email), stamp());
    },
    disallowEmail: (email) => deleteAllowed.run(norm(email)).changes > 0,
    isAllowed: (email) => selectAllowed.get(norm(email)) !== undefined,
    listAllowed: () =>
      (
        selectAllowedList.all() as {
          email: string;
          added_at: string;
          person_id: number | null;
          last_seen_at: string | null;
        }[]
      ).map((r) => ({
        email: r.email,
        addedAt: date(r.added_at),
        person:
          r.person_id === null ? null : { id: r.person_id, lastSeenAt: dateOrNull(r.last_seen_at) },
      })),

    upsertPerson: (p) => {
      upsert.run({
        googleSub: p.googleSub,
        email: norm(p.email),
        sealed: p.sealedRefreshToken,
        scopes: p.scopes.join(' '),
        now: stamp(),
      });
      return toPerson(personBySub.get(p.googleSub) as PersonDb);
    },
    getPerson,
    getPersonByEmail: (email) => {
      const r = personByEmail.get(norm(email)) as PersonDb | undefined;
      return r && toPerson(r);
    },
    deletePerson: (id) => {
      removePerson.run(id);
    },

    createToken: (personId, name, level, hash) => {
      const { lastInsertRowid } = insertToken.run(personId, name, level, hash, stamp());
      return toToken(tokenById.get(lastInsertRowid) as TokenDb);
    },
    listTokens: (personId) => (tokensByPerson.all(personId) as TokenDb[]).map(toToken),
    revokeToken: (personId, tokenId) => revoke.run(stamp(), tokenId, personId).changes > 0,
    findActiveToken: (hash) => {
      const row = activeByHash.get(hash) as TokenDb | undefined;
      if (!row) return undefined;
      const person = getPerson(row.person_id);
      return person && { token: toToken(row), person };
    },
    touch: (tokenId) => {
      const at = stamp();
      db.transaction(() => {
        touchToken.run(at, tokenId);
        touchPerson.run(at, tokenId);
      })();
    },
    close: () => {
      db.close();
    },
  };
}
