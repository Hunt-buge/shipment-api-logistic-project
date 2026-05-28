const crypto = require('crypto');

const HEADER_NAME = 'x-request-id';
const RESPONSE_HEADER = 'X-Request-Id';
// Length-bounded alphanumeric/underscore/hyphen pattern. Accept inbound
// values only when they fit a shape no log/grep tool will choke on; an
// attacker cannot inject control characters, whitespace, or oversize
// blobs through this header.
const INBOUND_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function isSaneInboundId(value) {
    return typeof value === 'string' && INBOUND_PATTERN.test(value);
}

function generateId() {
    return crypto.randomUUID();
}

function requestId(req, res, next) {
    const inbound = req.headers && req.headers[HEADER_NAME];
    const id = isSaneInboundId(inbound) ? inbound : generateId();
    req.id = id;
    res.setHeader(RESPONSE_HEADER, id);
    next();
}

module.exports = requestId;
module.exports.isSaneInboundId = isSaneInboundId;
