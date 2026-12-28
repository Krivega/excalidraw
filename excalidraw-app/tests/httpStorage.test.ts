import { resolvablePromise } from "@excalidraw/common";
import { getSceneVersion, syncInvalidIndices } from "@excalidraw/element";
import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { vi } from "vitest";

import type { FileId } from "@excalidraw/element/types";

import { getStorageBackend } from "../data/config";
import { getSyncableElements } from "../data/syncable";

import type Portal from "../collab/Portal";

const options = { HTTP_STORAGE_BACKEND_URL: "/storage", token: "test" };
const room = { roomId: "room", roomKey: "sTdLvMC_M3V8_vGa3UVRDg" };
const createSave = () => ({
  ...options,
  portal: { ...room, socket: {} } as Portal,
  appState: {
    ...getDefaultAppState(),
    width: 800,
    height: 600,
    offsetTop: 0,
    offsetLeft: 0,
  },
  elements: getSyncableElements(
    syncInvalidIndices([API.createElement({ id: "shape" })]),
  ),
});

describe("HTTP storage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("serializes saves during teardown and reads back both edits", async () => {
    const storage = getStorageBackend("http");
    const { portal, appState } = createSave();
    const [a, b] = syncInvalidIndices([
      API.createElement({ id: "a" }),
      API.createElement({ id: "b" }),
    ]);
    let saved: ArrayBuffer | undefined;
    const first = resolvablePromise<Response>();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => first)
      .mockImplementation(async (_url, init) => {
        if (init?.method === "PUT") {
          saved = init.body as ArrayBuffer;
          return new Response();
        }
        return new Response(saved);
      });
    vi.stubGlobal("fetch", fetchMock);

    const earlier = storage.saveToStorageBackend({
      ...options,
      portal,
      appState,
      elements: getSyncableElements([a]),
    });
    const final = storage.saveToStorageBackend({
      ...options,
      portal,
      appState,
      elements: getSyncableElements([b]),
    });
    portal.socket = null;
    portal.roomId = null;
    portal.roomKey = null;
    const loaded = storage.loadFromStorageBackend({
      ...options,
      ...room,
      socket: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    first.resolve(new Response(null, { status: 404 }));
    await Promise.all([earlier, final]);
    const elements = await loaded;
    expect(elements?.map((element) => element.id)).toEqual(["a", "b"]);
    expect(new DataView(saved!).getUint32(0, false)).toBe(
      getSceneVersion(elements!),
    );
    expect(
      fetchMock.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"]),
    ).toEqual([
      ["/storage/rooms/room", "GET"],
      ["/storage/rooms/room", "PUT"],
      ["/storage/rooms/room", "GET"],
      ["/storage/rooms/room", "PUT"],
      ["/storage/rooms/room", "GET"],
    ]);
  });

  it("checks the server scene even for a cached save and persists the background", async () => {
    const storage = getStorageBackend("http");
    const save = createSave();
    save.appState.viewBackgroundColor = "#443322";
    const { signal } = new AbortController();
    let body: BodyInit | undefined;
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      expect(init?.signal).toBe(signal);
      if (init?.method === "PUT") {
        body = init.body!;
        return new Response();
      }
      return body ? new Response(body) : new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const guard = vi.fn();
    await storage.saveToStorageBackend({ ...save, signal, guard });
    expect(guard).toHaveBeenCalledTimes(2);
    expect(guard).toHaveBeenCalledWith([]);
    expect(storage.isSaved(save.portal, save.elements)).toBe(true);
    expect(save.elements[0].customData).toBeUndefined();
    const stored = await storage.loadFromStorageBackend({
      ...options,
      ...room,
      socket: null,
      signal,
    });
    expect(stored?.[0].customData?.vinteoBoardBackground).toBe("#443322");

    guard.mockImplementation(() => {
      throw new Error("Unseen edit");
    });
    await expect(
      storage.saveToStorageBackend({ ...save, signal, guard }),
    ).rejects.toThrow("Unseen edit");
    expect(guard).toHaveBeenLastCalledWith(stored);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each(["GET", "PUT"])(
    "does not cache a publication rejected by %s",
    async (method) => {
      const storage = getStorageBackend("http");
      const save = createSave();
      const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
        const forbidden = (init?.method ?? "GET") === method;
        return new Response(null, { status: forbidden ? 403 : 404 });
      });
      vi.stubGlobal("fetch", fetchMock);
      await expect(
        storage.saveToStorageBackend({ ...save, guard: vi.fn() }),
      ).rejects.toThrow("(403)");
      expect(storage.isSaved(save.portal, save.elements)).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(method === "GET" ? 1 : 2);
    },
  );

  it("rechecks the room after encryption and lets autosave follow a rejected publication", async () => {
    const storage = getStorageBackend("http");
    const save = createSave();
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) =>
      init?.method === "PUT"
        ? new Response()
        : new Response(null, { status: 404 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const guard = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error("Disconnected");
      });
    const publishing = storage.saveToStorageBackend({ ...save, guard });
    const autosave = storage.saveToStorageBackend(save);
    await Promise.all([
      expect(publishing).rejects.toThrow("Disconnected"),
      expect(autosave).resolves.toEqual(save.elements),
    ]);
    expect(
      fetchMock.mock.calls.map(([, init]) => init?.method ?? "GET"),
    ).toEqual(["GET", "GET", "PUT"]);
  });

  it("does not start an aborted publication queued behind an autosave", async () => {
    const storage = getStorageBackend("http");
    const save = createSave();
    const controller = new AbortController();
    const first = resolvablePromise<Response>();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => first)
      .mockResolvedValue(new Response());
    vi.stubGlobal("fetch", fetchMock);
    const autosave = storage.saveToStorageBackend(save);
    const publishing = storage.saveToStorageBackend({
      ...save,
      signal: controller.signal,
      guard: vi.fn(),
    });
    controller.abort();
    first.resolve(new Response(null, { status: 404 }));
    await expect(publishing).rejects.toMatchObject({ name: "AbortError" });
    await autosave;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("propagates a cancelled file upload instead of reporting a failed attachment", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>(async () => {
      controller.abort();
      throw controller.signal.reason;
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      getStorageBackend("http").saveFilesToStorageBackend({
        ...options,
        prefix: "files/rooms/room",
        files: [{ id: "file" as FileId, buffer: new Uint8Array([1]) }],
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(controller.signal);
  });

  it("reports rejected uploads and does not send an absent token", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await getStorageBackend("http").saveFilesToStorageBackend({
      HTTP_STORAGE_BACKEND_URL: "/storage",
      prefix: "files/rooms/room",
      files: [{ id: "file" as FileId, buffer: new Uint8Array([1, 2, 3]) }],
    });
    expect(result).toEqual({ savedFiles: [], erroredFiles: ["file"] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/storage/files/file");
    expect(init?.method).toBe("PUT");
    const headers = new Headers(init?.headers);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.has("Authorization")).toBe(false);
  });
});
