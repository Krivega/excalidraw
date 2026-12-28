import { FONT_FAMILY } from "@excalidraw/common";
import { syncInvalidIndices } from "@excalidraw/element";
import { getLanguage, t } from "@excalidraw/excalidraw/i18n";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { render, waitFor } from "@excalidraw/excalidraw/tests/test-utils";
import { vi } from "vitest";

import ExcalidrawApp from "../App";
import { STORAGE_KEYS } from "../app_constants";

const props = {
  username: "host-user",
  langCode: "en",
  BACKEND_V2_GET: "",
  BACKEND_V2_POST: "",
  HTTP_STORAGE_BACKEND_URL: "",
  onError: vi.fn(),
};

describe("embedded app", () => {
  const hostUrl = window.location.href;

  afterEach(() => {
    window.history.replaceState({}, "", hostUrl);
    vi.unstubAllGlobals();
  });

  it("uses the host props without interpreting or rewriting the host URL", async () => {
    const hash = "#url=https://example.com/other.excalidraw";
    const query = "?addLibrary=https://example.com/library";
    window.history.replaceState({}, "", query + hash);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    const { rerender, container } = await render(<ExcalidrawApp {...props} />);
    expect(window.location.hash).toEqual(hash);
    expect(window.location.search).toEqual(query);
    expect(fetch).not.toHaveBeenCalled();
    expect(window.collab.getUsername()).toBe(props.username);
    expect(window.h.state.currentItemFontFamily).toBe(FONT_FAMILY.Virgil);
    expect(container.querySelector(".main-menu-trigger")).toBeNull();
    expect(container.querySelector('a[href^="https://"]')).toBeNull();
    const englishLabel = t("toolBar.hand");

    const editor = window.h.app;
    rerender(
      <ExcalidrawApp
        {...props}
        langCode="fr-FR"
        username="new-user"
        onError={vi.fn()}
      />,
    );
    await waitFor(() => expect(t("toolBar.hand")).not.toBe(englishLabel));
    expect(getLanguage().code).toBe("fr-FR");
    expect(window.collab.getUsername()).toBe("new-user");
    expect(localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_COLLAB)).toBeNull();
    expect(window.h.app).toBe(editor);
    rerender(<ExcalidrawApp {...props} />);
    await waitFor(() => expect(t("toolBar.hand")).toBe(englishLabel));
    expect(getLanguage().code).toBe("en");
  });

  it("rejects an encoded non-web scene URL before making any request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await render(
      <ExcalidrawApp {...props} externalUrl="%2509file:///blocked" />,
      {
        localStorageData: {
          elements: [
            API.createElement({
              type: "rectangle",
              id: "original",
              width: 10,
              height: 10,
            }),
          ],
        },
      },
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(window.h.state.errorMessage).toBe(t("alerts.invalidSceneUrl"));
    expect(window.h.elements).toMatchObject([{ id: "original" }]);
  });

  it("flushes the last local change when the host unmounts the editor", async () => {
    const { unmount } = await render(<ExcalidrawApp {...props} />);
    API.updateScene({
      elements: syncInvalidIndices([
        API.createElement({
          type: "rectangle",
          id: "local",
          width: 25,
          height: 25,
        }),
      ]),
    });
    unmount();
    expect(
      JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS)!),
    ).toMatchObject([{ id: "local" }]);
  });
});
