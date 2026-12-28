// Inspired and partly copied from https://gitlab.com/kiliandeca/excalidraw-fork
// MIT, Kilian Decaderincourt

import { MIME_TYPES, toBrandedType } from "@excalidraw/common";
import { decompressData } from "@excalidraw/excalidraw/data/encode";
import {
  decryptData,
  encryptData,
  IV_LENGTH_BYTES,
} from "@excalidraw/excalidraw/data/encryption";

import { reconcileElements } from "@excalidraw/excalidraw/data/reconcile";
import { restoreElements } from "@excalidraw/excalidraw/data/restore";
import {
  getSceneVersion,
  hashElementsVersion,
  isInitializedImageElement,
  newElementWith,
} from "@excalidraw/element";

import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type {
  BinaryFileData,
  BinaryFileMetadata,
  DataURL,
} from "@excalidraw/excalidraw/types";

import { getSyncableElements } from "./syncable";
import { withRoomBackground } from "./roomBackground";

import getHeaders from "./getHeaders";

import type Portal from "../collab/Portal";

import type { SyncableExcalidrawElement } from "./syncable";
import type { Socket as ISocketIO } from "socket.io-client";
import type { StorageBackend, StoredScene } from "./StorageBackend";

const SCENE_VERSION_LENGTH_BYTES = 4;

// Keep the wire format's version sum, but use the editor's version hash for
// the local cache: two edits can have the same version sum.
const httpStorageSceneVersionCache = new WeakMap<ISocketIO, number>();

export const isSavedToHttpStorage = (
  portal: Portal,
  elements: readonly ExcalidrawElement[],
): boolean => {
  if (portal.socket && portal.roomId && portal.roomKey) {
    const sceneVersion = hashElementsVersion(elements);
    const sceneVersionCache = httpStorageSceneVersionCache.get(portal.socket);
    return sceneVersionCache === sceneVersion;
  }
  // if no room exists, consider the room saved so that we don't unnecessarily
  // prevent unload (there's nothing we could do at that point anyway)
  return true;
};

// A final save on unmount can follow a batched save which is still in flight.
// A room's GET/PUT pairs must finish in order, even across a rapid remount.
const pendingSaves = new Map<string, Promise<void>>();

export const saveToHttpStorage = async ({
  portal,
  pendingUploads,
  signal,
  guard,
  appState,
  elements,
  HTTP_STORAGE_BACKEND_URL,
  token,
}: Parameters<StorageBackend["saveToStorageBackend"]>[0]) => {
  signal?.throwIfAborted();
  const { roomId, roomKey, socket } = portal;
  if (!roomId || !roomKey || !socket) {
    return null;
  }

  const url = `${HTTP_STORAGE_BACKEND_URL}/rooms/${roomId}`;
  const previous = pendingSaves.get(url);
  if (
    !guard &&
    !previous &&
    !pendingUploads?.length &&
    isSavedToHttpStorage(portal, elements)
  ) {
    return null;
  }

  // Capture the room before any await. The portal may have closed by then.
  const save = async () => {
    if (previous) {
      await previous;
      signal?.throwIfAborted();
    }
    const headers = getHeaders({ token });
    const getResponse = await fetch(url, { headers, signal });
    if (!getResponse.ok && getResponse.status !== 404) {
      throw new Error(`Failed to read room (${getResponse.status})`);
    }

    const remoteElements = getResponse.ok
      ? await getElementsFromBuffer(await getResponse.arrayBuffer(), roomKey)
      : [];
    const restored = getSyncableElements(restoreElements(remoteElements, null));
    const checkRoom = () => {
      signal?.throwIfAborted();
      guard?.(restored);
    };
    checkRoom();

    let storedElements = elements;
    if (getResponse.ok) {
      // Equal version sums can still represent different edits after a reconnect.
      // Reconcile by element just as the Firebase backend does.
      storedElements = getSyncableElements(
        reconcileElements(
          elements,
          toBrandedType<RemoteExcalidrawElement[]>(restored),
          appState,
        ),
      );
    }

    // When the editor closes there is no subsequent scene update that can
    // mark uploaded images as saved. Persist only confirmed uploads as such.
    if (pendingUploads?.length) {
      const uploaded = new Set((await Promise.all(pendingUploads)).flat());
      storedElements = storedElements.map((element) =>
        isInitializedImageElement(element) &&
        element.status === "pending" &&
        uploaded.has(element.fileId)
          ? newElementWith(element, { status: "saved" })
          : element,
      );
    }
    storedElements = withRoomBackground(storedElements, appState);
    const body = await encodeScene(roomKey, storedElements);
    // The local editor or connection may change while encrypting the scene.
    checkRoom();
    const response = await fetch(url, {
      method: "PUT",
      headers,
      body,
      signal,
    });
    signal?.throwIfAborted();
    if (!response.ok) {
      throw new Error(`Failed to save room (${response.status})`);
    }
    httpStorageSceneVersionCache.set(
      socket,
      hashElementsVersion(storedElements),
    );
    return toBrandedType<RemoteExcalidrawElement[]>([...storedElements]);
  };

  const result = save();
  // Report errors to the original caller without blocking subsequent saves.
  const settled = result.then(
    () => {},
    () => {},
  );
  pendingSaves.set(url, settled);
  try {
    return await result;
  } finally {
    if (pendingSaves.get(url) === settled) {
      pendingSaves.delete(url);
    }
  }
};

