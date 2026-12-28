import { vi } from "vitest";

import {
  getValidatedExternalSceneUrl,
  getValidatedLink,
  preventInvalidLinkOpen,
} from "../data/url";

const ENCODED_FILE_LINKS = [
  "%09file:///etc/hosts",
  "%0Afile:///etc/hosts",
  "%0Dfile:///etc/hosts",
  "%0D%0Afile:///etc/hosts",
  "%00file:///etc/hosts",
  "%1Bfile:///etc/hosts",
  "%1B[31mfile:///etc/hosts",
  "%1B[0mfile:///etc/hosts",
  "file%1B[0m:///etc/hosts",
  "%20file:///etc/hosts",
  "%C2%A0file:///etc/hosts",
  "%E2%80%8Bfile:///etc/hosts",
  "%E2%80%89file:///etc/hosts",
  "%E3%80%80file:///etc/hosts",
];

describe("external URL validation", () => {
  it.each([
    "https://example.com/scene",
    "http://example.com/scene",
    "/local-scene",
    "#local-element",
    "//example.com/scene",
  ])("allows web URL %s", (url) => {
    expect(getValidatedLink(url)).not.toBeNull();
  });

  it.each([
    "https://example.com/scene%20name",
    "https://example.com/%D1%81%D1%86%D0%B5%D0%BD%D0%B0",
    "https://example.com/progress/100%25",
    "/%D1%81%D1%86%D0%B5%D0%BD%D0%B0",
  ])("allows safe percent-encoded web URL %s", (url) => {
    expect(getValidatedLink(url)).toBe(url);
  });

  it.each([
    // eslint-disable-next-line no-script-url
    "javascript:alert(document.domain)",
    // eslint-disable-next-line no-script-url
    "java\nscript:alert(document.domain)",
    "data:text/html,<script>alert(document.domain)</script>",
    "vbscript:msgbox(document.domain)",
    "file:///etc/passwd",
    "ftp://example.com/scene",
    "blob:https://example.com/id",
    "about:blank",
    "mailto:test@example.com",
    "http://[invalid",
  ])("blocks unsupported or malformed URL %s", (url) => {
    expect(getValidatedLink(url)).toBeNull();
  });

  it.each(ENCODED_FILE_LINKS)(
    "blocks encoded file URL canonicalization bypass %s",
    (url) => {
      const preventDefault = vi.fn();

      expect(getValidatedLink(url)).toBeNull();
      expect(getValidatedExternalSceneUrl(url)).toBeNull();
      expect(preventInvalidLinkOpen(url, { preventDefault })).toBe(true);
      expect(preventDefault).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["%2509file:///etc/hosts", "%25E2%2580%258Bfile:///etc/hosts"])(
    "blocks repeatedly encoded file URL %s",
    (url) => {
      expect(getValidatedLink(url)).toBeNull();
    },
  );

  it("fails closed when the URL exceeds the canonicalization limit", () => {
    let url = "\tfile:///etc/hosts";
    for (let pass = 0; pass < 6; pass++) {
      url = encodeURIComponent(url);
    }

    expect(getValidatedLink(url)).toBeNull();
  });

  it("decodes and validates an external scene URL before fetching it", () => {
    expect(
      getValidatedExternalSceneUrl(
        encodeURIComponent("https://example.com/scene.excalidraw"),
      ),
    ).toBe("https://example.com/scene.excalidraw");

    expect(
      getValidatedExternalSceneUrl(
        // eslint-disable-next-line no-script-url
        encodeURIComponent("javascript:alert(document.domain)"),
      ),
    ).toBeNull();
    expect(getValidatedExternalSceneUrl("%E0%A4%A")).toBeNull();
  });

  it("prevents navigation for a blocked canvas link", () => {
    const preventDefault = vi.fn();

    expect(preventInvalidLinkOpen("about:blank", { preventDefault })).toBe(
      true,
    );
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it("keeps navigation enabled for an HTTPS canvas link", () => {
    const preventDefault = vi.fn();

    expect(
      preventInvalidLinkOpen("https://example.com", { preventDefault }),
    ).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
