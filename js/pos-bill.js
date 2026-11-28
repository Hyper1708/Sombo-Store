// The bills being rung up, shown as tabs: a customer on the phone can wait in one tab while
// the next customer is served in another. All open bills are saved on the tablet after every
// change, so a reload or a closed browser doesn't lose them.

const MAX_BILLS = 10;

let bills = [];
let bill = null; // the bill in the tab that is open

const newBill = () => {
    let number = 1;
    while (bills.some(b => b.number === number)) number += 1;
    return { key: crypto.randomUUID(), number, lines: [], discount: 0, buyer: null };
};

const saveBill = () => saved.set('pos-bills', { bills, active: bill.key });

(() => {
    const kept = saved.get('pos-bills', null);
    if (kept && Array.isArray(kept.bills) && kept.bills.length) {
        bills = kept.bills.map(b => ({ buyer: null, discount: 0, lines: [], ...b }));
        bill = bills.find(b => b.key === kept.active) || bills[0];
        return;
    }
    // A bill left open by the first version of the register (one bill only)
    const old = saved.get('pos-bill', null);
    bill = newBill();
    if (old && Array.isArray(old.lines)) Object.assign(bill, { lines: old.lines, discount: old.discount || 0 });
    bills = [bill];
    saveBill();
    saved.remove('pos-bill');
})();

const billName = (b) => b.buyer ? b.buyer.name : `Bill ${b.number}`;
const totalOf = (b) => {
    const subtotal = b.lines.reduce((sum, line) => sum + line.qty * line.price, 0);
    return subtotal - Math.min(b.discount, subtotal);
};

const billSubtotal = () => bill.lines.reduce((sum, line) => sum + line.qty * line.price, 0);
const billDiscount = () => Math.min(bill.discount, billSubtotal());
const billTotal = () => billSubtotal() - billDiscount();

const billIsFull = () => {
    if (bill.lines.length < MAX_LINES) return false;
    showToast(`A bill can have up to ${MAX_LINES} different items. Finish this one first.`, 4000);
    return true;
};

const addToBill = (product) => {
    const same = product.id && bill.lines.find(l => l.productId === product.id);
    if (!same && billIsFull()) return;
    if (same) {
        same.qty = Math.min(same.qty + 1, MAX_QTY);
    } else {
        bill.lines.push({
            key: crypto.randomUUID(),
            productId: product.id,
            name: product.name,
            qty: 1,
            price: product.price ?? 0,
            listPrice: product.price ?? null // the sheet price; null for items typed by hand
        });
    }
    saveBill();
    renderBill();
    const line = same || bill.lines[bill.lines.length - 1];
    const row = document.querySelector(`.line[data-key="${line.key}"]`);
    if (row) {
        row.scrollIntoView({ block: 'nearest' });
        row.classList.add('flash');
        // An item without a sheet price needs its price typed straight away
        if (!line.price) {
            openBill();
            row.querySelector('.price').focus();
        }
    }
    showToast(`${line.name} × ${line.qty}`, 1200);
};

const lineNote = (line) => {
    if (line.listPrice == null) return line.productId ? 'No price in sheet' : 'Typed by hand';
    if (line.price === line.listPrice) return '';
    return `Sheet price ${money(line.listPrice)}`;
};

const lineHtml = (line) => `
    <div class="line${line.price ? '' : ' no-price'}${line.listPrice != null && line.price !== line.listPrice ? ' changed' : ''}" data-key="${line.key}">
        <div class="line-top">
            <span class="line-name">${escapeHtml(line.name)}${line.productId ? ` <small>#${escapeHtml(line.productId)}</small>` : ''}</span>
            <button type="button" class="line-remove" aria-label="Remove ${escapeHtml(line.name)}">×</button>
        </div>
        <div class="line-edit">
            <label>Qty <input class="qty" inputmode="numeric" autocomplete="off" value="${line.qty}"></label>
            <span>×</span>
            <label>Price <input class="price money-input" inputmode="numeric" autocomplete="off" value="${line.price ? plainNumber(line.price) : ''}" placeholder="0"></label>
            <span class="line-total">${money(line.qty * line.price)}</span>
        </div>
        <div class="line-note">${escapeHtml(lineNote(line))}</div>
    </div>
