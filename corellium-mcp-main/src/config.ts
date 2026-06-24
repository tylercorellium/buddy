export const CORELLIUM_API_KEY = process.env.CORELLIUM_API_KEY || '';
export const CORELLIUM_API_HOST = process.env.CORELLIUM_API_HOST || '';

// HTTP transport config
export const MCP_PORT = parseInt(process.env.MCP_PORT || '3100', 10);
export const MCP_COORDINATOR_URL = process.env.MCP_COORDINATOR_URL || CORELLIUM_API_HOST || 'http://localhost:1111';
export const MCP_ALLOWED_ORIGINS = process.env.MCP_ALLOWED_ORIGINS
  ? process.env.MCP_ALLOWED_ORIGINS.split(',').map((s) => s.trim())
  : undefined;

export const maskKey = (key: string) => (key ? key.slice(0, 4) + '...' + key.slice(-4) : '');
