// Checking and adding up register sales. The tablet sends what was sold; the totals,
// change and discounts are always worked out here, never taken from the tablet.

const DAY_MS = 24 * 60 * 60 * 1000;
const PHNOM_PENH_OFFSET_MS = 7 * 60 * 60 * 1000; // UTC+7 all year (no daylight saving)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_LINES = 200;
const MAX_QTY = 100_000;
const MAX_PRICE = 100_000_000; // riel, per item
const MAX_CASH = 1_000_000_000_000; // the tablet accepts at most 12 digits

/** "2026-11-26": the shop's calendar day (Phnom Penh time) for a moment in ms. */
export const shopDay = (ms) => new Date(ms + PHNOM_PENH_OFFSET_MS).toISOString().slice(0, 10);

export const isDay = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * The first and last day of a report period, as "YYYY-MM-DD" strings (they sort like dates).
 * period: 'day' ("2026-11-28"), 'month' ("2026-11") or 'year' ("2026"). Null if the key is wrong.
 */
export function periodRange(period, key) {
  if (period === 'day') return isDay(key) ? { from: key, to: key } : null;
  if (period === 'month') return /^\d{4}-(0[1-9]|1[0-2])$/.test(key) ? { from: `${key}-01`, to: `${key}-31` } : null;
  if (period === 'year') return /^\d{4}$/.test(key) ? { from: `${key}-01-01`, to: `${key}-12-31` } : null;
  return null;
}

/** The current period key: "2026-11-28", "2026-11" or "2026". */
export const currentPeriodKey = (period, now = Date.now()) =>
  shopDay(now).slice(0, period === 'year' ? 4 : period === 'month' ? 7 : 10);

/** Short code printed on the receipt; the tablet derives the same one from the sale id. */
export const saleCode = (id) => id.slice(0, 6).toUpperCase();

const whole = (value, min, max) => (Number.isInteger(value) && value >= min && value <= max ? value : null);

/** One line of plain text: control characters become spaces, then trimmed and capped. */
export const cleanText = (value, max) =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';

/** Phone numbers keep digits, spaces, + ( ) and -. */
export const cleanPhone = (value) =>
  typeof value === 'string' ? value.replace(/[^\d+\s()-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20) : '';

/**
 * The buyer sent with a sale ({ id, name, phone, updatedAt }), or null for a walk-in.
 * Buyers are made on the tablet and reach the Worker with their sales, so a buyer added
 * while the internet is down is never lost.
 */
export function readBuyer(raw, now = Date.now()) {
  if (raw == null) return { buyer: null };
  const id = typeof raw.id === 'string' ? raw.id.toLowerCase() : '';
  const name = cleanText(raw.name, 100);
  if (!UUID.test(id) || !name) return { error: 'bad_buyer' };
  const t = raw.updatedAt;
  const updatedAt = Number.isInteger(t) && t > 0 && t < now + 10 * 60 * 1000 ? t : now;
  return { buyer: { id, name, phone: cleanPhone(raw.phone), updatedAt } };
}

/**
 * Check a sale sent by the tablet and work out its totals.
 * Returns { sale } ready to store, or { error } with a short code.
 */
export function readSale(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return { error: 'bad_sale' };

  const id = typeof raw.id === 'string' ? raw.id.toLowerCase() : '';
  if (!UUID.test(id)) return { error: 'bad_id' };

  const payment = raw.payment;
  if (payment !== 'cash' && payment !== 'aba') return { error: 'bad_payment' };

  if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > MAX_LINES) {
    return { error: 'bad_items' };
  }
  const items = [];
  for (const line of raw.items) {
    const name = cleanText(line?.name, 100);
    const qty = whole(line?.qty, 1, MAX_QTY);
    const price = whole(line?.price, 0, MAX_PRICE);
    // The sheet price at the time of sale (null for an item typed by hand)
    const hasListPrice = line?.listPrice != null;
    const listPrice = hasListPrice ? whole(line.listPrice, 0, MAX_PRICE) : null;
    if (!name || qty === null || price === null || (hasListPrice && listPrice === null)) {
      return { error: 'bad_item' };
    }
    const productId = cleanText(line?.productId == null ? '' : String(line.productId), 20);
    items.push({ productId, name, qty, price, listPrice });
  }

  const subtotal = items.reduce((sum, i) => sum + i.qty * i.price, 0);
  const discount = raw.discount == null ? 0 : whole(raw.discount, 0, subtotal);
  if (discount === null) return { error: 'bad_discount' };
  const total = subtotal - discount;

  const { buyer, error: buyerError } = readBuyer(raw.buyer, now);
  if (buyerError) return { error: buyerError };

  let cashReceived = null;
  let change = null;
  if (payment === 'cash') {
    cashReceived = whole(raw.cashReceived, total, Math.max(total, MAX_CASH));
    if (cashReceived === null) return { error: 'bad_cash' };
    change = cashReceived - total;
  }

  // When the sale happened on the tablet (it may upload later). A clock that is far off
  // is not trusted; the upload time is used instead.
  const t = raw.createdAt;
  const createdAt = Number.isInteger(t) && t > now - 30 * DAY_MS && t < now + 10 * 60 * 1000 ? t : now;

  return {
    sale: {
      id,
      code: saleCode(id),
      day: shopDay(createdAt),
      createdAt,
      savedAt: now,
      payment,
      buyer,
      items,
      subtotal,
      discount,
      total,
      discountGiven: discountGiven({ items, discount }),
      cashReceived,
      change,
      status: 'done',
      cancelledAt: null,
      cancelReason: ''
    }
  };
}

/** Money taken off sheet prices on one sale: lowered item prices plus the bill discount. */
export function discountGiven(sale) {
  const cuts = sale.items.reduce(
    (sum, i) => sum + (i.listPrice != null && i.price < i.listPrice ? (i.listPrice - i.price) * i.qty : 0), 0
  );
  return cuts + sale.discount;
}
