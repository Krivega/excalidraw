import { resolvablePromise } from "@excalidraw/common";
import { syncInvalidIndices } from "@excalidraw/element";
import { actionLoadScene } from "@excalidraw/excalidraw/actions/actionExport";
import * as filesystem from "@excalidraw/excalidraw/data/filesystem";
import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import {
  act,
  fireEvent,
  GlobalTestState,
  render,
  waitFor,
} from "@excalidraw/excalidraw/tests/test-utils";
import { vi } from "vitest";

import type { BinaryFileData } from "@excalidraw/excalidraw/types";

import ExcalidrawApp from "../App";
import { getSyncableElements } from "../data/syncable";
import { getStorageBackend } from "../data/config";
import { copyDrawing } from "../collab/roomImport";
import {
  loadFromHttpStorage,
  loadFilesFromHttpStorage,
} from "../data/httpStorage";
import { roomBackground, withRoomBackground } from "../data/roomBackground";

import { mockRoomImage, renderedImage } from "./mockRoomImage";

import type { RoomImportAPI } from "../boardTypes";

const server = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  const socket = {
    id: "socket",
    connected: true,
    close: vi.fn(),
    emit: vi.fn(),
    once: vi.fn(),
    on(event: string, handler: (...args: unknown[]) => void) {
      if (!handlers.has(event)) {
        handlers.set(event, new Set());
      }
      handlers.get(event)!.add(handler);
    },
    off(event: string) {
      handlers.delete(event);
    },
    io: {
      reconnectionDelay: vi.fn(),
      randomizationFactor: vi.fn(),
      reconnectionDelayMax: vi.fn(),
    },
  };
  return {
    handlers,
    socket,
    trigger: (event: string, ...args: unknown[]) =>
      handlers.get(event)?.forEach((handler) => handler(...args)),
  };
});
vi.mock("socket.io-client", () => ({ default: () => server.socket }));

const room = {
  roomId: "room",
  roomKey: "sTdLvMC_M3V8_vGa3UVRDg",
  HTTP_STORAGE_BACKEND_URL: "/storage",
};
const drawing = () => ({
  elements: [
    API.createElement({
      type: "image",
      id: "original",
      fileId: "source",
      status: "saved",
      width: 80,
      height: 80,
    }),
  ],
  files: {
    source: { mimeType: "image/png", dataURL: "data:image/png;base64,AAAA" },
  },
  appState: { viewBackgroundColor: "#abc123" },
});

let sequence = 0;
const store = new Map<string, BodyInit>();
const fetchMock = vi.fn<typeof fetch>();
const upload = vi.fn<() => Promise<Response>>();
const open = async () => {
  const attached = vi.fn<(surface: RoomImportAPI) => void>();
  const rendering = render(
    <ExcalidrawApp
      {...room}
      username="author"
      wsServerUrl="https://room.example"
      BACKEND_V2_GET=""
      BACKEND_V2_POST=""
      onError={vi.fn()}
      onRoomImport={attached}
    />,
  );
  await waitFor(() => expect(server.handlers.has("first-in-room")).toBe(true));
  act(() => {
    server.trigger("connect");
  });
  const [surface] = attached.mock.calls[0];
  expect(surface.read()).toBe("loading");
  await act(async () => {
    server.trigger("first-in-room");
  });
  const { unmount } = await rendering;
  return { surface, attached, unmount };
};

