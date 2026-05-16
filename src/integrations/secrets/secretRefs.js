const APPROVED_SECRET_REF_PREFIXES = Object.freeze([
    'env:',
    'ssm:',
    'secrets-manager:',
    'vault:',
]);

const INVALID_SECRET_REF = 'invalid_secret_ref';

function isSecretRef(value) {
    if (typeof value !== 'string') {
        return false;
    }

    return APPROVED_SECRET_REF_PREFIXES.some((prefix) => {
        if (!value.startsWith(prefix)) {
            return false;
        }
        return value.slice(prefix.length).trim().length > 0;
    });
}

function validateSecretRef(value) {
    if (!isSecretRef(value)) {
        throw new Error(INVALID_SECRET_REF);
    }
    return value;
}

module.exports = {
    APPROVED_SECRET_REF_PREFIXES,
    INVALID_SECRET_REF,
    isSecretRef,
    validateSecretRef,
};
