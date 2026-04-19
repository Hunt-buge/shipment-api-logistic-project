function cleanInput(input) {
    if (!input) return '';
    return String(input).replace(/[\s\-()]/g, '').trim();
}

// 👉 Syria-optimized normalization (can be swapped later)
function normalizePhoneNumber(input) {
    let phone = cleanInput(input);

    if (!phone) return null;

    // convert 00 → +
    if (phone.startsWith('00')) {
        phone = '+' + phone.slice(2);
    }

    // remove duplicate local 0 after country code
    if (phone.startsWith('+9630')) {
        phone = '+963' + phone.slice(5);
    }

    // local format 09xxxxxxxx
    if (phone.startsWith('09') && phone.length === 10) {
        return '+963' + phone.slice(1);
    }

    // local format 9xxxxxxxx
    if (phone.startsWith('9') && phone.length === 9) {
        return '+963' + phone;
    }

    // already international +963
    if (phone.startsWith('+963')) {
        return phone;
    }

    // fallback: reject unknown formats for now
    return null;
}

// 👉 Validation (current scope: Syrian mobile only)
function isValidPhoneNumber(normalized) {
    if (!normalized) return false;

    // +9639XXXXXXXX
    return /^\+9639\d{8}$/.test(normalized);
}

module.exports = {
    normalizePhoneNumber,
    isValidPhoneNumber,
};