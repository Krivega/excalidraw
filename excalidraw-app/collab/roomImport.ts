import { arrayToMap, toBrandedType } from "@excalidraw/common";
import {
  duplicateElements,
  isImageElement,
  newElementWith,
  syncMovedIndices,
} from "@excalidraw/element";
import { restoreElements } from "@excalidraw/excalidraw";
import { isSupportedImageFileType } from "@excalidraw/excalidraw/data/blob";
import { customAlphabet } from "nanoid";

import type {
  ExcalidrawElement,
  FileId,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type {
  BinaryFileData,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import {
  FILE_UPLOAD_MAX_BYTES,
  FIREBASE_STORAGE_PREFIXES,
  WS_SUBTYPES,
} from "../app_constants";
import { encodeFilesForUpload } from "../data/FileManager";
import { isRoomColor } from "../data/roomBackground";
import { getSyncableElements } from "../data/syncable";

import type Portal from "./Portal";
import type { BoardScene, RoomImportAPI } from "../boardTypes";
import type { FileManager } from "../data/FileManager";
import type { StorageBackend } from "../data/StorageBackend";

const newFileId = customAlphabet("0123456789abcdef", 32);

// Direct imports bypass the host's preparation of visible image pixels.
// A frame may clip an image, so require a flattened copy for that case too.
export const hasHiddenImage = (elements: readonly ExcalidrawElement[]) =>
  elements.some(
    (element) =>
      isImageElement(element) &&
      (element.isDeleted ||
        element.crop != null ||
        !Array.isArray(element.scale) ||
        element.scale.length !== 2 ||
        !element.scale.every((axis) => axis === 1 || axis === -1) ||
        !Number.isFinite(element.angle) ||
        !Number.isFinite(element.x + element.width) ||
        !Number.isFinite(element.y + element.height) ||
        element.frameId != null ||
        element.roundness != null ||
        !(element.opacity > 0 && element.opacity <= 100) ||
        !(element.width > 0 && element.height > 0)),
  );

export const copyDrawing = (scene: BoardScene, css?: typeof CSS) => {
  const color = scene.appState?.viewBackgroundColor ?? "#ffffff";
  if (!isRoomColor(color, css)) {
    throw new Error("Invalid board background");
  }
  const visible = (scene.elements as readonly ExcalidrawElement[]).filter(
    (e) => !e.isDeleted,
  );
  const elements = restoreElements(visible, null, {
    repairBindings: true,
    deleteInvisibleElements: true,
  });
  if (
    !visible.length ||
    elements.length !== visible.length ||
    elements.some((e) => e.isDeleted) ||
    getSyncableElements(elements).length !== visible.length
  ) {
    throw new Error("Empty or invalid drawing");
  }

  const files = new Map<FileId, BinaryFileData>();
  const fileIds = new Map<FileId, FileId>();
  const { duplicatedElements } = duplicateElements({
    elements,
    type: "everything",
    preserveFrameChildrenOrder: true,
    overrides: ({ duplicateElement: element }) => {
      const customData = {
        ...element.customData,
        vinteoBoardBackground: color,
      };
      if (!isImageElement(element)) {
        return { customData };
      }
      if (element.crop != null) {
        throw new Error("Expected a flattened image");
      }
      const source = element.fileId;
      if (
        !source ||
        !Object.prototype.hasOwnProperty.call(scene.files, source)
      ) {
        throw new Error("Missing image");
      }
      let fileId = fileIds.get(source);
      if (!fileId) {
        const file = scene.files[source] as BinaryFileData;
        if (
          !isSupportedImageFileType(file?.mimeType) ||
          !file.dataURL?.startsWith(`data:${file.mimeType}`)
        ) {
          throw new Error("Invalid image");
        }
        fileId = newFileId() as FileId;
        fileIds.set(source, fileId);
        files.set(fileId, { ...file, id: fileId, created: Date.now() });
      }
      return { customData, fileId, status: "saved" };
    },
  });
  return { copies: duplicatedElements, files };
};

// During refresh, reconcile winners only. During insert even a losing tie must
// have been seen by this request: another write may have arrived in the meantime.
const unseen = (
  stored: readonly ExcalidrawElement[],
  local: readonly ExcalidrawElement[],
  checked?: Map<string, number>,
) => {
  const known = arrayToMap(local);
  return stored.some((remote) => {
    const current = known.get(remote.id);
    if (!current) {
      return !remote.isDeleted;
    }
    if (current.version !== remote.version) {
      return current.version < remote.version;
    }
    return (
      current.versionNonce !== remote.versionNonce &&
      (current.versionNonce > remote.versionNonce ||
        (!!checked && checked.get(remote.id) !== remote.versionNonce))
    );
  });
};

type Options = {
  api: ExcalidrawImperativeAPI;
  portal: Portal;
  storage: StorageBackend;
  settings: { HTTP_STORAGE_BACKEND_URL: string; token?: string };
  fileManager: FileManager;
  css?: typeof CSS;
  apply: (
    elements: readonly RemoteExcalidrawElement[],
  ) => readonly OrderedExcalidrawElement[];
  ready: Promise<boolean>;
};

export const createRoomImport = ({
  api,
  portal,
  storage,
  settings,
  fileManager,
  css,
  apply,
  ready,
}: Options) => {
  const { socket, roomId, roomKey } = portal;
  if (!socket || !roomId || !roomKey) {
    throw new Error("Missing room connection");
  }

  const connectionId = socket.id;
  let state: "loading" | "ready" | "unavailable" = "loading";
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const unsubscribe = api.onChange(notify);
  const close = () => {
    unsubscribe();
    state = "unavailable";
    notify();
    listeners.clear();
  };
  void ready
    .catch(() => false)
    .then((loaded) => {
      if (state === "loading") {
        state = loaded ? "ready" : "unavailable";
        notify();
      }
    });

  const checked = new WeakMap<AbortSignal, Map<string, number>>();
  const read: RoomImportAPI["read"] = () => {
    if (
      state === "unavailable" ||
      portal.socket !== socket ||
      socket.id !== connectionId ||
      !socket.connected
    ) {
      return "unavailable";
    }
    if (state === "loading" || api.getAppState().isLoading) {
      return "loading";
    }
    return api.getSceneElements().length > 0;
  };
  const requireRoom = (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (typeof read() !== "boolean") {
      throw new Error("Room unavailable");
    }
  };
  const surface: RoomImportAPI = {
    read,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async refresh(signal) {
      requireRoom(signal);
      const stored =
        (await storage.loadFromStorageBackend({
          ...settings,
          roomId,
          roomKey,
          socket: null,
          signal,
        })) ?? [];
      requireRoom(signal);
      if (unseen(stored, api.getSceneElementsIncludingDeleted())) {
        apply(toBrandedType<readonly RemoteExcalidrawElement[]>(stored));
        if (unseen(stored, api.getSceneElementsIncludingDeleted())) {
          throw new Error("Room not synchronized");
        }
      }
      checked.set(signal, new Map(stored.map((e) => [e.id, e.versionNonce])));
    },
    async insert(scene, signal) {
      requireRoom(signal);
      const previous = api.getSceneElementsIncludingDeleted();
      // Editor elements can be mutated in place while uploads are outstanding.
      const snapshot = previous.map(({ id, version, versionNonce }) => ({
        id,
        version,
        versionNonce,
      }));
      const ties = checked.get(signal) ?? new Map<string, number>();
      const guard = (stored: readonly ExcalidrawElement[] = []) => {
        requireRoom(signal);
        const { newElement, resizingElement } = api.getAppState();
        const current = api.getSceneElementsIncludingDeleted();
        if (
          newElement ||
          resizingElement ||
          current.length !== snapshot.length ||
          current.some(
            (e, i) =>
              e.id !== snapshot[i].id ||
              e.version !== snapshot[i].version ||
              e.versionNonce !== snapshot[i].versionNonce,
          ) ||
          unseen(stored, previous, ties)
        ) {
          throw new Error("Shared scene changed");
        }
      };

      guard();
      const { copies, files } = copyDrawing(scene, css);
      const elements = syncMovedIndices(
        [
          ...previous.map((e) =>
            e.isDeleted ? e : newElementWith(e, { isDeleted: true }),
          ),
          ...copies,
        ],
        arrayToMap(copies),
      );

      if (files.size) {
        const encoded = await encodeFilesForUpload({
          files,
          encryptionKey: roomKey,
          maxBytes: FILE_UPLOAD_MAX_BYTES,
        });
        guard();
        const { savedFiles, erroredFiles } =
          await storage.saveFilesToStorageBackend({
            ...settings,
            prefix: `${FIREBASE_STORAGE_PREFIXES.collabFiles}/${roomId}`,
            files: encoded,
            signal,
          });
        if (
          erroredFiles.length ||
          [...files.keys()].some((id) => !savedFiles.includes(id))
        ) {
          throw new Error("File upload failed");
        }
      }
      guard();
      const saved = await storage.saveToStorageBackend({
        ...settings,
        portal,
        appState: api.getAppState(),
        elements: getSyncableElements(elements),
        guard,
        signal,
      });
      requireRoom(signal);
      if (!saved) {
        throw new Error("Room save failed");
      }
      fileManager.markSaved(files.values());
      api.addFiles([...files.values()]);
      const merged = apply(saved);
      api.setViewport({ target: copies, fit: "scale-down", animation: false });
      await portal.broadcastScene(WS_SUBTYPES.UPDATE, merged, true);
      requireRoom(signal);
    },
  };
  return { surface, close };
};
