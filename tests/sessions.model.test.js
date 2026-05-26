const SessionsModel = require('../src/modules/sessions/sessions.model');
const { SUPPORTED_OTP_CHANNELS } = require('../src/modules/otp_requests/otp_requests.constants');

describe('sessions.model schema', () => {
    const paths = SessionsModel.schema.paths;
    const loginMethodEnum = paths.login_method.enumValues;

    it('derives login_method enum from SUPPORTED_OTP_CHANNELS', () => {
        const expected = SUPPORTED_OTP_CHANNELS.map((channel) => `${channel}_otp`);
        expect(loginMethodEnum).toEqual(expected);
    });

    it('does not include email_password in the login_method enum', () => {
        expect(loginMethodEnum).not.toContain('email_password');
    });

    it('declares login_method as required', () => {
        expect(paths.login_method.options.required).toBe(true);
    });
});
