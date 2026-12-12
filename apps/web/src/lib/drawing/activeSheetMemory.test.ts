import { describe, expect, it } from 'vitest';
import {
  ACTIVE_SHEET_STORAGE_KEY,
  MAX_REMEMBERED_SHEETS,
  loadActiveSheet,
  rememberActiveSheet
} from './activeSheetMemory';

function memoryStorage(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set(ACTIVE_SHEET_STORAGE_KEY, initial);
  let writes = 0;
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writes += 1;
      values.set(key, value);
    },
    writes: () => writes
  };
}

describe('activeSheetMemory (#2104)', () => {
  it('remembers the last sheet shown per project', () => {
    const storage = memoryStorage();
    expect(loadActiveSheet('a', storage)).toBeNull();
    rememberActiveSheet('a', 'sheet_3', storage);
    rememberActiveSheet('b', 'sheet_1', storage);
    rememberActiveSheet('a', 'sheet_2', storage);
    expect(loadActiveSheet('a', storage)).toBe('sheet_2');
    expect(loadActiveSheet('b', storage)).toBe('sheet_1');
  });

  it('does not rewrite storage for the sheet already remembered last', () => {
    const storage = memoryStorage();
    rememberActiveSheet('a', 'sheet_3', storage);
    rememberActiveSheet('a', 'sheet_3', storage);
    expect(storage.writes()).toBe(1);
  });

  it('forgets the least recently shown project beyond its bound', () => {
    const storage = memoryStorage();
    for (let index = 0; index <= MAX_REMEMBERED_SHEETS; index += 1)
      rememberActiveSheet(`p${index}`, `s${index}`, storage);
    expect(loadActiveSheet('p0', storage)).toBeNull();
    expect(loadActiveSheet('p1', storage)).toBe('s1');
    expect(loadActiveSheet(`p${MAX_REMEMBERED_SHEETS}`, storage)).toBe(
      `s${MAX_REMEMBERED_SHEETS}`
    );
  });

  it('reads damaged or foreign values as nothing remembered', () => {
    for (const raw of ['not json', '{"a":"s"}', '[["a"],[1,2],"x"]'])
      expect(loadActiveSheet('a', memoryStorage(raw))).toBeNull();
    const storage = memoryStorage('[["a",1],["b","s"]]');
    expect(loadActiveSheet('b', storage)).toBe('s');
    rememberActiveSheet('a', 's', storage);
    expect(loadActiveSheet('a', storage)).toBe('s');
  });

  it('keeps working without storage', () => {
    expect(loadActiveSheet('a', null)).toBeNull();
    expect(() => rememberActiveSheet('a', 's', null)).not.toThrow();
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      }
    };
    expect(() => rememberActiveSheet('a', 's', full)).not.toThrow();
  });
});
