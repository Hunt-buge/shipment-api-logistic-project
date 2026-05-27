// Sanitize an attacker-controllable string before interpolating it into
// a single-line `console.warn` so a CRLF embedded in (for example) a
// User-Agent or X-Forwarded-For value cannot forge new log lines that
// pollute server-side grep when investigating replays, CSRF rejects, or
// other security events. The cap also defends against megabyte-scale
// junk being written into shared log storage.

const DEFAULT_MAX_LENGTH = 256;

function safeLogValue(value, maxLength = DEFAULT_MAX_LENGTH) {
    if (typeof value !== 'string') {
        return '';
    }
    const stripped = value.replace(/[\r\n]+/g, ' ');
    if (stripped.length <= maxLength) {
        return stripped;
    }
    return stripped.slice(0, maxLength);
}

module.exports = {
    safeLogValue,
};
