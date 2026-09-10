// SupportedDevice schema for Corellium MCP

export type Firmware = {
  metadata: unknown | null;
  firmware_assets: string[];
  filename: string;
  size: number;
  url: string;
  version: string;
  buildid: string;
  md5sum: string;
  sha1sum: string;
  sha256sum: string;
  releasedate: string;
  uploaddate: string;
  uniqueid: string | null;
  rooted: boolean | null;
  orig_url: string;
  springboardSnapshot?: boolean;
};

export type Quotas = {
  cores: number;
  cpus: number;
  [key: string]: number;
};

export type SupportedDevice = {
  type: string;
  name: string;
  flavor: string;
  description: string;
  model: string;
  boardConfig: string;
  platform: string;
  cpid: number;
  bdid: number;
  firmwares: Firmware[];
  peripherals?: boolean;
  quotas?: Quotas;
  [key: string]: unknown;
};
