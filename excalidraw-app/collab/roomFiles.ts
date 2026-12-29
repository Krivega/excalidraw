import { t } from "@excalidraw/excalidraw/i18n";
import { isSupportedImageFileType } from "@excalidraw/excalidraw/data/blob";

import type { FileId } from "@excalidraw/element/types";
import type { BinaryFileData, DataURL } from "@excalidraw/excalidraw/types";

import { FILE_UPLOAD_MAX_BYTES } from "../app_constants";
import { encodeFilesForUpload } from "../data/FileManager";

// A visually cropped SVG may still contain the original bitmap. Even a small
// PNG may carry an entire editable scene. Only upload newly rendered pixels.
const renderRoomImage = async (
  file: BinaryFileData,
  ownerDocument: Document | undefined,
): Promise<BinaryFileData> => {
  const Image = ownerDocument?.defaultView?.Image;
  if (
    !ownerDocument ||
    !Image ||
    !isSupportedImageFileType(file.mimeType) ||
    !file.dataURL.startsWith(`data:${file.mimeType}`)
  ) {
    throw new Error(t("errors.imageInsertError"));
  }
  const image = new Image();
  image.src = file.dataURL;
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  // Bound a single RGBA surface to 64 MiB.
  if (!width || !height || width * height > 16_777_216) {
    throw new Error(t("errors.imageInsertError"));
  }
  const canvas = ownerDocument.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error(t("errors.imageInsertError"));
    }
    context.drawImage(image, 0, 0);
    const mimeType =
      file.mimeType === "image/jpeg" ? "image/jpeg" : "image/png";
    const dataURL = canvas.toDataURL(mimeType);
    const prefix = `data:${mimeType};base64,`;
    if (!dataURL.startsWith(prefix) || dataURL.length === prefix.length) {
      throw new Error(t("errors.imageInsertError"));
    }
    if (dataURL.length > FILE_UPLOAD_MAX_BYTES) {
      throw new Error(
        t("errors.fileTooBig", {
          maxSize: `${FILE_UPLOAD_MAX_BYTES / 1024 / 1024}MB`,
        }),
      );
    }
    return {
      id: file.id,
      created: file.created,
      version: file.version,
      mimeType,
      dataURL: dataURL as DataURL,
    };
  } finally {
    canvas.width = canvas.height = 0;
  }
};

export const encodeRoomFiles = async (
  source: Map<FileId, BinaryFileData>,
  encryptionKey: string,
  ownerDocument: Document | undefined,
  // Live edits are independent. Replacing the whole room must remain atomic.
  onInvalid?: (id: FileId, error: unknown) => void,
) => {
  const files = new Map<FileId, BinaryFileData>();
  for (const [id, file] of source) {
    try {
      files.set(id, await renderRoomImage(file, ownerDocument));
    } catch (error) {
      if (!onInvalid) {
        throw error;
      }
      onInvalid(id, error);
    }
  }
  const encoded = await encodeFilesForUpload({
    files,
    encryptionKey,
    maxBytes: FILE_UPLOAD_MAX_BYTES,
  });
  return { files, encoded };
};
