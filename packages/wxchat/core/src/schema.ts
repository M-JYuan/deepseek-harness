import { chmodSync, closeSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA_VERSION = 3
const APPLICATION_ID = 0x57584348
const schema = `
CREATE TABLE accounts(source TEXT NOT NULL, accountId TEXT NOT NULL, lastSyncAt INTEGER NOT NULL,
  PRIMARY KEY(source,accountId)) STRICT;
CREATE TABLE conversations(uid TEXT PRIMARY KEY, source TEXT NOT NULL, accountId TEXT NOT NULL, name TEXT NOT NULL,
  FOREIGN KEY(source,accountId) REFERENCES accounts(source,accountId)) STRICT;
CREATE INDEX accounts_by_source ON conversations(source,accountId);
CREATE TABLE messages(id INTEGER PRIMARY KEY, uid TEXT NOT NULL UNIQUE, convUid TEXT NOT NULL REFERENCES conversations(uid),
  timestamp INTEGER NOT NULL, senderName TEXT NOT NULL, isSelf INTEGER NOT NULL, type TEXT NOT NULL,
  text TEXT NOT NULL, voiceTranscript TEXT NOT NULL, localTranscript TEXT NOT NULL DEFAULT '') STRICT;
CREATE INDEX timeline ON messages(convUid,timestamp,id);
CREATE INDEX recent ON messages(timestamp,id);
CREATE VIRTUAL TABLE search USING fts5(text,senderName,voiceTranscript,localTranscript,content='messages',content_rowid='id',tokenize='trigram');
CREATE TRIGGER index_new AFTER INSERT ON messages BEGIN
  INSERT INTO search(rowid,text,senderName,voiceTranscript,localTranscript) VALUES(new.id,new.text,new.senderName,new.voiceTranscript,new.localTranscript);
END;
CREATE TRIGGER index_changed AFTER UPDATE OF text,senderName,voiceTranscript,localTranscript ON messages BEGIN
  INSERT INTO search(search,rowid,text,senderName,voiceTranscript,localTranscript) VALUES('delete',old.id,old.text,old.senderName,old.voiceTranscript,old.localTranscript);
  INSERT INTO search(rowid,text,senderName,voiceTranscript,localTranscript) VALUES(new.id,new.text,new.senderName,new.voiceTranscript,new.localTranscript);
END;
CREATE TRIGGER index_deleted AFTER DELETE ON messages BEGIN
  INSERT INTO search(search,rowid,text,senderName,voiceTranscript,localTranscript) VALUES('delete',old.id,old.text,old.senderName,old.voiceTranscript,old.localTranscript);
END;
CREATE TABLE assets(digest TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL) STRICT;
CREATE TABLE media(id INTEGER PRIMARY KEY, messageUid TEXT NOT NULL REFERENCES messages(uid), digest TEXT NOT NULL REFERENCES assets(digest),
  name TEXT NOT NULL, transcript TEXT NOT NULL DEFAULT '', UNIQUE(messageUid,digest)) STRICT;
PRAGMA application_id=${APPLICATION_ID};
PRAGMA user_version=${SCHEMA_VERSION};`

function privatePath(root: string): string {
  if (root === ':memory:') return root
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (!lstatSync(root).isDirectory()) throw /* plain-error: data-root validation fails loud at load */ new Error('Invalid workbench directory')
  chmodSync(root, 0o700)
  const path = join(root, 'hub.sqlite')
  try {
    closeSync(openSync(path, 'wx', 0o600))
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.nlink !== 1) throw /* plain-error: data-root validation fails loud at load */ new Error('Invalid workbench file')
    chmodSync(path, 0o600)
  }
  return path
}

/**
 * Open a dedicated archive. Never adopt another application's file or a newer schema.
 * @param root - Private workbench subdirectory, or `:memory:` for tests.
 * @returns A ready connection owned by the calling service.
 */
export function openArchive(root: string): DatabaseSync {
  const db = new DatabaseSync(privatePath(root))
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE')
    const version = db.prepare('PRAGMA user_version').get()?.user_version
    const app = db.prepare('PRAGMA application_id').get()?.application_id
    if (version === 0 && app === 0 && !db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get()) db.exec(schema)
    else if (app === APPLICATION_ID && version === 1) {
      db.exec(`ALTER TABLE media ADD COLUMN transcript TEXT NOT NULL DEFAULT '';
        UPDATE media SET transcript=(SELECT localTranscript FROM messages WHERE messages.uid=media.messageUid)
        WHERE id IN (SELECT MAX(id) FROM media JOIN assets USING(digest) WHERE mime='audio/wav' GROUP BY messageUid);
        PRAGMA user_version=2`)
    } else if (app === APPLICATION_ID && version === 2) {
      // v3: deleting threads removes messages, so the FTS index needs a delete trigger and a rebuild of stale rows.
      db.exec(`CREATE TRIGGER index_deleted AFTER DELETE ON messages BEGIN
        INSERT INTO search(search,rowid,text,senderName,voiceTranscript,localTranscript) VALUES('delete',old.id,old.text,old.senderName,old.voiceTranscript,old.localTranscript);
      END;
      INSERT INTO search(search) VALUES('rebuild');
      PRAGMA user_version=${SCHEMA_VERSION}`)
    } else if (app !== APPLICATION_ID || version !== SCHEMA_VERSION) throw /* plain-error: schema mismatch fails loud at load */ new Error('Unsupported archive schema')
    db.exec('COMMIT; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
