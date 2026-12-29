import React from "react";

import { MIME_TYPES } from "@excalidraw/common";

import type { FileId } from "@excalidraw/element/types";

import { Excalidraw } from "../index";

import { API } from "./helpers/api";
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

it("keeps array file ids and skips already loaded files", async () => {
  await render(<Excalidraw />);
  const file = { ...photo, id: "photo" as FileId, created: 1 };

  act(() => {
    h.app.addFiles([file, { ...file, created: 2 }]);
  });

  expect(h.app.files).toEqual({ photo: file });
});
