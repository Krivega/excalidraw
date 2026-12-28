import { useRef } from "react";

import { isElementLink } from "@excalidraw/element";
import { Excalidraw, exportScene } from "@excalidraw/excalidraw";
import { t } from "@excalidraw/excalidraw/i18n";

import type { ExportSceneData } from "@excalidraw/excalidraw";
import type {
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";

import { preventInvalidLinkOpen } from "./data/url";

import type { BoardScene } from "./boardTypes";

export type { BoardScene } from "./boardTypes";

export type LocalEditorProps = {
  autoFocus?: boolean;
  theme?: "light" | "dark";
  isLaserPointerButton?: boolean;
  langCode?: string;
  initialData?: BoardScene & { scrollToContent?: boolean };
  /** Full scene objects are passed through. Round-trip them without stripping fields. */
  onChange: (
    elements: readonly { id: string; version: number; isDeleted?: boolean }[],
    state: { isLoading: boolean; viewBackgroundColor: string },
    files: Record<string, { dataURL: string; mimeType: string }>,
  ) => void;
};

/** The host owns the document. No App storage, URL routing or collaboration. */
export const LocalEditor = ({
  initialData,
  autoFocus,
  theme,
  langCode,
  isLaserPointerButton = false,
  onChange,
}: LocalEditorProps) => {
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  return (
    <Excalidraw
      onExcalidrawAPI={(instance) => {
        api.current = instance;
      }}
      initialData={initialData as ExcalidrawInitialDataState | undefined}
      autoFocus={autoFocus}
      theme={theme}
      langCode={langCode}
      showDeprecatedFonts
      UIOptions={{ hideExternalTools: true, isLaserPointerButton }}
      onChange={onChange}
      onLinkOpen={({ link }, event) => {
        if (preventInvalidLinkOpen(link, event)) {
          api.current?.setToast({ message: t("alerts.invalidLink") });
        } else if (link && isElementLink(link)) {
          event.preventDefault();
          api.current?.setViewport({
            target: link,
            fit: "scale-down",
            animation: true,
          });
        }
      }}
    />
  );
};

export type BoardCanvasOptions = BoardScene & {
  appState?: { exportBackground?: boolean };
  maxWidthOrHeight?: number;
  exportPadding?: number;
};

export const exportBoardCanvas = ({
  elements,
  files,
  appState,
  maxWidthOrHeight,
  exportPadding,
}: BoardCanvasOptions): Promise<HTMLCanvasElement> =>
  exportScene({
    type: "canvas",
    // The editor and exportScene both restore serialized elements internally.
    data: { elements, files } as ExportSceneData,
    config: {
      canvasBackgroundColor:
        appState?.exportBackground === false
          ? false
          : appState?.viewBackgroundColor,
      maxWidthOrHeight,
      padding: exportPadding,
    },
  });
