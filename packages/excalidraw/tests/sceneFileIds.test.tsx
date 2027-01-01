import React from "react";

import { MIME_TYPES } from "@excalidraw/common";
import { getInitializedImageElements } from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import { Excalidraw } from "../index";
import { serializeAsJSON } from "../data/json";

import { API } from "./helpers/api";
import { Keyboard } from "./helpers/ui";
import { act, fireEvent, GlobalTestState, render, waitFor } from "./test-utils";

import type { DataURL } from "../types";

const { h } = window;

const photo = {
  mimeType: MIME_TYPES.png,
  dataURL:
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" as DataURL,
} as const;

it.each([false, true])(
  "restores a missing attachment id when dropping a scene (Shift: %s)",
  async (shiftKey) => {
    await render(
      <Excalidraw
        initialData={{
          elements: [API.createElement({ type: "rectangle" })],
        }}
      />,
    );

    const scene = {
      type: "excalidraw",
      version: 2,
      elements: [
        API.createElement({ type: "image", fileId: "photo" as FileId }),
      ],
      files: { photo },
    };
    const file = new h.app.ownerWindow.File(
      [JSON.stringify(scene)],
      "scene.excalidraw",
      { type: MIME_TYPES.json },
    );
    const drop = new h.app.ownerWindow.MouseEvent("drop", {
      bubbles: true,
      cancelable: true,
      clientX: 200,
      clientY: 200,
      shiftKey,
    });
    Object.defineProperty(drop, "dataTransfer", {
      value: {
        types: ["Files"],
        files: [file],
        items: [{ kind: "file", type: file.type, getAsFile: () => file }],
      },
    });
    fireEvent(GlobalTestState.interactiveCanvas, drop);

    await waitFor(() => {
      expect(h.elements).toContainEqual(
        expect.objectContaining({ type: "image", fileId: "photo" }),
      );
    });
    expect(h.elements).toHaveLength(shiftKey ? 2 : 1);
    expect(h.app.files).toEqual({ photo: { ...photo, id: "photo" } });
  },
);

it("uses the scene key on initialization without mutating the input", async () => {
  const file = { ...photo, id: "old" as FileId, created: 1 };

  await render(<Excalidraw initialData={{ files: { photo: file } }} />);

  expect(h.app.files).toEqual({ photo: { ...file, id: "photo" } });
  expect(file.id).toBe("old");
});

it.each([false, true])(
  "keeps distinct file bytes through import, undo and reopen (Shift: %s)",
  async (shiftKey) => {
    const fileId = "photo" as FileId;
    const original = API.createElement({
      type: "image",
      id: "original",
      fileId,
    });
    const incoming = API.createElement({
      type: "image",
      id: "incoming",
      fileId,
    });
    const second = {
      ...photo,
      dataURL: "data:image/png;base64,AAAA" as DataURL,
    };
    const { unmount } = await render(
      <Excalidraw
        handleKeyboardGlobally
        initialData={{
          elements: [original],
          files: { photo: { ...photo, id: fileId, created: 1 } },
        }}
      />,
    );
    const file = new h.app.ownerWindow.File(
      [
        JSON.stringify({
          type: "excalidraw",
          version: 2,
          elements: [incoming],
          files: { photo: second },
        }),
      ],
      "scene.excalidraw",
      { type: MIME_TYPES.json },
    );
    await act(async () => {
      await h.app.loadFileToCanvas(
        file,
        null,
        shiftKey ? { clientX: 200, clientY: 200 } : undefined,
      );
    });

    const images = () =>
      getInitializedImageElements(h.app.scene.getNonDeletedElements());
    const contents = () =>
      images().map(({ fileId }) => h.app.files[fileId]?.dataURL);
    expect(contents()).toEqual(
      shiftKey ? [photo.dataURL, second.dataURL] : [second.dataURL],
    );
    expect(images().at(-1)?.fileId).not.toBe(fileId);
    const saved = () =>
      JSON.parse(
        serializeAsJSON(
          h.app.scene.getNonDeletedElements(),
          h.state,
          h.app.files,
          "local",
        ),
      );
    const imported = saved();
    await waitFor(() => expect(API.getUndoStack()).toHaveLength(1));
    Keyboard.undo();
    expect(contents()).toEqual([photo.dataURL]);
    const undone = saved();
    unmount();
    const reopened = await render(<Excalidraw initialData={imported} />);
    expect(contents()).toEqual(
      shiftKey ? [photo.dataURL, second.dataURL] : [second.dataURL],
    );
    reopened.unmount();
    await render(<Excalidraw initialData={undone} />);
    expect(contents()).toEqual([photo.dataURL]);
  },
);

it("keeps array file ids and skips already loaded files", async () => {
  await render(<Excalidraw />);
  const file = { ...photo, id: "photo" as FileId, created: 1 };

  act(() => {
    h.app.addFiles([file, { ...file, created: 2 }]);
  });

  expect(h.app.files).toEqual({ photo: file });
});
