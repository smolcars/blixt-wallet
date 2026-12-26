import { NativeSyntheticEvent, Platform } from "react-native";

// Capture before focused controls handle Enter themselves (or swallow Escape).
export function helperWindowKeyboard(confirm: () => void, cancel?: () => void) {
  if (Platform.OS !== "windows") return {};
  return {
    keyDownEvents: [
      { code: "Enter", handledEventPhase: 1 },
      { code: "NumpadEnter", handledEventPhase: 1 },
      ...(cancel ? [{ code: "Escape", handledEventPhase: 1 }] : []),
    ],
    onKeyDownCapture: (event: NativeSyntheticEvent<{ key: string }>) => {
      if (["Enter", "\u2028"].includes(event.nativeEvent.key)) {
        event.stopPropagation();
        confirm();
      } else if (event.nativeEvent.key === "Escape" && cancel) {
        event.stopPropagation();
        cancel();
      }
    },
  };
}
