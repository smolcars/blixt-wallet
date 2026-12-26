import { Linking } from "react-native";
import NativeBlixtTools from "../turbomodules/NativeBlixtTools";
import { IS_ELECTROBUN, PLATFORM } from "./constants";

export const hasAppDataDirectory = PLATFORM !== "web" || IS_ELECTROBUN;
export const canOpenAppDataDirectory = PLATFORM === "windows" || PLATFORM === "macos";

export async function getAppDataPath(): Promise<string> {
  const path = await NativeBlixtTools.getAppFolderPath();
  // Apple's native method returns a file URL; clipboard users need a filesystem path.
  return path.startsWith("file://") ? decodeURIComponent(new URL(path).pathname) : path;
}

export async function openAppDataDirectory(): Promise<void> {
  if (PLATFORM === "windows" && NativeBlixtTools.openAppFolder) {
    if (!await NativeBlixtTools.openAppFolder()) throw new Error("Unable to open data folder");
  } else if (PLATFORM === "macos") {
    const path = await getAppDataPath();
    await Linking.openURL("file://" + path.split("/").map(encodeURIComponent).join("/"));
  } else {
    throw new Error("Opening the data folder is unavailable on this platform");
  }
}
