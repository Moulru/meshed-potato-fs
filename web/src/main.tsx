import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Browser } from "./Browser";
import { Backdrop } from "./Settings";
import "./style.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Backdrop />
    <Browser />
  </StrictMode>,
);

// Lets the page open even when the computer it came from is off. The desktop
// app always opens the page of its own computer, so it has no use for this.
if (import.meta.env.PROD && !navigator.userAgent.includes("Electron")) void navigator.serviceWorker?.register("/sw.js");
