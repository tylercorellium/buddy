import { ResponseError } from '@corellium/sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Capture registered tool handlers by name instead of standing up a real MCP server.
type ToolHandler = (
  args: Record<string, unknown>,
  extra: unknown,
) => Promise<{
  content: Array<{ type: string; text?: string }>;
  isError?: boolean;
}>;

const registered = new Map<string, ToolHandler>();
const registeredMeta = new Map<string, Record<string, unknown>>();
const fakeServer = {
  registerTool: (name: string, meta: Record<string, unknown>, handler: ToolHandler) => {
    registered.set(name, handler);
    registeredMeta.set(name, meta);
  },
} as never;

// Mock the client factory: every tool receives this deep mock instead of a real SDK client.
const sdkCall = vi.fn();
function leafProxy(path: string[]): unknown {
  return new Proxy(() => {}, {
    get: (_t, prop: string) => leafProxy([...path, prop]),
    apply: (_t, _this, args) => sdkCall(path.join('.'), ...args),
  });
}
// HTTP mode is simulated per-test via the mocked isHttpRequest below.
let httpMode = false;
vi.mock('../utils/getClientFromExtra', () => ({
  getClientFromExtra: () => leafProxy(['client']),
  getConfigFromExtra: () => ({}),
  getTenantKey: () => 'test-tenant',
  isHttpRequest: () => httpMode,
}));

// New-tool coverage (one representative per area added in the v3 SDK migration)
import { registerStartContainerAppTool } from './agentContainers';
import { registerRunFridaTool } from './agentFrida';
import { registerShutdownDeviceTool } from './agentSystem';
import { registerCreateAssessmentTool } from './createAssessment';
import { registerCreateDeviceTool } from './createDevice';
import { registerDeleteDeviceTool } from './deleteDevice';
import { registerDeleteSnapshotTool } from './deleteSnapshot';
import { registerDownloadPcapTool } from './downloadPcap';
import { registerGetDeviceTool } from './getDevice';
import { registerCreateHookTool } from './hooks';
import { registerDeleteImageTool, registerListImagesTool } from './imagesExtra';
import { registerInstallProfileTool } from './installProfile';
import { registerAttachInterfaceTool, registerUpgradeDeviceTool } from './instancesExtra';
import {
  registerCreateInterconnectTool,
  registerListInterconnectsTool,
  registerUpdateInterconnectTool,
} from './interconnects';
import { registerListAssessmentsTool } from './listAssessments';
import { registerListDevicesTool } from './listDevices';
import { registerListProjectsTool } from './listProjects';
import { registerListSnapshotsTool } from './listSnapshots';
import { registerListSupportedFirmwaresTool } from './listSupported';
import { registerGetAssessmentTool } from './matrixAssessments';
import { registerCreateProjectKeyTool } from './projectsExtra';
import { registerStartRamDumpTool } from './ramDump';
import { registerSetGpioTool } from './setGpio';
import { registerShareSnapshotTool } from './snapshotsExtra';
import { registerRotateDeviceTool } from './rotateDevice';
import { registerStartDeviceTool } from './startDevice';
import { registerUploadFileTool } from './uploadFile';

