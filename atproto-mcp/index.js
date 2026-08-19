/**
 * Samwell ATProto MCP Tool Layer
 * 
 * Clean barrel export for all AT Protocol tools.
 * This is the main entrypoint MCP should import.
 * 
 * All tools follow the same high-quality patterns:
 * - Direct @atproto/api usage
 * - Full safety, verification, and audit logging
 * - Consistent error handling and structured returns
 */

const { postToBluesky } = require('./tools/postToBluesky');
const { getNotifications } = require('./tools/getNotifications');
const { sendDm } = require('./tools/sendDm');
const { checkDmAvailability } = require('./tools/checkDmAvailability');
const { searchPosts } = require('./tools/searchPosts');

// Main tool registry
const tools = {
  postToBluesky,
  getNotifications,
  sendDm,
  checkDmAvailability,
  searchPosts
};

module.exports = {
  ...tools,
  tools,           // For MCP auto-discovery
  version: '1.0.0',
  name: 'samwell-atproto-mcp'
};

// For easy testing
if (require.main === module) {
  console.log('Samwell ATProto MCP Tools loaded successfully.');
  console.log('Available tools:', Object.keys(tools));
}