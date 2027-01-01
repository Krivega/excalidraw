import { vi } from "vitest";

// jsdom has no image decoder. Keep the rendered pixels distinct from the input.
export const renderedImage = "data:image/png;base64,cGl4ZWxz";

export const mockRoomImage = () => {
  const view = document.defaultView!;
  const OriginalImage = view.Image;
  const decoder = vi.spyOn(view, "Image").mockImplementation(() => {
    const image = Object.defineProperties(new OriginalImage(), {
      naturalWidth: { value: 40 },
      naturalHeight: { value: 40 },
      decode: { value: async () => {} },
    });
    queueMicrotask(() => image.onload?.(new view.Event("load")));
    return image;
  });
  const encoder = vi
    .spyOn(HTMLCanvasElement.prototype, "toDataURL")
    .mockReturnValue(renderedImage);
  return () => {
    decoder.mockRestore();
    encoder.mockRestore();
  };
};