beforeEach(() => {
  registered.clear();
  registeredMeta.clear();
  sdkCall.mockReset();
  httpMode = false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

interface Case {
  register: (server: never) => void;
  tool: string;
  args: Record<string, unknown>;
  expectedMethod: string;
  expectedParams?: Record<string, unknown>;
  resolves: unknown;
}

// Representative sample across domains: instances, projects, snapshots.
const cases: Case[] = [
  {
    register: registerGetDeviceTool,
    tool: 'get-device',
    args: { instanceId: 'i-1' },
    expectedMethod: 'client.instances.get',
    expectedParams: { instanceId: 'i-1' },
    resolves: { id: 'i-1', state: 'on' },
  },
  {
    register: registerStartDeviceTool,
    tool: 'start-device',
    args: { instanceId: 'i-2' },
    expectedMethod: 'client.instances.start',
    expectedParams: { instanceId: 'i-2' },
    resolves: undefined,
  },
  {
    register: registerListProjectsTool,
    tool: 'list-projects',
    args: {},
    expectedMethod: 'client.projects.list',
    resolves: [{ id: 'p-1' }],
  },
  {
    register: registerListSnapshotsTool,
    tool: 'list-snapshots',
    args: { instanceId: 'i-3' },
    expectedMethod: 'client.snapshots.list',
    expectedParams: { instanceId: 'i-3' },
    resolves: [{ id: 's-1', name: 'clean' }],
  },
  {
    register: registerDeleteSnapshotTool,
    tool: 'delete-snapshot',
    args: { instanceId: 'i-4', snapshotId: 's-2' },
    expectedMethod: 'client.snapshots.delete',
    expectedParams: { instanceId: 'i-4', snapshotId: 's-2' },
    resolves: undefined,
  },
  {
    register: registerCreateAssessmentTool,
    tool: 'create-assessment',
    args: { instanceId: 'i-5', bundleId: 'com.example.app' },
    expectedMethod: 'client.matrix.assessments.create',
    expectedParams: {
      instanceId: 'i-5',
      createAssessmentInput: { instanceId: 'i-5', bundleId: 'com.example.app' },
    },
    resolves: { id: 'a-1', status: 'new' },
  },
  {
    register: registerListAssessmentsTool,
    tool: 'list-assessments',
    args: { instanceId: 'i-6' },
    expectedMethod: 'client.matrix.assessments.list',
    expectedParams: { instanceId: 'i-6', targetInstanceId: 'i-6' },
    resolves: { results: [], total: 0 },
  },
  {
    register: registerListDevicesTool,
    tool: 'list-devices',
    args: { limit: 10, offset: 20 },
    expectedMethod: 'client.instances.list',
    expectedParams: { limit: 10, offset: 20 },
    resolves: { results: [], count: 0, total: 0 },
  },
  {
    register: registerSetGpioTool,
    tool: 'set-gpio',
    args: { instanceId: 'i-7', gpios: { led: { bitCount: 1, banks: [[1]] } } },
    expectedMethod: 'client.instances.setGpios',
    expectedParams: { instanceId: 'i-7', led: { bitCount: 1, banks: [[1]] } },
    resolves: { led: { bitCount: 1, banks: [[1]] } },
  },
  {
    register: registerCreateHookTool,
    tool: 'create-hook',
    args: { instanceId: 'i-h', label: 'l', address: '0x1000', patch: 'AAAA', patchType: 'csmfcc' },
    expectedMethod: 'client.hooks.create',
    expectedParams: { instanceId: 'i-h', label: 'l', address: '0x1000', patch: 'AAAA', patchType: 'csmfcc' },
    resolves: { id: 'hook-1' },
  },
  {
    register: registerCreateInterconnectTool,
    tool: 'create-interconnect',
    args: {
      name: 'ic',
      protocol: 'eth',
      project: 'p-1',
      type: 'hub',
      interfaces: [{ deviceId: 'd-1', interfaceId: 'if-1' }],
    },
    expectedMethod: 'client.interconnects.create',
    expectedParams: {
      name: 'ic',
      protocol: 'eth',
      projectId: 'p-1',
      type: 'hub',
      interfaces: [{ deviceId: 'd-1', interfaceId: 'if-1' }],
    },
    resolves: { id: 'ic-1' },
  },
  {
    register: registerStartRamDumpTool,
    tool: 'start-ram-dump',
    args: { instanceId: 'i-r' },
    expectedMethod: 'client.ramDump.start',
    expectedParams: { instanceId: 'i-r' },
    resolves: { id: 'rd-1' },
  },
  {
    register: registerRunFridaTool,
    tool: 'run-frida',
    args: { instanceId: 'i-f', targetPid: '123', targetName: 'proc' },
    expectedMethod: 'client.agent.frida.run',
    expectedParams: { instanceId: 'i-f', targetPid: '123', targetName: 'proc' },
    resolves: { ok: true },
  },
  {
    register: registerStartContainerAppTool,
    tool: 'start-container-app',
    args: { instanceId: 'i-c', containerId: '1', packageName: 'com.example', activityName: '.Main' },
    expectedMethod: 'client.agent.containers.startApp',
    expectedParams: { instanceId: 'i-c', containerId: '1', packageName: 'com.example', activityName: '.Main' },
    resolves: undefined,
  },
  {
    register: registerShutdownDeviceTool,
    tool: 'shutdown-device',
    args: { instanceId: 'i-s' },
    expectedMethod: 'client.agent.system.shutdown',
    expectedParams: { instanceId: 'i-s' },
    resolves: undefined,
  },
  {
    register: registerGetAssessmentTool,
    tool: 'get-assessment',
    args: { instanceId: 'i-a', assessmentId: 'a-1' },
    expectedMethod: 'client.matrix.assessments.get',
    expectedParams: { instanceId: 'i-a', assessmentId: 'a-1' },
    resolves: { id: 'a-1', status: 'new' },
  },
  {
    register: registerAttachInterfaceTool,
    tool: 'attach-interface',
    args: { instanceId: 'i-n', interfaceId: 'if-1', interconnectId: 'ic-1' },
    expectedMethod: 'client.instances.attachInterface',
    expectedParams: { instanceId: 'i-n', interfaceId: 'if-1', interconnectId: 'ic-1' },
    resolves: { ok: true },
  },
  {
    register: registerShareSnapshotTool,
    tool: 'share-snapshot',
    args: { snapshotId: 's-1', sharingType: 'publicLink' },
    expectedMethod: 'client.snapshots.share',
    expectedParams: { snapshotId: 's-1', sharingType: 'publicLink' },
    resolves: { sharingType: 'publicLink' },
  },
  {
    register: registerDeleteImageTool,
    tool: 'delete-image',
    args: { imageId: 'img-1' },
    expectedMethod: 'client.images.delete',
    expectedParams: { imageId: 'img-1' },
    resolves: undefined,
  },
  {
    register: registerCreateProjectKeyTool,
    tool: 'create-project-key',
    args: { projectId: 'p-1', kind: 'ssh', key: 'ssh-ed25519 AAAA' },
    expectedMethod: 'client.projects.keys.create',
    expectedParams: { projectId: 'p-1', kind: 'ssh', key: 'ssh-ed25519 AAAA' },
    resolves: { id: 'k-1' },
  },
];

describe.each(cases)('$tool', ({ register, tool, args, expectedMethod, expectedParams, resolves }) => {
  it(`calls ${expectedMethod} and returns success content`, async () => {
    sdkCall.mockResolvedValueOnce(resolves);
    register(fakeServer);
    const handler = registered.get(tool);
    expect(handler).toBeDefined();
    if (!handler) throw new Error(`Missing handler for ${tool}`);

    const result = await handler(args, {});

    expect(sdkCall).toHaveBeenCalledTimes(1);
    const [method, params] = sdkCall.mock.calls[0];
    expect(method).toBe(expectedMethod);
    if (expectedParams) {
      expect(params).toMatchObject(expectedParams);
    }
    expect(result.isError).toBeUndefined();
    expect(result.content[0].type).toBe('text');
  });

  it('maps API failures to isError content', async () => {
    sdkCall.mockRejectedValueOnce(
      new ResponseError(new Response('{"error":"denied"}', { status: 403, statusText: 'Forbidden' })),
    );
    register(fakeServer);
    const handler = registered.get(tool);
    expect(handler).toBeDefined();
    if (!handler) throw new Error(`Missing handler for ${tool}`);

    const result = await handler(args, {});

    expect(result.isError).toBe(true);
    const payload = JSON.parse(result.content[0].text ?? '');
    expect(payload.status).toBe(403);
  });
});

describe('tool annotations', () => {
  it('marks list tools read-only', () => {
    registerListDevicesTool(fakeServer);
    const annotations = registeredMeta.get('list-devices')?.annotations as Record<string, unknown>;
    expect(annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
  });

  it('marks delete tools destructive', () => {
    registerDeleteDeviceTool(fakeServer);
    const annotations = registeredMeta.get('delete-device')?.annotations as Record<string, unknown>;
    expect(annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: false });
  });
});

// Regression: list-supported-firmwares must resolve the argument by flavor
// first, then query the software endpoint by the matched model's `model` field.
// (An Android flavor and its model are both "ranchu"; an iOS flavor "iphone17"
// maps to model "iPhone18,3", and the software endpoint 404s on the flavor.)
describe('list-supported-firmwares device resolution', () => {
  it('resolves an iOS flavor and queries software by the model field', async () => {
    sdkCall.mockResolvedValueOnce([
      { flavor: 'iphone17', model: 'iPhone18,3', type: 'ios' },
      { flavor: 'iphone17a', model: 'iPhone18,4', type: 'ios' },
    ]);
    sdkCall.mockResolvedValueOnce([
      { osVersion: '18.0', osBuild: 'b1', origUrl: 'u', filename: 'f', url: 'u', releaseDate: null, rooted: null },
    ]);

    registerListSupportedFirmwaresTool(fakeServer);
    const handler = registered.get('list-supported-firmwares');
    expect(handler).toBeDefined();
    if (!handler) throw new Error('Missing list-supported-firmwares handler');
    const result = await handler({ device: 'iphone17' }, {});

    expect(result.isError).toBeUndefined();
    const getSoftwareCall = sdkCall.mock.calls.find(([m]) => m === 'client.models.getSoftware');
    expect(getSoftwareCall).toBeDefined();
    // Must query by the matched model ("iPhone18,3"), not the flavor.
    expect(getSoftwareCall?.[1]).toEqual({ model: 'iPhone18,3' });
  });

  it('resolves an Android flavor whose model is shared across flavors', async () => {
    sdkCall.mockResolvedValueOnce([
      { flavor: 'google-nexus-4', model: 'ranchu', type: 'android' },
      { flavor: 'ranchu', model: 'ranchu', type: 'android' },
    ]);
    sdkCall.mockResolvedValueOnce([
      { osVersion: '14.0.0', osBuild: 'r75', origUrl: 'u', filename: 'f', url: 'u', releaseDate: null, rooted: null },
    ]);

    registerListSupportedFirmwaresTool(fakeServer);
    const handler = registered.get('list-supported-firmwares');
    expect(handler).toBeDefined();
    if (!handler) throw new Error('Missing list-supported-firmwares handler');
    const result = await handler({ device: 'ranchu' }, {});

    expect(result.isError).toBeUndefined();
    const getSoftwareCall = sdkCall.mock.calls.find(([m]) => m === 'client.models.getSoftware');
    expect(getSoftwareCall?.[1]).toEqual({ model: 'ranchu' });
  });

  it('reports rooted per Android build so a MATRIX-capable firmware can be chosen', async () => {
    sdkCall.mockResolvedValueOnce([{ flavor: 'google-pixel-3', model: 'ranchu', type: 'android' }]);
    sdkCall.mockResolvedValueOnce([
      { osVersion: '10.0.0', osBuild: 'r47 user', filename: 'ranchu-10.0.0-r47-user.coreimg', rooted: false },
      { osVersion: '10.0.0', osBuild: 'r47 userdebug', filename: 'ranchu-10.0.0-r47-userdebug.coreimg', rooted: true },
    ]);

    registerListSupportedFirmwaresTool(fakeServer);
    const handler = registered.get('list-supported-firmwares');
    if (!handler) throw new Error('Missing list-supported-firmwares handler');
    // A flavor distinct from the other tests': responses are cached per tenant+device.
    const result = await handler({ device: 'google-pixel-3' }, {});

    const firmwares = JSON.parse(result.content[0].text ?? '');
    expect(firmwares.map((f: { osbuild: string; rooted: boolean | null }) => [f.osbuild, f.rooted])).toEqual([
      ['r47 user', false],
      ['r47 userdebug', true],
    ]);
  });

  it('reports rooted as null on iOS rather than asserting false', async () => {
    // Matches what the API returns for iOS. `false` would claim "this build is not
    // rooted", a different and unsupported claim from "rooting does not apply here".
    sdkCall.mockResolvedValueOnce([{ flavor: 'iphone12', model: 'iPhone13,2', type: 'ios' }]);
    sdkCall.mockResolvedValueOnce([
      { osVersion: '18.0', osBuild: '22A3354', filename: 'iPhone13,2_18.0.ipsw', rooted: null },
    ]);

    registerListSupportedFirmwaresTool(fakeServer);
    const handler = registered.get('list-supported-firmwares');
    if (!handler) throw new Error('Missing list-supported-firmwares handler');
    const result = await handler({ device: 'iphone12' }, {});

    const firmwares = JSON.parse(result.content[0].text ?? '');
    expect(firmwares[0].rooted).toBeNull();
  });

  it('returns iOS firmwares without a hardcoded build-id allowlist', async () => {
    sdkCall.mockResolvedValueOnce([{ flavor: 'iphone17a', model: 'iPhone18,4', type: 'ios' }]);
    sdkCall.mockResolvedValueOnce([
      { osVersion: '18.0', osBuild: 'ZZZZZ', origUrl: 'u', filename: 'f', url: 'u', releaseDate: null, rooted: null },
    ]);

    registerListSupportedFirmwaresTool(fakeServer);
    const handler = registered.get('list-supported-firmwares');
    expect(handler).toBeDefined();
    if (!handler) throw new Error('Missing list-supported-firmwares handler');
    const result = await handler({ device: 'iphone17a' }, {});

    const firmwares = JSON.parse(result.content[0].text ?? '');
    expect(firmwares).toHaveLength(1); // not filtered out by an allowlist
    expect(firmwares[0].osbuild).toBe('ZZZZZ');
  });
});

describe('SDK request mappings', () => {
  it('maps the public project name to the SDK image-list field', async () => {
    sdkCall.mockResolvedValueOnce({ results: [] });
    registerListImagesTool(fakeServer);

    const handler = registered.get('list-images');
    if (!handler) throw new Error('Missing list-images handler');
    await handler({ project: 'p-1' }, {});

    expect(sdkCall).toHaveBeenCalledWith('client.images.list', {
      limit: undefined,
      offset: undefined,
      projectId: 'p-1',
    });
  });

  it('maps the public OS field to the SDK upgrade request', async () => {
    sdkCall.mockResolvedValueOnce({});
    registerUpgradeDeviceTool(fakeServer);

    const handler = registered.get('upgrade-device');
    if (!handler) throw new Error('Missing upgrade-device handler');
    await handler({ instanceId: 'i-1', os: '18.0', osBuild: '22A3354' }, {});

    expect(sdkCall).toHaveBeenCalledWith('client.instances.upgrade', {
      instanceId: 'i-1',
      osVersion: '18.0',
      osBuild: '22A3354',
      imageId: undefined,
    });
  });

  it('maps project filters and replacements to SDK interconnect fields', async () => {
    sdkCall.mockResolvedValueOnce({ results: [] });
    registerListInterconnectsTool(fakeServer);
    const listHandler = registered.get('list-interconnects');
    if (!listHandler) throw new Error('Missing list-interconnects handler');
    await listHandler({ project: 'p-1' }, {});
    expect(sdkCall).toHaveBeenLastCalledWith('client.interconnects.list', {
      limit: undefined,
      offset: undefined,
      name: undefined,
      protocol: undefined,
      type: undefined,
      status: undefined,
      projectId: 'p-1',
      sort: undefined,
    });

    sdkCall.mockReset();
    sdkCall.mockResolvedValueOnce({ id: 'ic-1' });
    registerUpdateInterconnectTool(fakeServer);
    const updateHandler = registered.get('update-interconnect');
    if (!updateHandler) throw new Error('Missing update-interconnect handler');
    await updateHandler(
      {
        interconnectId: 'ic-1',
        name: 'next',
        interfaces: [],
        project: 'p-1',
        protocol: 'uart',
        type: 'hub',
      },
      {},
    );
    expect(sdkCall).toHaveBeenLastCalledWith('client.interconnects.update', {
      interconnectId: 'ic-1',
      name: 'next',
      interfaces: [],
      projectId: 'p-1',
      protocol: 'uart',
      type: 'hub',
    });
  });

  it('translates MCP rotation values to the SDK orientation enum', async () => {
    sdkCall.mockResolvedValueOnce(undefined);
    registerRotateDeviceTool(fakeServer);

    const handler = registered.get('rotate-device');
    if (!handler) throw new Error('Missing rotate-device handler');
    await handler({ instanceId: 'i-1', orientation: 1 }, {});

    expect(sdkCall).toHaveBeenCalledWith('client.instances.rotate', { instanceId: 'i-1', orientation: 3 });
  });
});

// Local-filesystem tools are a remote read/write primitive over HTTP; they must
// refuse to run when the request arrived over the HTTP transport.
describe('filesystem tools gated in HTTP mode', () => {
  const fsTools: Array<[string, (s: never) => void, Record<string, unknown>]> = [
    ['download-pcap', registerDownloadPcapTool, { instanceId: 'i-1', outputPath: '/tmp/x.pcap' }],
    ['upload-file', registerUploadFileTool, { instanceId: 'i-1', devicePath: '/tmp/a', localPath: '/tmp/b' }],
    ['install-profile', registerInstallProfileTool, { instanceId: 'i-1', profilePath: '/tmp/p.mobileconfig' }],
  ];

  it.each(fsTools)('%s returns isError over HTTP and never calls the SDK', async (tool, register, args) => {
    httpMode = true;
    register(fakeServer);
    const handler = registered.get(tool);
    expect(handler).toBeDefined();
    if (!handler) throw new Error(`Missing handler for ${tool}`);
    const result = await handler(args, { authInfo: { token: 't' } });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('stdio');
    expect(sdkCall).not.toHaveBeenCalled();
  });
});

describe('create-device rooting and dynamic-hardware fields', () => {
  it('uses the SDK field names for patches and dynamic hardware', async () => {
    sdkCall.mockResolvedValueOnce({ id: 'i1', state: 'creating' });

    registerCreateDeviceTool(fakeServer);
    const handler = registered.get('create-device');
    expect(handler).toBeDefined();
    if (!handler) throw new Error('Missing create-device handler');
    const result = await handler(
      {
        project: 'p1',
        name: 'crr-test',
        flavor: 'ranchu',
        os: '11.0.0',
        osbuild: 'r25 userdebug',
        patches: ['jailbroken'],
        cores: 4,
        ram: 4096,
      },
      {},
    );

    expect(result.isError).toBeUndefined();
    const createCall = sdkCall.mock.calls.find(([m]) => m === 'client.instances.create');
    expect(createCall?.[1]).toEqual({
      projectId: 'p1',
      name: 'crr-test',
      flavor: 'ranchu',
      osVersion: '11.0.0',
      osBuild: 'r25 userdebug',
      patches: ['jailbroken'],
      bootOptions: { cores: 4, ram: 4096 },
    });
  });

  it('omits patches and bootOptions entirely when not requested', async () => {
    sdkCall.mockResolvedValueOnce({ id: 'i2', state: 'creating' });

    registerCreateDeviceTool(fakeServer);
    const handler = registered.get('create-device');
    if (!handler) throw new Error('Missing create-device handler');
    await handler({ project: 'p1', name: 'plain', flavor: 'ranchu', os: '11.0.0', patches: [] }, {});

    const createCall = sdkCall.mock.calls.find(([m]) => m === 'client.instances.create');
    // Absent, not an empty value: an explicit undefined or "" would serialize and could
    // override a server-side default.
    expect(createCall?.[1]).not.toHaveProperty('patches');
    expect(createCall?.[1]).not.toHaveProperty('bootOptions');
  });
});
