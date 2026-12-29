import { createConnection } from 'node:net';
import { Readable } from 'node:stream';
import { AppError } from '../../common/errors/app-error.js';
import {
  mediaPreviewBytes,
  mediaPreviewType,
  previewable,
  workspaceParts,
} from '../../modules/workspace/workspace-policy.js';

const socketPath = '/run/nodexora-root-files/editor.sock';
const maximumResponse = 448 * 1024;
const statusCodes: Readonly<Record<string, number>> = {
  WORKSPACE_PATH_DENIED: 403,
  WORKSPACE_ENTRY_MISSING: 404,
  WORKSPACE_CONFLICT: 409,
  WORKSPACE_PREVIEW_TOO_LARGE: 413,
  WORKSPACE_LIMIT: 413,
  WORKSPACE_PREVIEW_UNSUPPORTED: 415,
  RECOVERY_SPACE: 507,
  ROOT_ACCESS_DENIED: 403,
  ROOT_ACCESS_REQUIRED: 403,
  ROOT_ACCESS_LIMIT: 429,
  ROOT_ACCESS_UNAVAILABLE: 424,
  OWNER_ACCOUNT_CHANGED: 409,
  OWNER_ACCOUNT_INVALID: 400,
  WORKSPACE_READ_ONLY: 403,
};

export function websiteText(path: string) {
  const parts = workspaceParts(path);
  return (
    parts.length > 3 &&
    parts.slice(0, 3).join('/') === 'var/www/html' &&
    previewable(parts.at(-1) ?? '')
  );
}

function ownerIdentity(value: unknown) {
  const { account, revision } = value as Record<string, unknown>;
  if (typeof account !== 'string' || typeof revision !== 'string') throw unavailable();
  return { account, revision };
}

export const systemOwnerAccount = {
  async identity() {
    return ownerIdentity(await request({ operation: 'owner-info' }));
  },
  async verify(account: string, passphrase: string) {
    try {
      return ownerIdentity(await request({ operation: 'owner-verify', account, passphrase }));
    } catch (error) {
      if (error instanceof AppError && error.code === 'ROOT_ACCESS_DENIED') return null;
      throw error;
    }
  },
  async change(input: {
    account: string;
    revision: string;
    passphrase: string;
    newAccount: string;
    newPassphrase?: string;
  }) {
    return ownerIdentity(await request({ operation: 'owner-change', ...input }));
  },
};

function unavailable() {
  return new AppError('WORKSPACE_UNAVAILABLE', 'Website editor result unavailable', 503);
}

function request(operation: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(5000, () => socket.destroy(unavailable()));
    socket.once('connect', () => socket.end(JSON.stringify(operation) + '\n'));
    socket.on('data', (chunk: string) => {
      response += chunk;
      if (Buffer.byteLength(response) > maximumResponse) socket.destroy(unavailable());
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') {
        reject(new AppError('ROOT_EDITOR_OFFLINE', 'The Debian root editor is unavailable', 424));
      } else {
        reject(unavailable());
      }
    });
    socket.once('end', () => {
      try {
        const reply: { code?: string; data?: unknown } = JSON.parse(response);
        const status = reply.code && statusCodes[reply.code];
        if (status && reply.code) {
          reject(
            new AppError(reply.code, 'The privileged editor rejected this file change', status),
          );
        } else if (reply.data) {
          resolve(reply.data);
        } else {
          reject(unavailable());
        }
      } catch {
        reject(unavailable());
      }
    });
  });
}

export async function previewWebsiteText(path: string, token?: string) {
  const data = (await request({ operation: 'preview', path, token })) as Record<string, unknown>;
  const { name, size, version, modifiedAt, content, editable } = data;
  if (
    data.path !== path ||
    name !== path.split('/').at(-1) ||
    typeof name !== 'string' ||
    typeof size !== 'number' ||
    typeof version !== 'string' ||
    typeof modifiedAt !== 'string' ||
    typeof content !== 'string' ||
    typeof editable !== 'boolean'
  )
    throw unavailable();
  return { path, name, size, version, modifiedAt, content, editable };
}

export async function saveWebsiteText(input: {
  path: string;
  version: string;
  content: string;
  id: string;
  token?: string;
}) {
  const reply = (await request({ ...input, operation: 'save', confirmed: true })) as {
    saved?: boolean;
  };
  if (reply.saved !== true) throw unavailable();
  return 'Debian /' + input.path;
}

export async function unlockSystemText(account: string, passphrase: string) {
  const data = (await request({ operation: 'unlock', account, passphrase })) as Record<
    string,
    unknown
  >;
  if (typeof data.token !== 'string' || typeof data.expiresAt !== 'string') throw unavailable();
  return { token: data.token, expiresAt: data.expiresAt };
}

export async function systemDeletePreview(path: string, version: string, token: string) {
  const data = (await request({ operation: 'delete-preview', path, version, token })) as Record<
    string,
    unknown
  >;
  if (
    data.path !== path ||
    typeof data.entries !== 'number' ||
    typeof data.size !== 'number' ||
    typeof data.manifest !== 'string'
  )
    throw unavailable();
  return { path, entries: data.entries, size: data.size, manifest: data.manifest };
}

export async function systemFileChange(
  change: { path: string; id: string; action: string },
  token: string,
) {
  const data = (await request({ ...change, operation: 'change', token })) as Record<
    string,
    unknown
  >;
  if (typeof data.path !== 'string') throw unavailable();
  return 'Debian /' + data.path;
}

export async function systemTrash(token: string) {
  const data = (await request({ operation: 'trash-list', token })) as { entries?: unknown[] };
  if (!Array.isArray(data.entries)) throw unavailable();
  return { entries: data.entries };
}

export async function systemDownload(path: string, version: string, token: string) {
  const chunkAt = async (offset: number) => {
    const data = (await request({ operation: 'download', path, version, offset, token })) as Record<
      string,
      unknown
    >;
    if (
      typeof data.data !== 'string' ||
      typeof data.size !== 'number' ||
      !Number.isSafeInteger(data.size)
    )
      throw unavailable();
    return { bytes: Buffer.from(data.data, 'base64'), size: data.size };
  };
  const first = await chunkAt(0);
  async function* chunks() {
    let offset = first.bytes.length;
    if (offset) yield first.bytes;
    while (offset < first.size) {
      const { bytes, size } = await chunkAt(offset);
      if (!bytes.length || size !== first.size || offset + bytes.length > size) throw unavailable();
      offset += bytes.length;
      yield bytes;
    }
  }
  return { stream: Readable.from(chunks()), length: first.size };
}

export async function listSystemText(path: string, cursor: string | undefined, token: string) {
  const data = (await request({ operation: 'list', path, cursor, token })) as Awaited<
    ReturnType<import('./workspace.provider.js').LinuxWorkspace['list']>
  >;
  if (data.path !== path || !Array.isArray(data.entries)) throw unavailable();
  if (path === 'usr/share/doc' || path.startsWith('usr/share/doc/')) {
    for (const entry of data.entries) {
      if (entry.kind !== 'file' || entry.size === null || !((entry.mode ?? 0) & 0o004)) continue;
      const media = mediaPreviewType(entry.name);
      if (media && (media === 'application/pdf' || entry.size <= mediaPreviewBytes))
        entry.media = media;
    }
  }
  return data;
}
