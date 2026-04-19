const jwt = require('jsonwebtoken');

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

    const secret = process.env.JWT_ACCESS_SECRET;

    if (!secret) {
      throw new Error('JWT_ACCESS_SECRET is not defined');
    }

    const decoded = jwt.verify(token, secret);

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