export const loadFromHttpStorage = async ({
  roomId,
  roomKey,
  socket,
  HTTP_STORAGE_BACKEND_URL,
  token,
  signal,
}: Parameters<StorageBackend["loadFromStorageBackend"]>[0]) => {
  const url = `${HTTP_STORAGE_BACKEND_URL}/rooms/${roomId}`;
  signal?.throwIfAborted();
  await pendingSaves.get(url);
  signal?.throwIfAborted();
  const headers = getHeaders({ token });
  const getResponse = await fetch(url, { headers, signal });
  signal?.throwIfAborted();
  if (getResponse.status === 404) {
    return null;
  }
  if (!getResponse.ok) {
    throw new Error(`Failed to read room (${getResponse.status})`);
  }
  const buffer = await getResponse.arrayBuffer();
  const elementsFromBuffer = await getElementsFromBuffer(buffer, roomKey);
  signal?.throwIfAborted();
  const elements = getSyncableElements(
    restoreElements(elementsFromBuffer, null, {
      deleteInvisibleElements: true,
    }),
  );
  if (socket) {
    httpStorageSceneVersionCache.set(socket, hashElementsVersion(elements));
  }

  return elements;
};

const getElementsFromBuffer = async (
  buffer: ArrayBuffer,
  key: string,
): Promise<readonly RemoteExcalidrawElement[]> => {
  // Buffer should contain both the IV (fixed length) and encrypted data
  const sceneVersion = parseSceneVersionFromRequest(buffer);
  const iv = new Uint8Array(
    buffer.slice(
      SCENE_VERSION_LENGTH_BYTES,
      IV_LENGTH_BYTES + SCENE_VERSION_LENGTH_BYTES,
    ),
  );
  const encrypted = buffer.slice(
    IV_LENGTH_BYTES + SCENE_VERSION_LENGTH_BYTES,
    buffer.byteLength,
  );

  return await decryptElements(
    { sceneVersion, ciphertext: encrypted, iv },
    key,
  );
};

