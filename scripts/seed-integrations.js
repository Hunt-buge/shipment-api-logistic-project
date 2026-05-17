// Explicit Bird integration seed path.
//
// Runtime code must never auto-create Bird config. This script is the
// only sanctioned way to install or update the base `integrations`
// document for `key: 'bird'`. It validates the seed against the
// already-built Bird validator (`validateBirdInstallation`) so there is
// one contract, not a second mini-contract: every required value comes
// from env and the
// write fails closed when anything is missing, blank, or not a secret
// reference. No hidden defaults.
//
// Importable without side effects: requiring this module does not load
// `.env` and does not connect to Mongo. Mongo connection and `.env`
// loading happen only when the file is executed directly as a CLI.

const mongoose = require('mongoose');

const IntegrationsModel = require('../src/integrations/integrations.model');
const { DEFAULT_SCOPE_GLOBAL } = require('../src/integrations/integrations.constants');
const { BIRD_INTEGRATION_KEY } = require('../src/integrations/bird/bird.constants');
const { validateBirdInstallation } = require('../src/integrations/bird/bird.config');

// Build the Bird base-integration document from env and validate it
// through the Bird validator. The base `integrations` document carries no
// top-level `rules` field — account activation/overrides/rules live in
// `integrations_accounts`, which this script never touches.
function buildBirdIntegrationSeed(env = process.env) {
    const template = {
        project_id: env.BIRD_AUTH_OTP_TEMPLATE_PROJECT_ID,
        locale: env.BIRD_AUTH_OTP_TEMPLATE_LOCALE,
    };
    if (env.BIRD_AUTH_OTP_TEMPLATE_VERSION !== undefined) {
        template.version = env.BIRD_AUTH_OTP_TEMPLATE_VERSION;
    }

    const config = {
        workspace_id: env.BIRD_WORKSPACE_ID,
        message_triggers: {
            auth_otp: {
                channel_id: env.BIRD_AUTH_OTP_CHANNEL_ID,
                template,
            },
        },
    };

    const secrets = {
        access_key_ref: env.BIRD_ACCESS_KEY_REF,
    };

    // Fail closed through the owning Bird validator. It throws
    // `bird_config_invalid` / `bird_secrets_invalid` on any missing,
    // blank, or non-reference value and never echoes the offending value.
    validateBirdInstallation({ config, secrets });

    return {
        key: BIRD_INTEGRATION_KEY,
        name: 'Bird',
        is_active: true,
        default_scope: DEFAULT_SCOPE_GLOBAL,
        config,
        secrets,
    };
}

// Upsert exactly one base `integrations` document for Bird. Idempotent:
// re-running with the same env converges on the same document.
async function seedBirdIntegration({
    env = process.env,
    model = IntegrationsModel,
} = {}) {
    const seed = buildBirdIntegrationSeed(env);

    return model.findOneAndUpdate(
        { key: BIRD_INTEGRATION_KEY },
        { $set: seed },
        { upsert: true, new: true, runValidators: true },
    );
}

async function seedIntegrations({
    env = process.env,
    model = IntegrationsModel,
} = {}) {
    const bird = await seedBirdIntegration({ env, model });
    return { bird };
}

module.exports = {
    buildBirdIntegrationSeed,
    seedBirdIntegration,
    seedIntegrations,
};

if (require.main === module) {
    // CLI-only side effects: load env and connect to Mongo here so the
    // module stays import-safe for tests.
    require('dotenv').config();

    (async () => {
        const mongoUri = process.env.MONGO_URI;
        if (!mongoUri) {
            console.error('MONGO_URI is required to seed integrations');
            process.exit(1);
        }

        try {
            await mongoose.connect(mongoUri);
            const result = await seedIntegrations();
            // Safe message only: never print the document, config,
            // secrets, or secret references.
            console.log(`Seeded integrations: ${Object.keys(result).join(', ')}`);
        } catch (error) {
            console.error(`Failed to seed integrations: ${error.message}`);
            process.exitCode = 1;
        } finally {
            await mongoose.disconnect();
        }
    })();
}
