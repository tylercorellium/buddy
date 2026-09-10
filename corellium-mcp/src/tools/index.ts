// Agent: Android containers
import {
  registerGetContainerHealthTool,
  registerListContainersTool,
  registerStartContainerAppMonitoredTool,
  registerStartContainerAppTool,
  registerStartContainerTool,
  registerStopContainerAppTool,
  registerStopContainerTool,
} from './agentContainers';
// Agent: Frida
import { registerKillFridaTool, registerListFridaProcessesTool, registerRunFridaTool } from './agentFrida';
// Agent: system
import {
  registerGetNetworkTool,
  registerInstallOpenGappsTool,
  registerSetDevicePropertiesTool,
  registerShutdownDeviceTool,
} from './agentSystem';
import { registerAssignRoleTool } from './assignRole';
import { registerCreateAssessmentTool } from './createAssessment';
import { registerCreateDeviceTool } from './createDevice';
import { registerCreateImageTool } from './createImage';
import { registerCreateProjectTool } from './createProject';
import { registerCreateScreenshotTool } from './createScreenshot';
import { registerCreateSnapshotTool } from './createSnapshot';
import { registerCreateUserTool } from './createUser';
import { registerDeleteDeviceTool } from './deleteDevice';
import { registerDeleteFileTool } from './deleteFile';
import { registerDeleteProjectTool } from './deleteProject';
import { registerDeleteSnapshotTool } from './deleteSnapshot';
import { registerDeleteUserTool } from './deleteUser';
import { registerDisableCoreTraceTool } from './disableCoreTrace';
import { registerDisableExposedPortTool } from './disableExposedPort';
import { registerDisableHyperTraceTool } from './disableHyperTrace';
import { registerDisableNetworkMonitorTool } from './disableNetworkMonitor';
import { registerDownloadMatrixTestResultsTool } from './downloadMatrixTestResults';
import { registerDownloadPcapTool } from './downloadPcap';
import { registerEnableCoreTraceTool } from './enableCoreTrace';
import { registerEnableExposedPortTool } from './enableExposedPort';
import { registerEnableHyperTraceTool } from './enableHyperTrace';
// Network monitoring
import { registerEnableNetworkMonitorTool } from './enableNetworkMonitor';
import { registerGetAppInstallStatusTool } from './getAppInstallStatus';
// Console & debugging
import { registerGetConsoleLogTool } from './getConsoleLog';
import { registerGetDeviceTool } from './getDevice';
import { registerGetDeviceStatusTool } from './getDeviceStatus';
// Device files
import { registerGetFileTool } from './getFile';
import { registerGetImageMetadataTool } from './getImageMetadata';
import { registerGetKernelPanicsTool } from './getKernelPanics';
import { registerGetPeripheralsTool } from './getPeripherals';
// System & configuration
import { registerGetSystemPropertyTool } from './getSystemProperty';
import { registerGetVpnConfigTool } from './getVpnConfig';
import { registerHelperTool } from './helper';
// Hooks (hypervisor)
import {
  registerClearHooksTool,
  registerCreateHookTool,
  registerDeleteHookTool,
  registerExecuteHooksTool,
  registerGetHookTool,
  registerListHooksTool,
  registerUpdateHookTool,
} from './hooks';
// Images (extended)
import {
  registerDeleteImageTool,
  registerGetInstallFirmwareStatusTool,
  registerInstallFirmwareTool,
  registerListImagesTool,
} from './imagesExtra';
import { registerInstallAppTool } from './installApp';
import { registerInstallProfileTool } from './installProfile';
// Instances (extended)
import {
  registerAttachInterfaceTool,
  registerClearPanicsTool,
  registerDetachInterfaceTool,
  registerDownloadNetdumpPcapTool,
  registerGetConsoleTool,
  registerGetQuickConnectCommandTool,
  registerMediaPlayTool,
  registerMediaStopTool,
  registerRestoreBackupTool,
  registerSetDeviceStateTool,
  registerStartNetdumpTool,
  registerStopNetdumpTool,
  registerUpgradeDeviceTool,
} from './instancesExtra';
// Interconnects
import {
  registerCreateInterconnectTool,
  registerDeleteInterconnectTool,
  registerGetInterconnectTool,
  registerListInterconnectsTool,
  registerPatchInterconnectTool,
  registerUpdateInterconnectTool,
} from './interconnects';
import { registerKillAppTool } from './killApp';
import { registerListAppsTool } from './listApps';
import { registerListAssessmentsTool } from './listAssessments';
import { registerListDevicesTool } from './listDevices';
// iOS profiles
import { registerListProfilesTool } from './listProfiles';
import { registerListProjectDevicesTool } from './listProjectDevices';
import { registerListProjectsTool } from './listProjects';
import { registerListRolesTool } from './listRoles';
// Snapshots
import { registerListSnapshotsTool } from './listSnapshots';
import { registerListSupportedDevicesTool, registerListSupportedFirmwaresTool } from './listSupported';
import { registerListTeamsTool } from './listTeams';
// Admin
import { registerListUsersTool } from './listUsers';
import { registerLockDeviceTool } from './lockDevice';
// MATRIX assessments (extended)
import {
  registerAddReportModificationTool,
  registerDeleteAssessmentTool,
  registerDeleteReportModificationTool,
  registerGetAssessmentTool,
  registerUpdateAssessmentTool,
} from './matrixAssessments';
import { registerPauseDeviceTool } from './pauseDevice';
// Projects (keys, network, settings)
import {
  registerCreateProjectKeyTool,
  registerDeleteProjectKeyTool,
  registerGetProjectNetworkLogTool,
  registerGetProjectNetworkStatusTool,
  registerGetProjectTool,
  registerListProjectKeysTool,
  registerPatchProjectSettingsTool,
} from './projectsExtra';
// RAM dump
import { registerClearRamDumpTool, registerPreauthorizeRamDumpTool, registerStartRamDumpTool } from './ramDump';
import { registerRebootDeviceTool } from './rebootDevice';
import { registerRenameSnapshotTool } from './renameSnapshot';
import { registerRestoreSnapshotTool } from './restoreSnapshot';
import { registerRotateDeviceTool } from './rotateDevice';
import { registerRunAppTool } from './runApp';
import { registerRunMatrixTestTool } from './runMatrixTest';
import { registerSendInputTool } from './sendInput';
import { registerSendMessageTool } from './sendMessage';
import { registerSetGpioTool } from './setGpio';
import { registerSetPeripheralsTool } from './setPeripherals';
// Snapshots (extended: sharing + get/patch)
import {
  registerAcceptSharedSnapshotTool,
  registerDeleteSnapshotByIdTool,
  registerDeleteSnapshotPermissionsTool,
  registerGetSharedSnapshotsTool,
  registerGetSnapshotByIdTool,
  registerGetSnapshotTool,
  registerPatchSnapshotTool,
  registerSetSnapshotPermissionsTool,
  registerShareSnapshotTool,
} from './snapshotsExtra';
import { registerStartAssessmentMonitoringTool } from './startAssessmentMonitoring';
import { registerStartDeviceTool } from './startDevice';
import { registerStopAssessmentMonitoringTool } from './stopAssessmentMonitoring';
import { registerStopDeviceTool } from './stopDevice';
import { registerUninstallAppTool } from './uninstallApp';
import { registerUnlockDeviceTool } from './unlockDevice';
import { registerUnpauseDeviceTool } from './unpauseDevice';
import { registerUpdateDeviceTool } from './updateDevice';
// Projects (extended)
import { registerUpdateProjectTool } from './updateProject';
import { registerUploadFileTool } from './uploadFile';
import { registerWriteFileTool } from './writeFile';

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
  // Hooks (hypervisor)
  registerListHooksTool,
  registerGetHookTool,
  registerCreateHookTool,
  registerUpdateHookTool,
  registerDeleteHookTool,
  registerExecuteHooksTool,
  registerClearHooksTool,
  // Interconnects
  registerListInterconnectsTool,
  registerGetInterconnectTool,
  registerCreateInterconnectTool,
  registerUpdateInterconnectTool,
  registerPatchInterconnectTool,
  registerDeleteInterconnectTool,
  // RAM dump
  registerStartRamDumpTool,
  registerPreauthorizeRamDumpTool,
  registerClearRamDumpTool,
  // Agent: Frida
  registerRunFridaTool,
  registerListFridaProcessesTool,
  registerKillFridaTool,
  // Agent: Android containers
  registerListContainersTool,
  registerStartContainerTool,
  registerStopContainerTool,
  registerStartContainerAppTool,
  registerStopContainerAppTool,
  registerStartContainerAppMonitoredTool,
  registerGetContainerHealthTool,
  // Agent: system
  registerShutdownDeviceTool,
  registerSetDevicePropertiesTool,
  registerGetNetworkTool,
  registerInstallOpenGappsTool,
  // MATRIX assessments (extended)
  registerGetAssessmentTool,
  registerUpdateAssessmentTool,
  registerDeleteAssessmentTool,
  registerAddReportModificationTool,
  registerDeleteReportModificationTool,
  // Instances (extended)
  registerAttachInterfaceTool,
  registerDetachInterfaceTool,
  registerGetConsoleTool,
  registerGetQuickConnectCommandTool,
  registerSetDeviceStateTool,
  registerUpgradeDeviceTool,
  registerRestoreBackupTool,
  registerStartNetdumpTool,
  registerStopNetdumpTool,
  registerDownloadNetdumpPcapTool,
  registerClearPanicsTool,
  registerMediaPlayTool,
  registerMediaStopTool,
  // Snapshots (extended)
  registerGetSnapshotTool,
  registerGetSnapshotByIdTool,
  registerPatchSnapshotTool,
  registerShareSnapshotTool,
  registerSetSnapshotPermissionsTool,
  registerDeleteSnapshotPermissionsTool,
  registerAcceptSharedSnapshotTool,
  registerGetSharedSnapshotsTool,
  registerDeleteSnapshotByIdTool,
  // Images (extended)
  registerListImagesTool,
  registerDeleteImageTool,
  registerInstallFirmwareTool,
  registerGetInstallFirmwareStatusTool,
  // Projects (keys, network, settings)
  registerGetProjectTool,
  registerListProjectKeysTool,
  registerCreateProjectKeyTool,
  registerDeleteProjectKeyTool,
  registerGetProjectNetworkLogTool,
  registerGetProjectNetworkStatusTool,
  registerPatchProjectSettingsTool,
};
