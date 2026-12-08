import mysql from 'mysql2/promise'
import { config } from '../config/index.js'

// Kolom JSON dari schema.sql. MySQL 8 mengirimnya bertipe JSON dan mysql2 langsung mem-parse;
// MariaDB menyimpannya sebagai LONGTEXT (tipe BLOB di protokol), jadi di-parse di sini.
const JSON_COLUMNS = new Set(['photos', 'facilities', 'closed_days', 'holidays', 'pending_changes', 'raw_response', 'data'])

function typeCast(field, next) {
  if (field.type === 'BLOB' && JSON_COLUMNS.has(field.name)) {
    const text = field.string()
    return text == null ? null : JSON.parse(text)
  }
  return next()
}

// DATETIME disimpan dalam UTC; kolom DATE (tanggal kunjungan) dikembalikan apa adanya
// sebagai string YYYY-MM-DD agar tidak bergeser zona waktu.
export const pool = mysql.createPool({
  ...config.db,
  connectionLimit: 10,
  timezone: 'Z',
  dateStrings: ['DATE'],
  decimalNumbers: true,
  namedPlaceholders: true,
  typeCast,
})

export const query = async (sql, params) => (await pool.query(sql, params))[0]

/**
 * Jalankan fn sambil memegang named lock (GET_LOCK, ada di MySQL dan MariaDB). Pemanggil lain dengan
 * nama yang sama, termasuk dari proses lain, menunggu sampai lock dilepas atau timeout.
 */
export async function withLock(name, fn, timeoutSeconds = 10) {
  const conn = await pool.getConnection()
  try {
    const [[{ ok }]] = await conn.query('SELECT GET_LOCK(?, ?) AS ok', [name, timeoutSeconds])
    if (ok !== 1) throw new Error(`Lock ${name} tidak didapat dalam ${timeoutSeconds} detik.`)
    try {
      return await fn()
    } finally {
      await conn.query('SELECT RELEASE_LOCK(?)', [name])
    }
  } finally {
    conn.release()
  }
}

/** Jalankan fn di dalam transaksi; commit bila berhasil, rollback bila melempar. */
export async function transaction(fn) {
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const result = await fn(conn)
    await conn.commit()
    return result
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}