beforeEach(() => {
  // In test mode getUpdatedTimestamp() returns 1. Keep tombstones within the sync window.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1000);
  room.roomId = `room-${++sequence}`;
  server.handlers.clear();
  store.clear();
  upload.mockReset().mockImplementation(async () => new Response());
  fetchMock.mockReset().mockImplementation(async (url, opts) => {
    const key = String(url);
    if (opts?.method === "PUT") {
      const result = key.includes("/files/") ? await upload() : new Response();
      if (result.ok) {
        store.set(key, opts.body!);
      }
      return result;
    }
    return store.has(key)
      ? new Response(store.get(key))
      : new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  mockRoomImage();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("replaces a drawing only after uploading and persists the same copy for a later reader", async () => {
  const { surface, unmount } = await open();
  expect(surface.read()).toBe(false);
  const old = API.createElement({ type: "rectangle", id: "old" });
  API.updateScene({ elements: syncInvalidIndices([old]) });
  const { signal } = new AbortController();
  const broadcast = vi.spyOn(window.collab.portal, "broadcastScene");
  await act(async () => {
    await surface.refresh(signal);
    await surface.insert(drawing(), signal);
  });
  expect(surface.read()).toBe(true);
  expect(window.h.state.viewBackgroundColor).toBe("#abc123");
  const saved = await loadFromHttpStorage({ ...room, socket: null });
  const image = saved?.find((e) => !e.isDeleted);
  expect(saved?.find((e) => e.id === "old")?.isDeleted).toBe(true);
  expect(image).toMatchObject({
    type: "image",
    status: "saved",
    customData: { vinteoBoardBackground: "#abc123" },
  });
  if (image?.type !== "image" || !image.fileId) {
    throw new Error("Missing published image");
  }
  expect(image.id).not.toBe("original");
  expect(image.fileId).not.toBe("source");
  expect(window.h.elements.find((e) => !e.isDeleted)?.id).toBe(image.id);
  expect(broadcast).toHaveBeenCalledWith(
    expect.anything(),
    expect.arrayContaining([expect.objectContaining({ id: image.id })]),
    true,
  );
  const { loadedFiles } = await loadFilesFromHttpStorage({
    ...room,
    filesIds: [image.fileId],
    decryptionKey: room.roomKey,
  });
  expect(loadedFiles[0]).toMatchObject({
    dataURL: renderedImage,
    mimeType: "image/png",
    id: image.fileId,
  });
  expect(upload).toHaveBeenCalledTimes(1);
  unmount();
  expect(surface.read()).toBe("unavailable");
});

it("uploads only rendered pixels for a masked SVG and keeps the original private", async () => {
  const { surface } = await open();
  const scene = drawing();
  const source = `data:image/svg+xml;base64,${btoa(
    '<svg><image href="private"/></svg>',
  )}`;
  scene.files.source = { mimeType: "image/svg+xml", dataURL: source };
  await act(async () => {
    await surface.insert(scene, new AbortController().signal);
  });
  const [file] = Object.values(window.h.app.files);
  expect(scene.files.source.dataURL).toBe(source);
  expect(file).toMatchObject({ mimeType: "image/png", dataURL: renderedImage });
  const { loadedFiles } = await loadFilesFromHttpStorage({
    ...room,
    filesIds: [file.id],
    decryptionKey: room.roomKey,
  });
  expect(loadedFiles[0]).toMatchObject({
    mimeType: "image/png",
    dataURL: renderedImage,
  });
});

it("never falls back to the original bytes if rasterization fails", async () => {
  const { surface } = await open();
  vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValueOnce(
    "data:,",
  );
  await expect(
    surface.insert(drawing(), new AbortController().signal),
  ).rejects.toThrow();
  expect(upload).not.toHaveBeenCalled();
  expect(surface.read()).toBe(false);
});

it.each([false, true])(
  "drops one PNG with an embedded scene as pixels in the room (Shift: %s)",
  async (shiftKey) => {
    await open();
    const file = await API.loadFile("./fixtures/smiley_embedded_v2.png");
    const { ownerWindow } = window.h.app;
    act(() => window.h.setState({ height: 600, width: 800 }));
    const event = new ownerWindow.MouseEvent("drop", {
      bubbles: true,
      cancelable: true,
      clientX: 200,
      clientY: 200,
      shiftKey,
    });
    Object.defineProperty(event, "dataTransfer", {
      value: {
        types: ["Files"],
        files: [file],
        items: [{ kind: "file", type: file.type, getAsFile: () => file }],
      },
    });
    fireEvent(GlobalTestState.interactiveCanvas, event);

    await waitFor(() => {
      expect(window.h.elements).toMatchObject([
        { type: "image", status: "saved", isDeleted: false },
      ]);
    });
    const [image] = window.h.elements;
    if (image.type !== "image" || !image.fileId) {
      throw new Error("Missing shared image");
    }
    const { loadedFiles } = await loadFilesFromHttpStorage({
      ...room,
      filesIds: [image.fileId],
      decryptionKey: room.roomKey,
    });
    expect(loadedFiles).toMatchObject([
      { dataURL: renderedImage, mimeType: "image/png" },
    ]);
    const exported = JSON.parse(
      serializeAsJSON(
        window.h.elements,
        window.h.state,
        window.h.app.files,
        "local",
      ),
    );
    expect(exported.files[image.fileId]).toMatchObject({
      dataURL: renderedImage,
      mimeType: "image/png",
    });
    expect(upload).toHaveBeenCalledTimes(1);
  },
);

it("keeps a failed upload out of the scene and reports each explicit insertion", async () => {
  await open();
  const svg = new File(
    ['<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>'],
    "image.svg",
    { type: "image/svg+xml" },
  );
  const insert = async (files: File[]) => {
    await act(async () => window.h.app.insertImages(files, 30, 30));
  };
  const response = resolvablePromise<Response>();
  upload.mockReturnValueOnce(response);
  const insertion = insert([svg]);
  // The rejection is held until we check what could be synchronized.
  await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
  expect(window.h.app.scene.getNonDeletedElements()).toHaveLength(0);
  response.resolve(new Response(null, { status: 413 }));
  await insertion;
  expect(window.h.elements).toEqual([]);
  expect(window.h.state.errorMessage).toBeTruthy();

  API.updateScene({ appState: { errorMessage: null } });
  upload.mockResolvedValueOnce(new Response(null, { status: 413 }));
  await insert([svg]);
  expect(window.h.elements).toEqual([]);
  expect(window.h.state.errorMessage).toBeTruthy();
  expect(upload).toHaveBeenCalledTimes(2);
});

it("keeps syncing other attachments after an invalid image is removed", async () => {
  await open();
  const files = Object.fromEntries(
    ["bad", "ok", "later"].map((id) => [
      id,
      { ...drawing().files.source, id, created: 1 } as BinaryFileData,
    ]),
  );
  const image = (fileId: string) =>
    API.createElement({ type: "image", fileId });
  const bad = image("bad");
  const manager = window.collab.fileManager;
  const raster = vi
    .mocked(HTMLCanvasElement.prototype.toDataURL)
    .mockReturnValueOnce("data:,");
  await act(async () => {
    const result = await manager.saveFiles({
      elements: [bad, image("ok")],
      files,
    });
    expect([...result.savedFiles.keys()]).toEqual(["ok"]);
    expect([...result.erroredFiles.keys()]).toEqual(["bad"]);
  });
  expect(window.h.state.errorMessage).toBeTruthy();
  const result = await manager.saveFiles({
    elements: [{ ...bad, isDeleted: true }, image("later")],
    files,
  });
  expect([...result.savedFiles.keys()]).toEqual(["later"]);
  expect(raster).toHaveBeenCalledTimes(3);
  expect(upload).toHaveBeenCalledTimes(2);
});

it("revokes the old handle on disconnect, even if the socket id is reused", async () => {
  const { surface, attached } = await open();
  const notify = vi.fn();
  const off = surface.subscribe(notify);
  act(() => {
    server.trigger("disconnect");
  });
  expect(notify).toHaveBeenCalled();
  off();
  await act(async () => {
    server.trigger("connect");
  });
  expect(surface.read()).toBe("unavailable");
  await waitFor(() => expect(attached.mock.calls[1][0].read()).toBe(false));
  await expect(
    surface.insert(drawing(), new AbortController().signal),
  ).rejects.toThrow("unavailable");
  expect(upload).not.toHaveBeenCalled();
});

it.each(["disconnect", "abort", "edit", "reject"])(
  "keeps the previous scene on %s during upload",
  async (failure) => {
    const { surface } = await open();
    const controller = new AbortController();
    const elements = syncInvalidIndices([
      API.createElement({ type: "rectangle", id: "old" }),
    ]);
    API.updateScene({ elements });
    const result = resolvablePromise<Response>();
    upload.mockImplementationOnce(() => result);
    const insert = surface.insert(drawing(), controller.signal);
    await waitFor(() => expect(upload).toHaveBeenCalled());
    if (failure === "disconnect") {
      act(() => {
        server.trigger("disconnect");
      });
    } else if (failure === "abort") {
      controller.abort();
    } else if (failure === "edit") {
      API.updateScene({
        elements: [
          { ...elements[0], versionNonce: elements[0].versionNonce - 1 },
        ],
      });
    }
    result.resolve(
      new Response(null, { status: failure === "reject" ? 403 : 200 }),
    );
    await expect(insert).rejects.toThrow();
    expect(
      window.h.elements.filter((e) => !e.isDeleted).map((e) => e.id),
    ).toEqual(["old"]);
    // Normal autosaves of the pre-existing scene are allowed.
    expect(
      fetchMock.mock.calls.some(
        ([url, opts]) =>
          url === `/storage/rooms/${room.roomId}` &&
          opts?.method === "PUT" &&
          opts.signal === controller.signal,
      ),
    ).toBe(false);
  },
);

it("copies group references and shares a single fresh file id within the copy", () => {
  const scene = drawing();
  const [first] = scene.elements;
  const { copies, files } = copyDrawing({
    ...scene,
    elements: [
      { ...first, groupIds: ["group"] },
      { ...first, id: "second", groupIds: ["group"] },
    ],
  });
  expect(files.size).toBe(1);
  expect(copies[0].groupIds).toEqual(copies[1].groupIds);
  expect(copies[0].groupIds).not.toEqual(["group"]);
  expect(copies.map((e) => e.type === "image" && e.fileId)).toEqual([
    ...files.keys(),
    ...files.keys(),
  ]);
  expect(() => copyDrawing({ ...scene, files: {} })).toThrow("Missing image");
  expect(() => copyDrawing({ ...scene, elements: [] })).toThrow("Empty");
});

it("ignores deleted and invalid colors and carries the current color onto new strokes", () => {
  const element = {
    ...API.createElement({ type: "rectangle" }),
    customData: { other: 1 },
  };
  const bg = { viewBackgroundColor: "#123456" };
  const [marked] = withRoomBackground([element], bg);
  expect(marked.customData?.other).toBe(1);
  expect(roomBackground([marked])).toEqual(bg);
  expect(
    roomBackground([
      element,
      { ...marked, isDeleted: true },
      {
        ...element,
        customData: { vinteoBoardBackground: "url(https://example.com)" },
      },
    ]),
  ).toBeUndefined();
  expect(
    roomBackground(
      withRoomBackground([{ ...marked, isDeleted: true }, element], bg),
    ),
  ).toEqual(bg);
  expect(element.customData).toEqual({ other: 1 });
});

it.each([2, 7])(
  "reconciles equal versions, then rejects an unchecked tie (local nonce %i)",
  async (nonce) => {
    const { surface } = await open();
    const storage = getStorageBackend("http");
    const [shape] = syncInvalidIndices([
      API.createElement({
        type: "rectangle",
        id: "same",
        width: 50,
        height: 50,
      }),
    ]);
    const local = { ...shape, x: 10, version: 2, versionNonce: nonce };
    API.updateScene({ elements: [local] });
    const saveRemote = async (versionNonce: number) => {
      store.delete(`/storage/rooms/${room.roomId}`);
      await storage.saveToStorageBackend({
        ...room,
        portal: window.collab.portal,
        elements: getSyncableElements([{ ...local, x: 25, versionNonce }]),
        appState: window.h.state,
        guard: () => {},
      });
    };
    await saveRemote(nonce === 2 ? 7 : 2);
    const { signal } = new AbortController();
    await act(async () => {
      await surface.refresh(signal);
      await surface.refresh(signal);
    });
    expect(window.h.elements[0].x).toBe(nonce === 2 ? 10 : 25);
    if (nonce === 2) {
      await saveRemote(5);
      const replacement = {
        elements: [API.createElement({ type: "rectangle", id: "drawing" })],
        files: {},
      };
      await expect(surface.insert(replacement, signal)).rejects.toThrow(
        "Shared scene changed",
      );
      const retry = new AbortController();
      await act(async () => {
        await surface.refresh(retry.signal);
        await surface.insert(replacement, retry.signal);
      });
      expect(
        window.h.elements.some((e) => !e.isDeleted && e.id === "same"),
      ).toBe(false);
    }
  },
);

it("refuses a drawing that would be empty after restoring it", () => {
  const text = API.createElement({ type: "text", text: "text" });
  expect(() =>
    copyDrawing({
      elements: [{ ...text, text: "", originalText: "" }],
      files: {},
    }),
  ).toThrow("Empty");
});

describe("direct imports into a shared drawing", () => {
  const confidential = () => {
    const source = drawing();
    const element = {
      ...source.elements[0],
      crop: {
        x: 0,
        y: 0,
        width: 40,
        height: 80,
        naturalWidth: 80,
        naturalHeight: 80,
      },
    };
    return {
      type: "excalidraw",
      version: 2,
      elements: [element],
      files: {
        source: {
          ...source.files.source,
          id: "source",
          created: 1,
        } as BinaryFileData,
      },
    };
  };

  it.each([false, true])(
    "rejects cropped scene files before insertion (Shift: %s)",
    async (shift) => {
      await open();
      const existing = API.createElement({
        type: "rectangle",
        id: "original-shape",
      });
      API.updateScene({ elements: syncInvalidIndices([existing]) });
      const file = new File(
        [JSON.stringify(confidential())],
        "photo.excalidraw",
        { type: "application/json" },
      );
      await act(async () => {
        await window.h.app.loadFileToCanvas(
          file,
          null,
          shift ? { clientX: 20, clientY: 20 } : undefined,
        );
      });
      expect(window.h.state.errorMessage).toMatch(/cropped/i);
      expect(window.h.elements).toEqual([existing]);
      expect(window.h.app.files).toEqual({});
      expect(upload).not.toHaveBeenCalled();
    },
  );

  it("opens an embedded PNG as pixels from the room menu", async () => {
    await open();
    act(() => window.h.setState({ height: 600, width: 800 }));
    const file = await API.loadFile("./fixtures/smiley_embedded_v2.png");
    vi.spyOn(filesystem, "fileOpen").mockResolvedValueOnce(file);
    act(() => API.executeAction(actionLoadScene));
    await waitFor(() => expect(window.h.elements).toHaveLength(1));
    expect(window.h.elements).toMatchObject([
      { type: "image", status: "saved" },
    ]);
    expect(Object.values(window.h.app.files)).toMatchObject([
      { dataURL: renderedImage },
    ]);
  });

  it.each(["paste", "drop", "shift", "menu"])(
    "prepares scene files before %s and keeps the shared bytes locally",
    async (mode) => {
      await open();
      const scene = confidential();
      const image = { ...scene.elements[0], crop: null };
      const elements = [image, { ...image, id: "second", x: 100 }];
      const file = new File(
        [JSON.stringify({ ...scene, elements })],
        "board.excalidraw",
        { type: "application/json" },
      );
      let pending: number | undefined;
      upload.mockImplementationOnce(async () => {
        pending = window.h.app.scene.getNonDeletedElements().length;
        return new Response();
      });
      await act(async () => {
        if (mode === "paste") {
          await window.h.app.addElementsFromPasteOrLibrary({
            elements,
            files: scene.files,
            position: "center",
          });
        } else if (mode === "menu") {
          vi.spyOn(filesystem, "fileOpen").mockResolvedValueOnce(file);
          API.executeAction(actionLoadScene);
        } else {
          await window.h.app.loadFileToCanvas(
            file,
            null,
            mode === "shift" ? { clientX: 20, clientY: 20 } : undefined,
          );
        }
      });
      await waitFor(() => expect(window.h.elements).toHaveLength(2));
      expect(pending).toBe(0);

      const [id] = Object.keys(window.h.app.files);
      expect(id).not.toBe("source");
      expect(window.h.elements).toMatchObject(
        elements.map(() => ({ fileId: id, status: "saved" })),
      );
      expect(Object.values(window.h.app.files)).toMatchObject([
        { id, dataURL: renderedImage },
      ]);
      expect(upload).toHaveBeenCalledTimes(1);
    },
  );

  it("does not upload a PNG selected after switching to view mode", async () => {
    await open();
    const file = await API.loadFile("./fixtures/smiley_embedded_v2.png");
    const selection = resolvablePromise<typeof file>();
    const picker = vi
      .spyOn(filesystem, "fileOpen")
      .mockReturnValueOnce(selection);
    const action = actionLoadScene.perform(
      [],
      window.h.state,
      null,
      window.h.app,
    );
    await waitFor(() => expect(picker).toHaveBeenCalled());
    act(() => window.h.setState({ viewModeEnabled: true }));
    await act(async () => {
      selection.resolve(file);
      await action;
    });
    expect(upload).not.toHaveBeenCalled();
    expect(window.h.elements).toEqual([]);
  });

  it.each(["menu", "drop"])(
    "preserves newer edits during a pending %s replacement",
    async (mode) => {
      await open();
      const scene = confidential();
      const file = new File(
        [
          JSON.stringify({
            ...scene,
            elements: [{ ...scene.elements[0], crop: null }],
          }),
        ],
        "board.excalidraw",
        { type: "application/json" },
      );
      const newer = API.createElement({ type: "rectangle", id: "newer" });
      upload.mockImplementationOnce(async () => {
        API.updateScene({ elements: syncInvalidIndices([newer]) });
        return new Response();
      });
      await act(async () => {
        if (mode === "menu") {
          vi.spyOn(filesystem, "fileOpen").mockResolvedValueOnce(file);
          API.executeAction(actionLoadScene);
        } else {
          await window.h.app.loadFileToCanvas(file, null);
        }
      });
      await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(window.h.state.errorMessage).toBeTruthy());
      expect(window.h.elements).toEqual([newer]);
      expect(window.h.app.files).toEqual({});
    },
  );

  it("does not publish failed clipboard images and allows retry", async () => {
    await open();
    const { elements, files } = confidential();
    const paste = () =>
      act(async () => {
        await window.h.app.addElementsFromPasteOrLibrary({
          elements: [{ ...elements[0], crop: null }],
          files,
          position: "center",
        });
      });
    upload.mockResolvedValueOnce(new Response(null, { status: 413 }));
    await paste();
    expect(window.h.elements).toEqual([]);
    expect(window.h.app.files).toEqual({});
    expect(window.h.state.errorMessage).toBeTruthy();
    await paste();
    expect(window.h.elements).toHaveLength(1);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it("keeps the room unchanged when opening a cropped scene from the menu", async () => {
    await open();
    const file = new File(
      [JSON.stringify(confidential())],
      "photo.excalidraw",
      { type: "application/json" },
    );
    const picker = vi.spyOn(filesystem, "fileOpen").mockResolvedValueOnce(file);
    try {
      act(() => API.executeAction(actionLoadScene));
      await waitFor(() =>
        expect(window.h.state.errorMessage).toMatch(/cropped/i),
      );
      expect(window.h.elements).toEqual([]);
      expect(window.h.app.files).toEqual({});
      expect(upload).not.toHaveBeenCalled();
    } finally {
      picker.mockRestore();
    }
  });

  it("rejects an unprepared crop passed directly to the room API", () => {
    expect(() => copyDrawing(confidential())).toThrow("flattened image");
  });

  it.each([
    { isDeleted: true },
    { scale: [0, 1] as [number, number] },
    { strokeSharpness: "round" },
    { frameId: "frame" },
    { opacity: 0 },
  ])("blocks a hidden clipboard attachment %o", async (overrides) => {
    await open();
    const { elements, files } = confidential();
    const image = { ...elements[0], crop: null, ...overrides };
    await act(async () =>
      window.h.app.addElementsFromPasteOrLibrary({
        elements: [image],
        files,
        position: "center",
      }),
    );
    expect(window.h.state.errorMessage).toMatch(/cropped/i);
    expect(window.h.app.files).toEqual({});
    expect(upload).not.toHaveBeenCalled();
  });

  it("allows safe shapes from the clipboard", async () => {
    await open();
    await act(async () =>
      window.h.app.addElementsFromPasteOrLibrary({
        elements: [API.createElement({ type: "rectangle" })],
        files: null,
        position: "center",
      }),
    );
    expect(window.h.elements).toMatchObject([{ type: "rectangle" }]);
  });

  it("rejects a cropped clipboard image before adding files or changing history", async () => {
    await open();
    const { elements, files } = confidential();
    await act(async () =>
      window.h.app.addElementsFromPasteOrLibrary({
        elements,
        files,
        position: "center",
      }),
    );
    expect(window.h.state.errorMessage).toMatch(/cropped/i);
    expect(window.h.elements).toEqual([]);
    expect(window.h.app.files).toEqual({});
    expect(API.getUndoStack()).toHaveLength(0);
    expect(upload).not.toHaveBeenCalled();
  });
});
