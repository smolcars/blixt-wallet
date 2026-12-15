import type { TurboModule } from "react-native";
import { TurboModuleRegistry } from "react-native";
import { i18n } from "../i18n/i18n";

interface WindowsLifecycle extends TurboModule {
  setLndRpcReady(
    ready: boolean,
    stoppingTitle: string,
    slowTitle: string,
    failedTitle: string,
  ): boolean;
}

const lifecycle = TurboModuleRegistry.getEnforcing<WindowsLifecycle>("WindowsLifecycle");

export function setWindowLndRpcReady(ready: boolean): void {
  const title = (key: string, defaultValue: string) =>
    `Blixt Wallet — ${i18n.t(`windowShutdown.${key}`, { ns: "common", defaultValue })}`;
  lifecycle.setLndRpcReady(
    ready,
    title("stopping", "Shutting down LND…"),
    title("waiting", "Still waiting for LND to shut down…"),
    title("failed", "Could not stop LND. Close again to retry."),
  );
}
