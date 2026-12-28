import {
  isSavedToFirebase,
  loadFilesFromFirebase,
  loadFromFirebase,
  saveFilesToFirebase,
  saveToFirebase,
} from "./firebase";
import {
  isSavedToHttpStorage,
  loadFilesFromHttpStorage,
  loadFromHttpStorage,
  saveFilesToHttpStorage,
  saveToHttpStorage,
} from "./httpStorage";

import type { StorageBackend } from "./StorageBackend";

const firebaseStorage: StorageBackend = {
  isSaved: isSavedToFirebase,
  saveToStorageBackend: ({ portal, elements, appState }) =>
    saveToFirebase(portal, elements, appState),
  loadFromStorageBackend: ({ roomId, roomKey, socket }) =>
    loadFromFirebase(roomId, roomKey, socket),
  saveFilesToStorageBackend: saveFilesToFirebase,
  loadFilesFromStorageBackend: ({ prefix, decryptionKey, filesIds }) =>
    loadFilesFromFirebase(prefix, decryptionKey, filesIds),
};

const httpStorage: StorageBackend = {
  isSaved: isSavedToHttpStorage,
  saveToStorageBackend: saveToHttpStorage,
  loadFromStorageBackend: loadFromHttpStorage,
  saveFilesToStorageBackend: saveFilesToHttpStorage,
  loadFilesFromStorageBackend: loadFilesFromHttpStorage,
};

// An embedded editor must not change the backend of another editor on the page.
// Selection is synchronous so that an unmount can save before the socket closes.
export const getStorageBackend = (
  name: "http" | "firebase" = "http",
): StorageBackend => (name === "http" ? httpStorage : firebaseStorage);
