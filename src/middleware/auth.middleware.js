const { verifyAccessToken } = require('../modules/auth/auth.accessToken');

function authMiddleware(req, res, next) {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({ message: 'missing_authorization_header' });
    }

    const token = authHeader.split(' ')[1];

    if (!token) {
      return res.status(401).json({ message: 'invalid_authorization_format' });
    }

    // Strict HS256 + issuer + audience verification, with the
    // unscoped-token acceptance switch owned by
    // `auth.accessToken.verifyAccessToken`. Algorithm pinning is
    // enforced in both the strict and fallback paths.
    const decoded = verifyAccessToken(token);

    req.user = {
      user_id: decoded.user_id,
    };

    next();
  } catch (error) {
    return res.status(401).json({
      message: 'invalid_or_expired_token',
    });
  }
}

module.exports = authMiddleware;
