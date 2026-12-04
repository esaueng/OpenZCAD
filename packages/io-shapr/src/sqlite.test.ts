import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { openShaprDatabase } from './sqlite';

it('streams text and blob cells from the read-only SQLite workspace', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'openzcad-shapr-sqlite-'));
  try {
    const file = join(directory, 'workspace.sqlite');
    const writer = new DatabaseSync(file);
    try {
      writer.exec(`
        CREATE TABLE Settings (SettingName TEXT, SettingValue);
        INSERT INTO Settings VALUES ('WorkspaceSchemaVersion', 269);
        INSERT INTO Settings VALUES ('BlobSetting', X'010203');
      `);
    } finally {
      writer.close();
    }
    const bytes = Uint8Array.from(await readFile(file));
    const workspace = await openShaprDatabase(bytes, bytes.byteLength);
    try {
      const rows = workspace.rows?.(
        'SELECT SettingName, SettingValue FROM Settings ORDER BY RowID LIMIT 3'
      );
      expect([...(rows ?? [])]).toEqual([
        { SettingName: 'WorkspaceSchemaVersion', SettingValue: 269 },
        { SettingName: 'BlobSetting', SettingValue: new Uint8Array([1, 2, 3]) }
      ]);
    } finally {
      workspace.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
