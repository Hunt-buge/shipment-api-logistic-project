/**
 * Jest config for the Shanoo external/staging QC suites.
 *
 * The root jest.config.cjs only collects `**​/tests/**​/*.test.js`, so the
 * normal `npm test` run never touches `tests/qc/*.qc.js`. This config exists
 * purely so QC suites can be run on demand against a deployed environment.
 *
 * Run:
 *   npx jest --config tests/qc/jest.qc.config.js --runInBand
 */
module.exports = {
    testEnvironment: 'node',
    rootDir: '../..',
    setupFiles: ['dotenv/config'],
    testMatch: ['**/tests/qc/**/*.qc.js'],
};
