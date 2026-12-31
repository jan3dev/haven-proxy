// "Start at sign-in". The OS holds this setting, so it is never saved in our config.
import { app } from "electron";
import { existsSync } from "node:fs";
import { DEFAULT_PORT } from "haven-proxy/server";
import { windowsLauncherPath } from "haven-proxy/daemon";

// A dev run would register electron.exe itself.
export const launchAtLoginAvailable = () => app.isPackaged;

export const launchAtLogin = () => app.isPackaged && app.getLoginItemSettings().openAtLogin;

// Returns a warning to show the user, or null. The CLI's `startup on` registers
// its own launcher, and both together race for the port at each sign-in (the
// loser only shows "CLI instance", but the user should know).
export function setLaunchAtLogin(enabled) {
  if (!launchAtLoginAvailable()) return null;
  app.setLoginItemSettings({ openAtLogin: enabled });
  if (!enabled || process.platform !== "win32" || !existsSync(windowsLauncherPath())) return null;
  return (
    `The haven-proxy CLI also starts at sign-in (${windowsLauncherPath()}). Both try to use ` +
    `port ${DEFAULT_PORT}. Run "haven-proxy startup off" to keep only this app.`
  );
}
