import { useEffect, useState } from "react";
import { Clipboard as NativeClipboard } from "react-native";
import BlixtTools from "../turbomodules/NativeBlixtTools";

type ClipboardListener = (content: string) => void;

const listeners = new Set<ClipboardListener>();

const Clipboard = {
  async getString() {
    if (!BlixtTools.getClipboardString) {
      throw new Error("Rebuild the Windows app to enable safe clipboard reads.");
    }
    return await BlixtTools.getClipboardString();
  },
  setString(content: string) {
    NativeClipboard.setString(content);
    listeners.forEach((listener) => listener(content));
  },
  async hasString() {
    return (await Clipboard.getString()).length > 0;
  },
  addListener(listener: ClipboardListener) {
    listeners.add(listener);

    return {
      remove() {
        listeners.delete(listener);
      },
    };
  },
  removeAllListeners() {
    listeners.clear();
  },
};

export const useClipboard = () => {
  const [content, setContent] = useState("");

  useEffect(() => {
    Clipboard.getString().then(setContent, () => setContent(""));

    const subscription = Clipboard.addListener(setContent);
    return () => {
      subscription.remove();
    };
  }, []);

  return [content, Clipboard.setString] as const;
};

export default Clipboard;
