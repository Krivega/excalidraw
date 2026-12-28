import type { ExcalidrawElement } from "@excalidraw/element/types";

export const isRoomColor = (
  value: unknown,
  css?: typeof CSS,
): value is string =>
  typeof value === "string" &&
  (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value) ||
    !!css?.supports?.("color", value));

export const roomBackground = (
  elements: readonly ExcalidrawElement[],
  css?: typeof CSS,
) => {
  for (const element of elements) {
    const color = element.customData?.vinteoBoardBackground;
    if (!element.isDeleted && isRoomColor(color, css)) {
      return { viewBackgroundColor: color };
    }
  }
  return undefined;
};

// Older clients store only elements. Carry the color on subsequent strokes even
// when the last original element is removed. Never mutate the editor's scene.
export const withRoomBackground = <T extends ExcalidrawElement>(
  elements: readonly T[],
  state: { viewBackgroundColor: string },
): readonly T[] => {
  const color =
    roomBackground(elements)?.viewBackgroundColor ?? state.viewBackgroundColor;
  if (!color || color === "#ffffff") {
    return elements;
  }
  return elements.map((element) =>
    element.isDeleted || element.customData?.vinteoBoardBackground
      ? element
      : {
          ...element,
          customData: { ...element.customData, vinteoBoardBackground: color },
        },
  );
};
