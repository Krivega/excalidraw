import { resolvablePromise } from "@excalidraw/common";
import { syncInvalidIndices } from "@excalidraw/element";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { act, render, waitFor } from "@excalidraw/excalidraw/tests/test-utils";
import { vi } from "vitest";

import ExcalidrawApp from "../App";
import { getSyncableElements } from "../data/syncable";
import { getStorageBackend } from "../data/config";
import { copyDrawing } from "../collab/roomImport";
import {
  loadFromHttpStorage,
  loadFilesFromHttpStorage,
} from "../data/httpStorage";
import { roomBackground, withRoomBackground } from "../data/roomBackground";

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
});

afterEach(() => {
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
    ...drawing().files.source,
    id: image.fileId,
  });
  expect(upload).toHaveBeenCalledTimes(1);
  unmount();
  expect(surface.read()).toBe("unavailable");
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
