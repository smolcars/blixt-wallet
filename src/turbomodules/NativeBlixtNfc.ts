import type { TurboModule } from "react-native";
import { TurboModuleRegistry } from "react-native";

export interface Spec extends TurboModule {
  isAvailable(): Promise<boolean>;
  // One tap. An empty array means no readable records, null means cancelled.
  readTag(prompt: string): Promise<string[] | null>;
  offerInvoice(invoice: string, expiresAtMs: number): Promise<boolean>;
  stop(): void;
}

export default TurboModuleRegistry.get<Spec>("BlixtNfc");
