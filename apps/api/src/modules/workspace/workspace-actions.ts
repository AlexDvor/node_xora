export const fileActions = [
  'mkdir',
  'create',
  'save',
  'rename',
  'move',
  'copy',
  'trash',
  'restore',
  'upload',
  'permissions',
  'purge',
] as const;
export type FileAction = (typeof fileActions)[number];
export interface FileChange {
  id: string;
  action: FileAction;
  path: string;
  version?: string;
  destination?: string;
  content?: string;
}

export interface TrashEntry {
  id: string;
  path: string;
  kind: 'file' | 'folder';
  removedAt: string;
  size: number;
}

export interface WorkspaceLimits {
  transferMiB: number;
  recoveryMiB: number;
}

export const MiB = 1024 * 1024;
export const minimumLimits: WorkspaceLimits = { transferMiB: 1, recoveryMiB: 8 };
export const maximumLimits: WorkspaceLimits = { transferMiB: 64, recoveryMiB: 512 };
