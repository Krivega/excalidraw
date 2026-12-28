/** A portable drawing. Personal editor state is never sent to the room. */
export type BoardScene = {
  elements: readonly unknown[];
  appState?: { viewBackgroundColor?: string };
  files: Readonly<Record<string, unknown>>;
};

/** Valid for one connection only. A boolean indicates whether the room has content. */
export interface RoomImportAPI {
  read(): boolean | "loading" | "unavailable";
  subscribe(notify: () => void): () => void;
  /** Refresh before confirming replacement. Use the same signal for insert. */
  refresh(signal: AbortSignal): Promise<void>;
  /** Replace the current drawing with an independent copy. */
  insert(scene: BoardScene, signal: AbortSignal): Promise<void>;
}
