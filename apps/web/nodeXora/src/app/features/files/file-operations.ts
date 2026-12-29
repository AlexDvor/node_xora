import { HttpErrorResponse, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom, fromEvent, takeUntil } from 'rxjs';
import { count, list, nullable, oneOf, shape, text, timestamp } from '../../core/api/decoders';
import { HttpApi } from '../../core/api/http-api';

const operation = shape({
  id: text,
  action: text,
  path: text,
  destination: nullable(text),
  at: timestamp,
  status: oneOf('pending', 'verified', 'denied', 'unknown'),
  code: nullable(text),
});
const trashEntry = shape({
  id: text,
  path: text,
  kind: oneOf('file', 'folder'),
  size: count,
  removedAt: timestamp,
});
const limits = shape({ transferMiB: count, recoveryMiB: count });
export interface Limits {
  transferMiB: number;
  recoveryMiB: number;
}
type Decode<G> = G extends (value: unknown) => value is infer T ? T : never;
export type Operation = Decode<typeof operation>;
export type TrashEntry = Decode<typeof trashEntry>;
export type Action =
  'mkdir' | 'create' | 'save' | 'rename' | 'move' | 'copy' | 'trash' | 'restore' | 'purge';
export type Change = {
  action: Action;
  path: string;
  destination?: string;
  version?: string;
  content?: string;
};

export function operationMessage(code: string | null) {
  switch (code) {
    case 'ROOT_EDITOR_OFFLINE':
      return 'The Debian root editor is unavailable.';
    case 'ROOT_ACCESS_REQUIRED':
      return 'Unlock system files again before retrying this action.';
    case 'WORKSPACE_READ_ONLY':
      return 'This file system is mounted read only.';
    case 'WORKSPACE_CONFLICT':
    case 'WORKSPACE_ENTRY_CHANGED':
      return 'The entry changed or that name is already in use.';
    case 'WORKSPACE_ENTRY_MISSING':
      return 'The entry or its destination folder is missing.';
    case 'WORKSPACE_PATH_DENIED':
      return 'This file action is outside the permitted workspace.';
    case 'WORKSPACE_TEXT_UNSUPPORTED':
    case 'WORKSPACE_PREVIEW_UNSUPPORTED':
      return 'The editor supports TXT, Markdown, CSV, JSON and HTML text.';
    case 'WORKSPACE_PDF_UNSUPPORTED':
      return 'The replacement and the original file must both be PDFs.';
    case 'WORKSPACE_LIMIT':
      return 'The file or folder exceeds the workspace limit.';
    case 'UPLOAD_INTERRUPTED':
      return 'The upload was interrupted. The file was not published.';
    case 'RECOVERY_SPACE':
      return 'There is not enough space for the Recycle Bin or backup.';
    case 'WORKSPACE_CHECK_REQUIRED':
      return 'Review the earlier operation in File activity before making changes.';
    case 'WORKSPACE_BUSY':
      return 'Another workspace operation is running.';
    default:
      return 'The workspace could not confirm this operation.';
  }
}

@Injectable({ providedIn: 'root' })
export class FileOperations {
  private readonly api = inject(HttpApi);
  private readonly root = '/files/operations';

  trash() {
    return this.api.get('/files/trash', shape({ entries: list(trashEntry) }));
  }

  systemTrash() {
    return this.api.get('/files/system-trash', shape({ entries: list(trashEntry) }));
  }

  deleteSystemReview(path: string, version: string) {
    return firstValueFrom(
      this.api.post(
        '/files/system-delete-preview',
        shape({ path: text, entries: count, size: count, manifest: text }),
        { path, version },
      ),
    );
  }

  applySystem(
    change: {
      path: string;
      action: string;
      version?: string;
      destination?: string;
      manifest?: string;
      confirmation?: string;
      mode?: number;
      uid?: number;
      gid?: number;
    },
    id: string,
  ) {
    return this.submit(
      id,
      firstValueFrom(
        this.api.post('/files/system-operations', operation, { ...change, id, confirmed: true }),
      ),
    );
  }

  activity() {
    return this.api.get(this.root, shape({ entries: list(operation) }));
  }

  limits() {
    return firstValueFrom(this.api.get('/files/settings', limits));
  }

  saveLimits(value: Limits) {
    return firstValueFrom(this.api.post('/files/settings', limits, value));
  }

  download(path: string) {
    return firstValueFrom(this.api.download('/files/download', new HttpParams().set('path', path)));
  }

  downloadSystem(path: string, version: string) {
    return firstValueFrom(
      this.api.download(
        '/files/system-download',
        new HttpParams({ fromObject: { path, version } }),
      ),
    );
  }

  apply(change: Change, id: string) {
    return this.submit(id, firstValueFrom(this.api.post(this.root, operation, { ...change, id })));
  }

  saveSystemText(path: string, version: string, content: string, id: string) {
    return this.submit(
      id,
      firstValueFrom(
        this.api.post('/files/system-text', operation, {
          id,
          path,
          version,
          content,
          confirmed: true,
        }),
      ),
    );
  }

  replacePdf(
    location: 'home' | 'workspace',
    path: string,
    version: string,
    file: Blob,
    id: string,
  ) {
    const query = new HttpParams({ fromObject: { location, path, version, id } });
    return this.submit(
      id,
      firstValueFrom(
        this.api.post('/files/save-pdf?' + query, operation, file, {
          headers: { 'Content-Type': 'application/pdf' },
          timeout: 120_000,
        }),
      ),
    );
  }

  setPermissions(
    location: 'home' | 'workspace',
    path: string,
    version: string,
    mode: number,
    id: string,
  ) {
    return this.submit(
      id,
      firstValueFrom(
        this.api.post('/files/permissions', operation, { location, path, version, mode, id }),
      ),
    );
  }

  upload(path: string, file: File, id: string, signal: AbortSignal) {
    const query = new HttpParams().set('id', id).set('path', path);
    return this.submit(
      id,
      firstValueFrom(
        this.api
          .post('/files/upload?' + query, operation, file, {
            headers: { 'Content-Type': 'application/octet-stream' },
            timeout: 120_000,
          })
          .pipe(takeUntil(fromEvent(signal, 'abort'))),
      ),
    );
  }

  lookup(id: string) {
    return firstValueFrom(this.api.get(this.root + '/' + id, operation));
  }

  acknowledge(id: string) {
    return firstValueFrom(this.api.post(this.root + '/' + id + '/acknowledge', operation));
  }

  private async submit(id: string, response: Promise<Operation>) {
    try {
      return await response;
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status > 0 && error.status < 500)
        throw new Error(operationMessage(error.error?.error?.code ?? null));
      try {
        return await this.lookup(id);
      } catch {
        throw new Error(
          'The result could not be confirmed. Check File activity before trying again.',
        );
      }
    }
  }
}