`;

const renderTabs = () => {
    document.getElementById('bill-tabs').innerHTML = bills.map(b => `
        <div class="bill-tab${b === bill ? ' active' : ''}" data-key="${b.key}">
            <button type="button" class="tab-open">
                <span class="tab-name">${escapeHtml(billName(b))}</span>
                <span class="tab-total">${b.lines.length ? money(totalOf(b)) : 'Empty'}</span>
            </button>
            <button type="button" class="tab-close" aria-label="Close ${escapeHtml(billName(b))}">×</button>
        </div>
    `).join('');
    document.getElementById('btn-new-bill').disabled = bills.length >= MAX_BILLS;
    document.querySelector('.bill-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
};

const renderBuyerRow = () => {
    const button = document.getElementById('btn-buyer');
    button.innerHTML = bill.buyer
        ? `<span class="buyer-label">Buyer</span> <strong>${escapeHtml(bill.buyer.name)}</strong>${bill.buyer.phone ? ` <span class="muted">${escapeHtml(bill.buyer.phone)}</span>` : ''}`
        : '<span class="buyer-label">Buyer</span> <strong>Walk-in</strong> <span class="muted">· tap to choose</span>';
    button.classList.toggle('chosen', !!bill.buyer);
};

const renderBill = () => {
    renderTabs();
    renderBuyerRow();
    document.getElementById('bill-lines').innerHTML = bill.lines.length
        ? bill.lines.map(lineHtml).join('')
        : '<p class="muted pad">Tap a product to add it.</p>';
    const discountInput = document.getElementById('bill-discount');
    if (document.activeElement !== discountInput) discountInput.value = bill.discount ? plainNumber(bill.discount) : '';
    renderBillTotals();
};

const renderBillTotals = () => {
    const count = bill.lines.reduce((sum, l) => sum + l.qty, 0);
    document.getElementById('bill-subtotal').textContent = money(billSubtotal());
    document.getElementById('bill-total').textContent = money(billTotal());
    document.getElementById('bill-discount').classList.toggle('invalid', bill.discount > billSubtotal());
    const empty = bill.lines.length === 0;
    const cantPay = empty || bill.lines.some(l => l.qty < 1);
    document.getElementById('btn-pay-cash').disabled = cantPay;
    document.getElementById('btn-pay-aba').disabled = cantPay;
    document.getElementById('bill-bar').textContent = empty
        ? `${billName(bill)} is empty${bills.length > 1 ? ` · ${bills.length} bills open` : ''}  ▲`
        : `${billName(bill)} · ${plainNumber(count)} item${count > 1 ? 's' : ''} · ${money(billTotal())}  ▲`;
    // Keep the open tab's total up to date while typing
    const tabTotal = document.querySelector('.bill-tab.active .tab-total');
    if (tabTotal) tabTotal.textContent = bill.lines.length ? money(billTotal()) : 'Empty';
};

/** Update one line after typing, without redrawing the inputs the cashier is typing in. */
const refreshLine = (line) => {
    const row = document.querySelector(`.line[data-key="${line.key}"]`);
    row.querySelector('.line-total').textContent = money(line.qty * line.price);
    row.querySelector('.line-note').textContent = lineNote(line);
    row.classList.toggle('no-price', !line.price);
    row.classList.toggle('changed', line.listPrice != null && line.price !== line.listPrice);
    renderBillTotals();
};

const billLines = document.getElementById('bill-lines');

billLines.addEventListener('input', (e) => {
    const row = e.target.closest('.line');
    const line = row && bill.lines.find(l => l.key === row.dataset.key);
    if (!line) return;
    if (e.target.classList.contains('qty')) line.qty = Math.min(digitsOf(e.target.value), MAX_QTY);
    if (e.target.classList.contains('price')) line.price = Math.min(digitsOf(e.target.value), MAX_PRICE);
    saveBill();
    refreshLine(line);
});

// Tidy a number once the cashier leaves the box: at least 1 item, prices with commas
billLines.addEventListener('focusout', (e) => {
    const row = e.target.closest('.line');
    const line = row && bill.lines.find(l => l.key === row.dataset.key);
    if (!line) return;
    if (e.target.classList.contains('qty')) {
        if (line.qty < 1) line.qty = 1;
        e.target.value = line.qty;
    }
    if (e.target.classList.contains('price')) e.target.value = line.price ? plainNumber(line.price) : '';
    saveBill();
    refreshLine(line);
});

// Select the whole number on tap, so typing replaces it
document.addEventListener('focusin', (e) => {
    if (e.target.matches('.qty, .money-input')) setTimeout(() => e.target.select(), 0);
});

billLines.addEventListener('click', (e) => {
    const button = e.target.closest('.line-remove');
    if (!button) return;
    const key = button.closest('.line').dataset.key;
    bill.lines = bill.lines.filter(l => l.key !== key);
    saveBill();
    renderBill();
});

const discountInput = document.getElementById('bill-discount');
discountInput.addEventListener('input', () => {
    bill.discount = Math.min(digitsOf(discountInput.value), MAX_PRICE * 10);
    saveBill();
    renderBillTotals();
});
discountInput.addEventListener('focusout', () => {
    // A discount can't be more than the bill
    bill.discount = billDiscount();
    discountInput.value = bill.discount ? plainNumber(bill.discount) : '';
    saveBill();
    renderBillTotals();
});

// ===== Tabs =====

const showBill = (key) => {
    bill = bills.find(b => b.key === key) || bills[0];
    saveBill();
    renderBill();
};

const addBill = () => {
    if (bills.length >= MAX_BILLS) {
        showToast(`Up to ${MAX_BILLS} bills can be open. Finish or close one first.`, 4000);
        return;
    }
    const added = newBill();
    bills.push(added);
    showBill(added.key);
};

/** Take a bill off the tabs (always keeps one tab open). */
const removeBill = (key) => {
    const index = bills.findIndex(b => b.key === key);
    if (index === -1) return;
    const wasOpen = bills[index] === bill;
    bills.splice(index, 1);
    if (!bills.length) bills.push(newBill());
    showBill(wasOpen ? bills[Math.max(0, index - 1)].key : bill.key);
};

/** After a sale: the paid bill closes and the one before it (a customer on hold) opens. */
const finishBill = () => removeBill(bill.key);

document.getElementById('btn-new-bill').addEventListener('click', addBill);

document.getElementById('bill-tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('.bill-tab');
    if (!tab) return;
    const target = bills.find(b => b.key === tab.dataset.key);
    if (e.target.closest('.tab-close')) {
        if (target.lines.length && !confirm(`Close ${billName(target)}? Its items will be removed.`)) return;
        removeBill(target.key);
        return;
    }
    showBill(target.key);
});

document.getElementById('btn-clear-bill').addEventListener('click', () => {
    if (bill.lines.length && !confirm(`Remove all items from ${billName(bill)}?`)) return;
    bill.lines = [];
    bill.discount = 0;
    saveBill();
    renderBill();
});

// Narrow screens (tablet held upright): the bill slides up over the products
const openBill = () => document.body.classList.add('bill-open');
document.getElementById('bill-bar').addEventListener('click', openBill);
document.getElementById('btn-close-bill').addEventListener('click', () => document.body.classList.remove('bill-open'));

// ===== Item typed by hand =====

const openCustomItem = () => {
    if (billIsFull()) return;
    document.getElementById('custom-form').reset();
    openDialog('custom-dialog');
    document.getElementById('custom-name').focus();
};

document.getElementById('custom-form').addEventListener('submit', (e) => {
    const name = document.getElementById('custom-name').value.trim();
    const price = Math.min(digitsOf(document.getElementById('custom-price').value), MAX_PRICE);
    const qty = Math.min(Math.max(digitsOf(document.getElementById('custom-qty').value), 1), MAX_QTY);
    if (!name || !price) {
        e.preventDefault();
        showToast('Type a name and a price');
        return;
    }
    bill.lines.push({ key: crypto.randomUUID(), productId: '', name: name.slice(0, 100), qty, price, listPrice: null });
    saveBill();
    renderBill();
});
