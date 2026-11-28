// The register's sales book: one Durable Object (SQLite) that keeps every sale from the
// shop tablet, and the shop's buyers. Being a single object means sales, cancels and login
// tries are handled one at a time, in order.

import { DurableObject } from 'cloudflare:workers';
import { ROLES, passwordFor, samePassword } from './auth.js';
import { discountGiven } from './sales.js';

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_TRIES_PER_WINDOW = 10;

const fromRow = (row) => ({
  id: row.id,
  code: row.code,
  day: row.day,
  createdAt: row.created_at,
  savedAt: row.saved_at,
  payment: row.payment,
  buyer: row.buyer_id ? { id: row.buyer_id, name: row.buyer_name, phone: row.buyer_phone } : null,
  items: JSON.parse(row.items),
  subtotal: row.subtotal,
  discount: row.discount,
  total: row.total,
  cashReceived: row.cash_received,
  change: row.change_given,
  status: row.status,
  cancelledAt: row.cancelled_at,
  cancelReason: row.cancel_reason
});

// Columns added after the first version; older books get them on start-up
const ADDED_SALE_COLUMNS = {
  buyer_id: 'TEXT',
  buyer_name: "TEXT NOT NULL DEFAULT ''",
  buyer_phone: "TEXT NOT NULL DEFAULT ''",
  discount_given: 'INTEGER'
};

