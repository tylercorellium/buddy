import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as tools from './tools';
import { MCP_PORT, MCP_ALLOWED_ORIGINS, CORELLIUM_API_KEY, CORELLIUM_API_HOST } from './config';
import { startHttpServer } from './transports/http';

declare global {
  var __basedir: string;
}
global.__basedir = __dirname;

function createServer(): McpServer {
  const server = new McpServer({
    name: 'corellium-mcp',
    version: '1.0.0',
    capabilities: {
      logging: {},
      tools: {},
    },
  });

  // Workflow helper — register first so agents discover it early
  tools.registerHelperTool(server);

  // Projects
  tools.registerCreateProjectTool(server);
  tools.registerListProjectsTool(server);
  tools.registerDeleteProjectTool(server);
  tools.registerUpdateProjectTool(server);
  tools.registerListProjectDevicesTool(server);
  tools.registerGetVpnConfigTool(server);

  // Devices
  tools.registerCreateDeviceTool(server);
  tools.registerListDevicesTool(server);
  tools.registerDeleteDeviceTool(server);
  tools.registerGetDeviceTool(server);
  tools.registerGetDeviceStatusTool(server);
  tools.registerUpdateDeviceTool(server);

  // Device lifecycle
  tools.registerStartDeviceTool(server);
  tools.registerStopDeviceTool(server);
  tools.registerRebootDeviceTool(server);
  tools.registerPauseDeviceTool(server);
  tools.registerUnpauseDeviceTool(server);

  // Device interaction
  tools.registerUnlockDeviceTool(server);
  tools.registerLockDeviceTool(server);
  tools.registerSendInputTool(server);
  tools.registerRotateDeviceTool(server);
  tools.registerSendMessageTool(server);
  tools.registerCreateScreenshotTool(server);

  // Apps
  tools.registerInstallAppTool(server);
  tools.registerListAppsTool(server);
  tools.registerGetAppInstallStatusTool(server);
  tools.registerUploadFileTool(server);
  tools.registerRunAppTool(server);
  tools.registerKillAppTool(server);
  tools.registerUninstallAppTool(server);

  // Snapshots
  tools.registerListSnapshotsTool(server);
  tools.registerCreateSnapshotTool(server);
  tools.registerRestoreSnapshotTool(server);
  tools.registerDeleteSnapshotTool(server);
  tools.registerRenameSnapshotTool(server);

  // Network monitoring
  tools.registerEnableNetworkMonitorTool(server);
  tools.registerDisableNetworkMonitorTool(server);
  tools.registerDownloadPcapTool(server);
  tools.registerEnableExposedPortTool(server);
  tools.registerDisableExposedPortTool(server);

  // Console & debugging
  tools.registerGetConsoleLogTool(server);
  tools.registerEnableCoreTraceTool(server);
  tools.registerDisableCoreTraceTool(server);
  tools.registerEnableHyperTraceTool(server);
  tools.registerDisableHyperTraceTool(server);
  tools.registerGetKernelPanicsTool(server);

  // System & configuration
  tools.registerGetSystemPropertyTool(server);
  tools.registerSetGpioTool(server);
  tools.registerGetPeripheralsTool(server);
  tools.registerSetPeripheralsTool(server);

  // Device files
  tools.registerGetFileTool(server);
  tools.registerDeleteFileTool(server);
  tools.registerWriteFileTool(server);

  // Device shell (via @corellium/corellium-api agent — no REST shell primitive)
  tools.registerShellExecTool(server);

  // On-device disarm (ARM64 disassembler auto-provisioned into the VM)
  tools.registerDisarmTools(server);

  // iOS profiles
  tools.registerListProfilesTool(server);
  tools.registerInstallProfileTool(server);

  // Images
  tools.registerCreateImageTool(server);
  tools.registerGetImageMetadataTool(server);

  // MATRIX assessments
  tools.registerCreateAssessmentTool(server);
  tools.registerListAssessmentsTool(server);
  tools.registerStartAssessmentMonitoringTool(server);
  tools.registerStopAssessmentMonitoringTool(server);
  tools.registerRunMatrixTestTool(server);
  tools.registerDownloadMatrixTestResultsTool(server);

  // Supported devices & firmware
  tools.registerListSupportedDevicesTool(server);
  tools.registerListSupportedFirmwaresTool(server);

  // Admin
  tools.registerListUsersTool(server);
  tools.registerCreateUserTool(server);
  tools.registerDeleteUserTool(server);
  tools.registerListTeamsTool(server);
  tools.registerListRolesTool(server);
  tools.registerAssignRoleTool(server);

  return server;
}

const useHttp = process.argv.includes('--http');

if (useHttp) {
  console.error(`Starting Corellium MCP server (HTTP mode) on port ${MCP_PORT}`);
  startHttpServer(createServer, {
    port: MCP_PORT,
    allowedOrigins: MCP_ALLOWED_ORIGINS,
  }).catch((err) => {
    console.error('Failed to start HTTP server:', err);
    process.exit(1);
  });
} else {
  // stdio mode — requires CORELLIUM_API_KEY + CORELLIUM_API_HOST
  if (!CORELLIUM_API_HOST || !CORELLIUM_API_KEY) {
    console.error('Missing CORELLIUM_API_HOST or CORELLIUM_API_KEY');
    process.exit(1);
  }
  console.error(`Starting Corellium MCP server (stdio mode) on host ${CORELLIUM_API_HOST}`);
  const transport = new StdioServerTransport();
  const server = createServer();
  server.connect(transport).catch((err) => {
    console.error('Failed to start stdio server:', err);
    process.exit(1);
  });
}
