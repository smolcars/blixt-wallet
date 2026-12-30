import { TurboModule, TurboModuleRegistry } from "react-native";

// Windows-only attributed C++ module. Deliberately outside the shared codegen
// directory: Android and Apple continue using react-native-keychain.
interface Spec extends TurboModule {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export default TurboModuleRegistry.getEnforcing<Spec>("BlixtKeystore");
