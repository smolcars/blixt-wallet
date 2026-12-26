import AsyncStorage from "@react-native-async-storage/async-storage";

// Windows and Electrobun still expose the v2 batch API. Keep one call site
// while allowing the mobile/macOS package to use its native v3 operation.
export function setMany(values: Record<string, string>): Promise<void> {
  const storage = AsyncStorage as unknown as {
    setMany?: (values: Record<string, string>) => Promise<void>;
    multiSet: (entries: [string, string][]) => Promise<void>;
  };
  return storage.setMany ? storage.setMany(values) : storage.multiSet(Object.entries(values));
}
