import { EVENT, wrapEvent } from "@excalidraw/common";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { mockMultipleHTMLImageElements } from "@excalidraw/excalidraw/tests/helpers/mocks";
import { act, render, waitFor } from "@excalidraw/excalidraw/tests/test-utils";
import { vi } from "vitest";

import { STORAGE_KEYS } from "../app_constants";
import { LocalEditor, exportBoardCanvas } from "../editor";

const imageScene = () => ({
  elements: [
    API.createElement({
      type: "image",
      id: "local-image",
      fileId: "attachment",
      width: 400,
      height: 200,
      status: "saved",
    }),
  ],
  files: {
    attachment: {
      id: "attachment",
      created: 1,
      mimeType: "image/png",
      dataURL: "data:image/png;base64,AAAA",
    },
  },
  appState: { viewBackgroundColor: "#abcdef" },
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("LocalEditor", () => {
  it("round-trips the host scene and files without reading or overwriting another board", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    // The editor also decodes the external and element link icons on mount.
    mockMultipleHTMLImageElements([
      [16, 16],
      [16, 16],
      [400, 200],
    ]);
    const onChange = vi.fn();
    const scene = imageScene();
    const { container, unmount } = await render(
      <LocalEditor
        autoFocus
        langCode="en"
        theme="light"
        initialData={{ ...scene, scrollToContent: true }}
        onChange={onChange}
      />,
      { localStorageData: { elements: [API.createElement({ id: "other" })] } },
    );

    expect(container.querySelector(".main-menu-trigger")).toBeNull();
    expect(window.h.state.viewBackgroundColor).toBe("#abcdef");
    expect(window.h.elements).toMatchObject([{ id: "local-image" }]);
    API.updateScene({ appState: { viewBackgroundColor: "#112233" } });
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        [expect.objectContaining({ id: "local-image", fileId: "attachment" })],
        expect.objectContaining({
          isLoading: false,
          viewBackgroundColor: "#112233",
        }),
        expect.objectContaining(scene.files),
      ),
    );
    unmount();
    expect(fetch).not.toHaveBeenCalled();
    expect(
      JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS)!),
    ).toMatchObject([{ id: "other" }]);
  });

  it("prevents unsafe navigation while allowing web links", async () => {
    await render(<LocalEditor onChange={vi.fn()} />, {
      localStorageData: { elements: [API.createElement({ id: "other" })] },
    });
    expect(window.h.elements).toEqual([]);
    const open = (link: string) => {
      const event = wrapEvent(EVENT.EXCALIDRAW_LINK, new MouseEvent("click"));
      act(() => {
        window.h.app.props.onLinkOpen!(
          { ...API.createElement({}), link },
          event,
        );
      });
      return event.defaultPrevented;
    };

    expect(open("%2509file:///blocked")).toBe(true);
    expect(open("https://example.com")).toBe(false);
  });

  it("normalizes SVG files on open without writing to the host's records", async () => {
    const scene = imageScene();
    const file = {
      ...scene.files.attachment,
      mimeType: "image/svg+xml",
      dataURL: `data:image/svg+xml;base64,${btoa(
        '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"></svg>',
      )}`,
    };
    const initialData = { ...scene, files: { attachment: file } };
    const original = { ...file };

    await render(<LocalEditor initialData={initialData} onChange={vi.fn()} />);

    const stored = window.h.app.files.attachment;
    expect(atob(stored.dataURL.split(",")[1])).toContain('viewBox="0 0 4 3"');
    expect(stored.version).toBe(2);
    expect(file).toEqual(original);
  });
});

describe("exportBoardCanvas", () => {
  it("renders a bounded preview with its image and scene color", async () => {
    mockMultipleHTMLImageElements([[400, 200]]);
    const scene = imageScene();
    const canvas = await exportBoardCanvas({
      ...scene,
      appState: { ...scene.appState, exportBackground: true },
      maxWidthOrHeight: 256,
      exportPadding: 12,
    });
    expect(canvas.width).toBe(256);
    expect(canvas.height).toBe(140);
    const events = (canvas.getContext("2d") as any).__getEvents();
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "fillStyle",
        props: { value: "#abcdef" },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "drawImage" }),
    );
  });

  it("exports at full size with padding and optional transparency", async () => {
    const canvas = await exportBoardCanvas({
      elements: [API.createElement({ width: 400, height: 200 })],
      files: {},
      appState: { viewBackgroundColor: "#abcdef", exportBackground: false },
      exportPadding: 12,
    });
    expect(canvas.width).toBe(424);
    expect(canvas.height).toBe(224);
    expect((canvas.getContext("2d") as any).__getEvents()).not.toContainEqual(
      expect.objectContaining({
        type: "fillStyle",
        props: { value: "#abcdef" },
      }),
    );
  });
});
