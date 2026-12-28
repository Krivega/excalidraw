import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type { AppState, BinaryFileData } from "@excalidraw/excalidraw/types";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";

import type { SyncableExcalidrawElement } from "./syncable";
import type { Socket as ISocketIO } from "socket.io-client";
import type Portal from "../collab/Portal";

export interface StorageBackend {
  isSaved: (portal: Portal, elements: readonly ExcalidrawElement[]) => boolean;
  saveToStorageBackend: (parameters: {
    portal: Portal;
    elements: readonly SyncableExcalidrawElement[];
    pendingUploads?: Promise<FileId[]>[];
    appState: AppState;
    HTTP_STORAGE_BACKEND_URL: string;
    token?: string;
  }) => Promise<RemoteExcalidrawElement[] | null>;
  loadFromStorageBackend: (parameters: {
    roomId: string;
    roomKey: string;
    socket: ISocketIO | null;
    HTTP_STORAGE_BACKEND_URL: string;
    token?: string;
  }) => Promise<readonly SyncableExcalidrawElement[] | null>;
  saveFilesToStorageBackend: (parameters: {
    prefix: string;
    files: {
      id: FileId;
      buffer: Uint8Array;
    }[];
    HTTP_STORAGE_BACKEND_URL: string;
    token?: string;
  }) => Promise<{
    savedFiles: FileId[];
    erroredFiles: FileId[];
  }>;
  loadFilesFromStorageBackend: (parameters: {
    prefix: string;
    decryptionKey: string;
    filesIds: readonly FileId[];
    HTTP_STORAGE_BACKEND_URL: string;
    token?: string;
  }) => Promise<{
    loadedFiles: BinaryFileData[];
    erroredFiles: Map<FileId, true>;
  }>;
}

export interface StoredScene {
  sceneVersion: number;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
}
