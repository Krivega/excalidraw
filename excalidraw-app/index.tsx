import { getRandomUsername } from "@excalidraw/random-username";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";

import "../excalidraw-app/sentry";

import ExcalidrawApp, { onBeforeInstallPrompt } from "./App";

// the entry's JavaScript and CSS loaded and ran (`scripts/stats/perf.mjs`)
performance.mark("excalidraw:app-start");

window.__EXCALIDRAW_SHA__ = import.meta.env.VITE_APP_GIT_SHA;
const rootElement = document.getElementById("root")!;
const root = createRoot(rootElement);
registerSW();
// Local development exercises the same embedded interface as a host.
const devRoom =
  import.meta.env.DEV && import.meta.env.VITE_APP_DEV_ROOM !== "false";
if (!devRoom) {
  window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
}
root.render(
  <StrictMode>
    {devRoom ? (
      <ExcalidrawApp
        isCollaborating
        username={getRandomUsername()}
        roomId="1111"
        roomKey={
          import.meta.env.VITE_APP_DEV_ROOM_KEY || "sTdLvMC_M3V8_vGa3UVRDg"
        }
        token="sessionId"
        wsServerUrl="ws://localhost:3000"
        wsServerPath={import.meta.env.VITE_APP_HTTP_STORAGE_BACKEND_URL || "/"}
        BACKEND_V2_POST={import.meta.env.VITE_APP_BACKEND_V2_POST_URL || "/"}
        BACKEND_V2_GET={import.meta.env.VITE_APP_BACKEND_V2_GET_URL || "/"}
        HTTP_STORAGE_BACKEND_URL="http://localhost:3000"
        onError={console.error}
      />
    ) : (
      <ExcalidrawApp />
    )}
  </StrictMode>,
);
