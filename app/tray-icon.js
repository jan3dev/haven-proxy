// Tray icon: the Haven logomark. Full-strength while the proxy runs, dimmed
// while it is stopped, and with a dot when the user must act (see iconVariant
// in tray-view.js). The PNGs live in tray-icons.generated.js as base64 (run
// scripts/make-icons.mjs to rebuild them from build/haven-logomark.svg) so
// there are no asset-path or asar concerns.
import { nativeImage, nativeTheme } from "electron";
import { TRAY_ICONS } from "./tray-icons.generated.js";

const isMac = process.platform === "darwin";

/** @param {"running" | "stopped" | "attention"} variant */
export function trayIcon(variant) {
  // macOS tints a template image to match the menu bar, so ship the black
  // glyph and let it invert itself. Elsewhere nothing tints for us: the tray
  // follows the system theme, so pick the contrasting glyph ourselves.
  const color = !isMac && nativeTheme.shouldUseDarkColors ? "white" : "black";
  const png = TRAY_ICONS[color][variant];

  const image = nativeImage.createFromDataURL(`data:image/png;base64,${png[1]}`);
  image.addRepresentation({ scaleFactor: 2, dataURL: `data:image/png;base64,${png[2]}` });
  if (isMac) image.setTemplateImage(true);
  return image;
}
