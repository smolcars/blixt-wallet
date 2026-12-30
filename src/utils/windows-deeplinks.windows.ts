import { DeviceEventEmitter, TurboModule, TurboModuleRegistry } from "react-native";
import { getNavigator } from "./navigation";
import { waitUntilTrue } from "./index";

interface Spec extends TurboModule {
  getPendingURLs(): Promise<string[]>;
}
const native = TurboModuleRegistry.getEnforcing<Spec>("BlixtLinking");
let subscription: ReturnType<typeof DeviceEventEmitter.addListener> | undefined;

export function startWindowsDeeplinks(handle: (url: string) => Promise<void>) {
  if (subscription) return;
  let running = false;
  let requested = false;
  const drain = async () => {
    requested = true;
    if (running) return;
    running = true;
    try {
      while (requested) {
        requested = false;
        // Loading replaces itself with Overview; wait so it cannot overwrite
        // the payment screen. Also keep links queued during login/onboarding.
        await waitUntilTrue(() => {
          const nav = getNavigator();
          return (
            !!nav?.isReady() &&
            nav.getRootState().routeNames.includes("Send") &&
            nav.getCurrentRoute()?.name !== "Loading"
          );
        });
        for (const url of await native.getPendingURLs()) {
          try {
            await handle(url);
          } catch (error) {
            console.warn("Could not handle Windows link", error);
          }
        }
      }
    } catch (error) {
      console.warn("Could not handle Windows activation", error);
    } finally {
      running = false;
    }
  };
  subscription = DeviceEventEmitter.addListener("BlixtURLAvailable", () => void drain());
  void drain();
}
