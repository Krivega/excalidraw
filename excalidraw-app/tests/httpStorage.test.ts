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

describe("HTTP storage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("serializes saves during teardown and reads back both edits", async () => {
    const storage = getStorageBackend("http");
    const portal = { ...room, socket: {} } as Portal;
    const appState = {
      ...getDefaultAppState(),
      width: 800,
      height: 600,
      offsetTop: 0,
      offsetLeft: 0,
    };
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
