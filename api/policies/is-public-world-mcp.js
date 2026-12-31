/**
 * An explicit anonymous principal for public world knowledge only. Never
 * inherit the browser's game session or grant account/game write scopes.
 */
module.exports = function (req, unusedRes, next) {
  req.mcp = { subject: 'public-world-reader', scopes: ['world:read'] };
  return next();
};
