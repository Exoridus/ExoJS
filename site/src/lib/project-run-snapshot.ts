import type { PlaygroundProject } from './project-types';

export type ProjectRunSnapshot = Pick<PlaygroundProject, 'entryPath' | 'files'>;

const blobDigests = new WeakMap<Blob, Promise<ArrayBuffer>>();

const digest = (blob: Blob): Promise<ArrayBuffer> => {
  let pending = blobDigests.get(blob);

  if (!pending) {
    pending = blob.arrayBuffer().then(bytes => crypto.subtle.digest('SHA-256', bytes));
    blobDigests.set(blob, pending);
  }

  return pending;
};

/** Persistence may clone file objects and Blobs without changing the runnable project. */
export const sameProjectRunSnapshot = async (left: ProjectRunSnapshot, right: ProjectRunSnapshot): Promise<boolean> => {
  if (left.entryPath !== right.entryPath || Object.keys(left.files).length !== Object.keys(right.files).length) {
    return false;
  }

  const changedBlobs: Array<[Blob, Blob]> = [];

  for (const [path, file] of Object.entries(left.files)) {
    const other = right.files[path];

    if (other?.kind !== file.kind) {
      return false;
    }

    if (file.kind === 'text' && other.kind === 'text') {
      if (file.content !== other.content) {
        return false;
      }
    } else if (file.kind === 'asset' && other.kind === 'asset' && file.blob !== other.blob) {
      if (file.blob.size !== other.blob.size || file.blob.type !== other.blob.type) {
        return false;
      }

      changedBlobs.push([file.blob, other.blob]);
    }
  }

  for (const [leftBlob, rightBlob] of changedBlobs) {
    const [a, b] = await Promise.all([digest(leftBlob), digest(rightBlob)]);
    const otherBytes = new Uint8Array(b);

    if (!new Uint8Array(a).every((byte, index) => byte === otherBytes[index])) {
      return false;
    }
  }

  return true;
};
