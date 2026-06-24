import { registerCreateAssessmentTool } from './createAssessment';
import { registerCreateDeviceTool } from './createDevice';
import { registerCreateImageTool } from "./createImage";
import { registerCreateProjectTool } from './createProject';
import { registerCreateScreenshotTool } from './createScreenshot';
import { registerDeleteDeviceTool } from './deleteDevice';
import { registerDeleteProjectTool } from './deleteProject';
import { registerDownloadMatrixTestResultsTool } from './downloadMatrixTestResults';
import { registerGetAppInstallStatusTool } from './getAppInstallStatus';
import { registerGetDeviceTool } from './getDevice';
import { registerGetDeviceStatusTool } from './getDeviceStatus';
import { registerGetImageMetadataTool } from './getImageMetadata';
import { registerHelperTool } from './helper';
import { registerInstallAppTool } from './installApp';
import { registerKillAppTool } from './killApp';
import { registerListAppsTool } from './listApps';
import { registerListDevicesTool } from './listDevices';
import { registerListAssessmentsTool } from './listAssessments';
import { registerListProjectsTool } from './listProjects';
import { registerListSupportedDevicesTool, registerListSupportedFirmwaresTool } from './listSupported';
import { registerLockDeviceTool } from './lockDevice';
import { registerPauseDeviceTool } from './pauseDevice';
import { registerRebootDeviceTool } from './rebootDevice';
import { registerRotateDeviceTool } from './rotateDevice';
import { registerRunAppTool } from './runApp';
import { registerRunMatrixTestTool } from './runMatrixTest';
import { registerSendInputTool } from './sendInput';
import { registerSendMessageTool } from './sendMessage';
import { registerStartAssessmentMonitoringTool } from './startAssessmentMonitoring';
import { registerStartDeviceTool } from './startDevice';
import { registerStopAssessmentMonitoringTool } from './stopAssessmentMonitoring';
import { registerStopDeviceTool } from './stopDevice';
import { registerUninstallAppTool } from './uninstallApp';
import { registerUnlockDeviceTool } from './unlockDevice';
import { registerUnpauseDeviceTool } from './unpauseDevice';
import { registerUpdateDeviceTool } from './updateDevice';
import { registerUploadFileTool } from './uploadFile';

// Snapshots
import { registerListSnapshotsTool } from './listSnapshots';
import { registerCreateSnapshotTool } from './createSnapshot';
import { registerRestoreSnapshotTool } from './restoreSnapshot';
import { registerDeleteSnapshotTool } from './deleteSnapshot';
import { registerRenameSnapshotTool } from './renameSnapshot';

// Network monitoring
import { registerEnableNetworkMonitorTool } from './enableNetworkMonitor';
import { registerDisableNetworkMonitorTool } from './disableNetworkMonitor';
import { registerDownloadPcapTool } from './downloadPcap';
import { registerEnableExposedPortTool } from './enableExposedPort';
import { registerDisableExposedPortTool } from './disableExposedPort';

// Console & debugging
import { registerGetConsoleLogTool } from './getConsoleLog';
import { registerEnableCoreTraceTool } from './enableCoreTrace';
import { registerDisableCoreTraceTool } from './disableCoreTrace';
import { registerEnableHyperTraceTool } from './enableHyperTrace';
import { registerDisableHyperTraceTool } from './disableHyperTrace';
import { registerGetKernelPanicsTool } from './getKernelPanics';

// System & configuration
import { registerGetSystemPropertyTool } from './getSystemProperty';
import { registerSetGpioTool } from './setGpio';
import { registerGetPeripheralsTool } from './getPeripherals';
import { registerSetPeripheralsTool } from './setPeripherals';

// Device files
import { registerGetFileTool } from './getFile';
import { registerDeleteFileTool } from './deleteFile';
import { registerWriteFileTool } from './writeFile';
import { registerShellExecTool } from './shellExec';
import { registerDisarmTools } from './disarm';

// iOS profiles
import { registerListProfilesTool } from './listProfiles';
import { registerInstallProfileTool } from './installProfile';

// Projects (extended)
import { registerUpdateProjectTool } from './updateProject';
import { registerListProjectDevicesTool } from './listProjectDevices';
import { registerGetVpnConfigTool } from './getVpnConfig';

// Admin
import { registerListUsersTool } from './listUsers';
import { registerCreateUserTool } from './createUser';
import { registerDeleteUserTool } from './deleteUser';
import { registerListTeamsTool } from './listTeams';
import { registerListRolesTool } from './listRoles';
import { registerAssignRoleTool } from './assignRole';

export {
  registerCreateAssessmentTool,
  registerCreateDeviceTool,
  registerCreateImageTool,
  registerCreateProjectTool,
  registerCreateScreenshotTool,
  registerDeleteDeviceTool,
  registerDeleteProjectTool,
  registerDownloadMatrixTestResultsTool,
  registerGetAppInstallStatusTool,
  registerGetDeviceTool,
  registerGetDeviceStatusTool,
  registerGetImageMetadataTool,
  registerHelperTool,
  registerInstallAppTool,
  registerKillAppTool,
  registerListAppsTool,
  registerListAssessmentsTool,
  registerListDevicesTool,
  registerListProjectsTool,
  registerListSupportedDevicesTool,
  registerListSupportedFirmwaresTool,
  registerLockDeviceTool,
  registerPauseDeviceTool,
  registerRebootDeviceTool,
  registerRotateDeviceTool,
  registerRunAppTool,
  registerRunMatrixTestTool,
  registerSendInputTool,
  registerSendMessageTool,
  registerStartAssessmentMonitoringTool,
  registerStartDeviceTool,
  registerStopAssessmentMonitoringTool,
  registerStopDeviceTool,
  registerUninstallAppTool,
  registerUnlockDeviceTool,
  registerUnpauseDeviceTool,
  registerUpdateDeviceTool,
  registerUploadFileTool,

  // Snapshots
  registerListSnapshotsTool,
  registerCreateSnapshotTool,
  registerRestoreSnapshotTool,
  registerDeleteSnapshotTool,
  registerRenameSnapshotTool,

  // Network monitoring
  registerEnableNetworkMonitorTool,
  registerDisableNetworkMonitorTool,
  registerDownloadPcapTool,
  registerEnableExposedPortTool,
  registerDisableExposedPortTool,

  // Console & debugging
  registerGetConsoleLogTool,
  registerEnableCoreTraceTool,
  registerDisableCoreTraceTool,
  registerEnableHyperTraceTool,
  registerDisableHyperTraceTool,
  registerGetKernelPanicsTool,

  // System & configuration
  registerGetSystemPropertyTool,
  registerSetGpioTool,
  registerGetPeripheralsTool,
  registerSetPeripheralsTool,

  // Device files
  registerGetFileTool,
  registerShellExecTool,
  registerDisarmTools,
  registerDeleteFileTool,
  registerWriteFileTool,

  // iOS profiles
  registerListProfilesTool,
  registerInstallProfileTool,

  // Projects (extended)
  registerUpdateProjectTool,
  registerListProjectDevicesTool,
  registerGetVpnConfigTool,

  // Admin
  registerListUsersTool,
  registerCreateUserTool,
  registerDeleteUserTool,
  registerListTeamsTool,
  registerListRolesTool,
  registerAssignRoleTool,
};
