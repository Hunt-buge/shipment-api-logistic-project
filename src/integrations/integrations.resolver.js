const integrationsRepository = require('./integrations.repository');
const integrationsAccountsRepository = require('./integrations_accounts.repository');
const {
  DEFAULT_SCOPE_GLOBAL,
  DEFAULT_SCOPE_ACCOUNT_EXPLICIT,
} = require('./integrations.constants');

function isPlainObject(value) {
  if (Object.prototype.toString.call(value) !== '[object Object]') {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Plain object overrides merge into base plain objects. Arrays and non-plain
// values use replacement semantics: the override value wins outright.
function mergePlainObjects(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return override;
  }

  const result = { ...base };
  for (const overrideKey of Object.keys(override)) {
    const baseValue = base[overrideKey];
    const overrideValue = override[overrideKey];
    if (isPlainObject(baseValue) && isPlainObject(overrideValue)) {
      result[overrideKey] = mergePlainObjects(baseValue, overrideValue);
    } else {
      result[overrideKey] = overrideValue;
    }
  }
  return result;
}

async function resolveIntegration({ key, account_id }) {
  const base = await integrationsRepository.findIntegrationByKey(key);

  if (!base) {
    throw new Error('integration_not_configured');
  }

  if (base.is_active === false) {
    throw new Error('integration_disabled');
  }

  const hasAccountContext = account_id !== undefined && account_id !== null;

  if (!hasAccountContext) {
    if (base.default_scope === DEFAULT_SCOPE_GLOBAL) {
      return {
        key: base.key,
        default_scope: base.default_scope,
        config: base.config,
        secrets: base.secrets,
      };
    }

    throw new Error('integration_not_enabled_for_account');
  }

  const accountRow = await integrationsAccountsRepository.findIntegrationAccount({
    account_id,
    integration_key: key,
  });

  if (base.default_scope === DEFAULT_SCOPE_GLOBAL) {
    if (!accountRow) {
      return {
        key: base.key,
        default_scope: base.default_scope,
        config: base.config,
        secrets: base.secrets,
      };
    }

    if (accountRow.is_active === false) {
      throw new Error('integration_blocked_for_account');
    }

    return {
      key: base.key,
      default_scope: base.default_scope,
      config: mergePlainObjects(base.config, accountRow.config_overrides),
      secrets: mergePlainObjects(base.secrets, accountRow.secrets_overrides),
      rules: accountRow.rules,
    };
  }

  if (base.default_scope === DEFAULT_SCOPE_ACCOUNT_EXPLICIT) {
    if (!accountRow || accountRow.is_active !== true) {
      throw new Error('integration_not_enabled_for_account');
    }

    return {
      key: base.key,
      default_scope: base.default_scope,
      config: mergePlainObjects(base.config, accountRow.config_overrides),
      secrets: mergePlainObjects(base.secrets, accountRow.secrets_overrides),
      rules: accountRow.rules,
    };
  }

  throw new Error('integration_not_configured');
}

module.exports = {
  resolveIntegration,
};