export class PosLedger extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS sales (
        id            TEXT PRIMARY KEY,
        code          TEXT NOT NULL,
        day           TEXT NOT NULL,
        created_at    INTEGER NOT NULL,
        saved_at      INTEGER NOT NULL,
        payment       TEXT NOT NULL,
        items         TEXT NOT NULL,
        subtotal      INTEGER NOT NULL,
        discount      INTEGER NOT NULL,
        total         INTEGER NOT NULL,
        cash_received INTEGER,
        change_given  INTEGER,
        status        TEXT NOT NULL,
        cancelled_at  INTEGER,
        cancel_reason TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS sales_by_day ON sales (day, created_at);
      CREATE TABLE IF NOT EXISTS login_tries (
        ip           TEXT PRIMARY KEY,
        tries        INTEGER NOT NULL,
        window_start INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS buyers (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        phone      TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    this.upgrade();
  }

  /** Bring a sales book from an earlier version up to date. Safe to run on every start. */
  upgrade() {
    const have = new Set(this.sql.exec('PRAGMA table_info(sales)').toArray().map(c => c.name));
    for (const [column, type] of Object.entries(ADDED_SALE_COLUMNS)) {
      if (!have.has(column)) this.sql.exec(`ALTER TABLE sales ADD COLUMN ${column} ${type}`);
    }
    // Sales stored before discounts had their own column
    const missing = this.sql.exec('SELECT id, items, discount FROM sales WHERE discount_given IS NULL').toArray();
    for (const row of missing) {
      const given = discountGiven({ items: JSON.parse(row.items), discount: row.discount });
      this.sql.exec('UPDATE sales SET discount_given = ? WHERE id = ?', given, row.id);
    }
  }

  find(id) {
    const rows = this.sql.exec('SELECT * FROM sales WHERE id = ?', id).toArray();
    return rows.length ? fromRow(rows[0]) : null;
  }

  /**
   * Check a password, at most LOGIN_TRIES_PER_WINDOW tries per address every 15 minutes.
   * The try is counted before the password is compared, so tries sent at the same time
   * can't slip past the limit. A correct password clears the count.
   */
  async tryLogin(ip, role, given) {
    const now = Date.now();
    this.sql.exec('DELETE FROM login_tries WHERE window_start < ?', now - LOGIN_WINDOW_MS);
    const row = this.sql.exec('SELECT tries FROM login_tries WHERE ip = ?', ip).toArray()[0];
    if (row && row.tries >= LOGIN_TRIES_PER_WINDOW) return 'blocked';
    if (row) this.sql.exec('UPDATE login_tries SET tries = tries + 1 WHERE ip = ?', ip);
    else this.sql.exec('INSERT INTO login_tries (ip, tries, window_start) VALUES (?, 1, ?)', ip, now);

    const password = ROLES[role] && passwordFor(role, this.env);
    if (!password || !(await samePassword(given, password))) return 'wrong';
    this.sql.exec('DELETE FROM login_tries WHERE ip = ?', ip);
    return 'ok';
  }

  /** Store a sale. Sending the same sale again (a retry) returns the one already stored. */
  saveSale(sale) {
    const existing = this.find(sale.id);
    if (existing) return existing;
    const buyer = sale.buyer;
    this.sql.exec(
      `INSERT INTO sales (id, code, day, created_at, saved_at, payment, items, subtotal, discount,
                          total, cash_received, change_given, status, cancelled_at, cancel_reason,
                          buyer_id, buyer_name, buyer_phone, discount_given)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      sale.id, sale.code, sale.day, sale.createdAt, sale.savedAt, sale.payment,
      JSON.stringify(sale.items), sale.subtotal, sale.discount, sale.total,
      sale.cashReceived, sale.change, sale.status, sale.cancelledAt, sale.cancelReason,
      buyer ? buyer.id : null, buyer ? buyer.name : '', buyer ? buyer.phone : '', sale.discountGiven
    );
    if (buyer) this.saveBuyer(buyer);
    return this.find(sale.id);
  }

  /** Add a buyer, or update their name and phone if this copy is newer than the stored one. */
  saveBuyer(buyer) {
    this.sql.exec(
      `INSERT INTO buyers (id, name, phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, phone = excluded.phone, updated_at = excluded.updated_at
       WHERE excluded.updated_at > buyers.updated_at`,
      buyer.id, buyer.name, buyer.phone, buyer.updatedAt, buyer.updatedAt
    );
  }

  buyers() {
    return this.sql.exec('SELECT id, name, phone, updated_at FROM buyers ORDER BY name COLLATE NOCASE')
      .toArray()
      .map(b => ({ id: b.id, name: b.name, phone: b.phone, updatedAt: b.updated_at }));
  }

  /** Mark one of today's sales as cancelled. It stays in the book, with the time and reason. */
  cancelSale(id, reason, today) {
    const sale = this.find(id);
    if (!sale) return { error: 'not_found' };
    if (sale.status === 'cancelled') return { error: 'already_cancelled' };
    if (sale.day !== today) return { error: 'not_today' };
    this.sql.exec(
      "UPDATE sales SET status = 'cancelled', cancelled_at = ?, cancel_reason = ? WHERE id = ?",
      Date.now(), reason, id
    );
    return { sale: this.find(id) };
  }

  salesForDay(day) {
    return this.sql.exec('SELECT * FROM sales WHERE day = ? ORDER BY created_at, id', day).toArray().map(fromRow);
  }

  /**
   * Totals from `from` to `to` ("YYYY-MM-DD", both included). Cancelled sales are counted on
   * their own and left out of every other total. `groupBy` 'day' or 'month' adds a total for
   * each day or month in the range.
   */
  report(from, to, groupBy) {
    const summary = this.sql.exec(`
      SELECT
        COUNT(CASE WHEN status = 'done' THEN 1 END)                                AS count,
        COALESCE(SUM(CASE WHEN status = 'done' THEN total END), 0)                 AS total,
        COALESCE(SUM(CASE WHEN status = 'done' AND payment = 'cash' THEN total END), 0) AS cash,
        COALESCE(SUM(CASE WHEN status = 'done' AND payment = 'aba' THEN total END), 0)  AS aba,
        COALESCE(SUM(CASE WHEN status = 'done' THEN discount_given END), 0)        AS discounts,
        COUNT(CASE WHEN status = 'cancelled' THEN 1 END)                           AS cancelledCount,
        COALESCE(SUM(CASE WHEN status = 'cancelled' THEN total END), 0)            AS cancelledTotal
      FROM sales WHERE day BETWEEN ? AND ?`, from, to).one();

    // Biggest buyers first. Walk-in sales (no buyer) come back as one row with id null.
    const buyers = this.sql.exec(`
      SELECT s.buyer_id AS id,
             COALESCE(b.name, MAX(s.buyer_name)) AS name,
             COALESCE(b.phone, MAX(s.buyer_phone)) AS phone,
             COUNT(*) AS count,
             SUM(s.total) AS total
      FROM sales s LEFT JOIN buyers b ON b.id = s.buyer_id
      WHERE s.status = 'done' AND s.day BETWEEN ? AND ?
      GROUP BY s.buyer_id
      ORDER BY total DESC, count DESC`, from, to).toArray();

    let breakdown = [];
    if (groupBy === 'day' || groupBy === 'month') {
      const key = groupBy === 'month' ? 'substr(day, 1, 7)' : 'day';
      breakdown = this.sql.exec(`
        SELECT ${key} AS key, COUNT(*) AS count, SUM(total) AS total
        FROM sales WHERE status = 'done' AND day BETWEEN ? AND ?
        GROUP BY ${key} ORDER BY ${key}`, from, to).toArray();
    }
    return { summary, buyers, breakdown };
  }
}