export const saveFilesToHttpStorage = async ({
  files,
  HTTP_STORAGE_BACKEND_URL,
  token,
  signal,
}: {
  files: { id: FileId; buffer: Uint8Array }[];
  HTTP_STORAGE_BACKEND_URL: string;
  token?: string;
  signal?: AbortSignal;
}) => {
  signal?.throwIfAborted();
  const erroredFiles: FileId[] = [];
  const savedFiles: FileId[] = [];

  await Promise.all(
    files.map(async ({ id, buffer }) => {
      try {
        const headers = getHeaders({ token });
        const response = await fetch(
          `${HTTP_STORAGE_BACKEND_URL}/files/${id}`,
          {
            method: "PUT",
            body: buffer.slice(),
            headers,
            signal,
          },
        );
        if (response.ok) {
          savedFiles.push(id);
        } else {
          erroredFiles.push(id);
        }
      } catch {
        erroredFiles.push(id);
      }
    }),
  );

  signal?.throwIfAborted();
  return { savedFiles, erroredFiles };
};

export const loadFilesFromHttpStorage = async ({
  decryptionKey,
  filesIds,
  HTTP_STORAGE_BACKEND_URL,
  token,
}: {
  decryptionKey: string;
  filesIds: readonly FileId[];
  HTTP_STORAGE_BACKEND_URL: string;
  token?: string;
}) => {
  const loadedFiles: BinaryFileData[] = [];
  const erroredFiles = new Map<FileId, true>();

  await Promise.all(
    [...new Set(filesIds)].map(async (id) => {
      try {
        const headers = getHeaders({ token });
        const response = await fetch(
          `${HTTP_STORAGE_BACKEND_URL}/files/${id}`,
          { headers },
        );
        if (response.status < 400) {
          const arrayBuffer = await response.arrayBuffer();

          const { data, metadata } = await decompressData<BinaryFileMetadata>(
            new Uint8Array(arrayBuffer),
            {
              decryptionKey,
            },
          );

          const dataURL = new TextDecoder().decode(data) as DataURL;

          loadedFiles.push({
            mimeType: metadata.mimeType || MIME_TYPES.binary,
            id,
            dataURL,
            created: metadata?.created || Date.now(),
            lastRetrieved: metadata?.created || Date.now(),
          });
        } else {
          erroredFiles.set(id, true);
        }
      } catch (error: any) {
        erroredFiles.set(id, true);
        console.error(error);
      }
    }),
  );

  return { loadedFiles, erroredFiles };
};

const encodeScene = async (
  roomKey: string,
  elements: readonly SyncableExcalidrawElement[],
) => {
  const sceneVersion = getSceneVersion(elements);
  const { ciphertext, iv } = await encryptElements(roomKey, elements);

  // Concatenate Scene Version, IV with encrypted data (IV does not have to be secret).
  const payload = new Uint8Array(
    SCENE_VERSION_LENGTH_BYTES + iv.byteLength + ciphertext.byteLength,
  );
  new DataView(payload.buffer).setUint32(0, sceneVersion, false);
  payload.set(iv, SCENE_VERSION_LENGTH_BYTES);
  payload.set(
    new Uint8Array(ciphertext),
    SCENE_VERSION_LENGTH_BYTES + iv.byteLength,
  );
  return payload.buffer;
};

const parseSceneVersionFromRequest = (buffer: ArrayBuffer) => {
  const view = new DataView(buffer);
  return view.getUint32(0, false);
};

const decryptElements = async (
  data: StoredScene,
  roomKey: string,
): Promise<readonly RemoteExcalidrawElement[]> => {
  const ciphertext = data.ciphertext;
  const iv = data.iv;

  const decrypted = await decryptData(iv, ciphertext, roomKey);
  const decodedData = new TextDecoder("utf-8").decode(
    new Uint8Array(decrypted),
  );
  return JSON.parse(decodedData);
};

const encryptElements = async (
  key: string,
  elements: readonly ExcalidrawElement[],
): Promise<{ ciphertext: ArrayBuffer; iv: Uint8Array }> => {
  const json = JSON.stringify(elements);
  const encoded = new TextEncoder().encode(json);
  const { encryptedBuffer, iv } = await encryptData(key, encoded);

  return { ciphertext: encryptedBuffer, iv };
};
