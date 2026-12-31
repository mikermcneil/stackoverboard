/**
 * Opt-in preview of the published Sails MCP hook, separate from the original
 * conference demo endpoints. Only explicitly selected public world reads.
 */

const enabled = process.env.STACKOVERBOARD_MCP_PREVIEW === 'true';

module.exports.mcp = Object.assign({
  enabled,
  tools: {
    'world/get-lore': { name: 'getLore', effect: 'read', scopes: ['world:read'] },
    'world/get-levels': { name: 'getLevels', effect: 'read', scopes: ['world:read'] },
    'world/get-world-facts': { name: 'getWorldFacts', effect: 'read', scopes: ['world:read'] },
  },
}, enabled ? {
  path: '/mcp/public',
  allowedHosts: [process.env.STACKOVERBOARD_MCP_HOST || '127.0.0.1:1341'],
  allowedOrigins: [],
} : {});
