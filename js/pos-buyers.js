// Buyers: pick one for the open bill, add a new one, or fix a name or phone.
// The list is kept on the tablet and refreshed from the Worker. A new or changed buyer reaches
// the Worker with their next sale, so it works without internet too.

let buyers = saved.get('pos-buyers', []); // { id, name, phone, updatedAt }
let editingBuyerId = null;                // set while the form edits an existing buyer

const saveBuyers = () => saved.set('pos-buyers', buyers);

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/** Same number however it was typed: digits only, and +855 12… counts as 012… */
const phoneKey = (phone) => {
    const digits = String(phone || '').replace(/\D/g, '');
    return digits.startsWith('855') ? '0' + digits.slice(3) : digits;
};

/** Add the Worker's list to the tablet's, keeping whichever copy of each buyer is newer. */
const refreshBuyers = async () => {
    try {
        const { buyers: fromServer } = await cashierCall('buyers');
        const byId = new Map(buyers.map(b => [b.id, b]));
        fromServer.forEach(b => {
            const mine = byId.get(b.id);
            if (!mine || b.updatedAt >= mine.updatedAt) byId.set(b.id, b);
        });
        buyers = [...byId.values()].sort(byName);
        saveBuyers();
    } catch {
        // Offline: the saved list still works
    }
};

const chooseBuyer = (buyer) => {
    bill.buyer = buyer ? { ...buyer } : null;
    saveBill();
    renderBill();
    closeDialog('buyer-dialog');
    if (buyer) showToast(`${billName(bill)}: ${buyer.name}`, 1500);
};

// ===== Dialog =====

const buyerSearch = document.getElementById('buyer-search');

const renderBuyerList = () => {
    const query = buyerSearch.value.trim().toLowerCase();
    const queryPhone = phoneKey(query);
    const matches = buyers.filter(b => !query
        || b.name.toLowerCase().includes(query)
        || (queryPhone.length >= 3 && phoneKey(b.phone).includes(queryPhone)));
    const list = document.getElementById('buyer-list');
    list.innerHTML = matches.slice(0, 50).map(b => `
        <button type="button" class="buyer-option${bill.buyer?.id === b.id ? ' current' : ''}" data-id="${escapeHtml(b.id)}">
            <strong>${escapeHtml(b.name)}</strong>
            <span class="muted">${escapeHtml(b.phone || 'no phone')}</span>
        </button>
    `).join('') || `<p class="muted pad">${buyers.length ? 'No buyer matches.' : 'No buyers yet. Add the first one below.'}</p>`;
};

/** The add / edit form. `buyer` set means editing that buyer. */
const showBuyerForm = (buyer) => {
    editingBuyerId = buyer ? buyer.id : null;
    document.getElementById('buyer-form-title').textContent = buyer ? `Edit ${buyer.name}` : 'New buyer';
    document.getElementById('buyer-save').textContent = buyer ? 'Save' : 'Add buyer';
    const query = buyerSearch.value.trim();
    const looksLikePhone = /^[\d+\s()-]+$/.test(query);
    document.getElementById('buyer-name').value = buyer ? buyer.name : (looksLikePhone ? '' : query);
    document.getElementById('buyer-phone').value = buyer ? buyer.phone : (looksLikePhone ? query : '');
    renderPhoneWarning();
};

/** A phone already saved for another buyer: offer that buyer instead of a duplicate. */
const phoneOwner = () => {
    const key = phoneKey(document.getElementById('buyer-phone').value);
    if (key.length < 6) return null;
    return buyers.find(b => b.id !== editingBuyerId && phoneKey(b.phone) === key) || null;
};

const renderPhoneWarning = () => {
    const owner = phoneOwner();
    const el = document.getElementById('buyer-phone-warning');
    el.hidden = !owner;
    if (owner) {
        el.innerHTML = `This phone is already saved for <strong>${escapeHtml(owner.name)}</strong>.
            <button type="button" class="btn ghost" data-id="${escapeHtml(owner.id)}">Choose ${escapeHtml(owner.name)}</button>`;
    }
};

const openBuyerDialog = () => {
    buyerSearch.value = '';
    document.getElementById('buyer-dialog-title').textContent = `Buyer for Bill ${bill.number}`;
    document.getElementById('buyer-walk-in').hidden = !bill.buyer;
    document.getElementById('buyer-edit').hidden = !bill.buyer;
    renderBuyerList();
    showBuyerForm(null);
    openDialog('buyer-dialog');
    buyerSearch.focus();
};

document.getElementById('btn-buyer').addEventListener('click', openBuyerDialog);

buyerSearch.addEventListener('input', () => {
    renderBuyerList();
    if (!editingBuyerId) showBuyerForm(null);
});

document.getElementById('buyer-list').addEventListener('click', (e) => {
    const option = e.target.closest('.buyer-option');
    const buyer = option && buyers.find(b => b.id === option.dataset.id);
    if (buyer) chooseBuyer(buyer);
});

document.getElementById('buyer-phone-warning').addEventListener('click', (e) => {
    const button = e.target.closest('[data-id]');
    const buyer = button && buyers.find(b => b.id === button.dataset.id);
    if (buyer) chooseBuyer(buyer);
});

document.getElementById('buyer-phone').addEventListener('input', renderPhoneWarning);

document.getElementById('buyer-walk-in').addEventListener('click', () => chooseBuyer(null));

document.getElementById('buyer-edit').addEventListener('click', () => {
    const buyer = buyers.find(b => b.id === bill.buyer?.id) || bill.buyer;
    showBuyerForm(buyer);
    document.getElementById('buyer-name').focus();
});

document.getElementById('buyer-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('buyer-name').value.replace(/\s+/g, ' ').trim().slice(0, 100);
    const phone = document.getElementById('buyer-phone').value.replace(/[^\d+\s()-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!name) {
        showToast('Type the buyer\'s name');
        return;
    }
    if (phoneOwner()) {
        showToast('This phone is already saved for another buyer');
        return;
    }
    const buyer = { id: editingBuyerId || crypto.randomUUID(), name, phone, updatedAt: Date.now() };
    buyers = [...buyers.filter(b => b.id !== buyer.id), buyer].sort(byName);
    saveBuyers();
    // Open bills for this buyer show the new name too
    bills.forEach(b => { if (b.buyer?.id === buyer.id) b.buyer = { ...buyer }; });
    chooseBuyer(buyer);
});
