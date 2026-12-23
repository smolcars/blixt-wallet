import { useLayoutEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { useIsFocused } from "@react-navigation/native";

import { useStoreState } from "../state/store";
import type { ITransaction } from "../storage/database/transaction";
import type { Spec } from "../turbomodules/NativeBlixtNfc";

const nfc: Spec | null =
  Platform.OS === "android" || Platform.OS === "ios"
    ? require("../turbomodules/NativeBlixtNfc").default
    : null;

function useNfcForeground() {
  const focused = useIsFocused();
  const loggedIn = useStoreState((store) => store.security.loggedIn);
  const [foreground, setForeground] = useState(AppState.currentState !== "background");
  const [windowFocused, setWindowFocused] = useState(true);
  useLayoutEffect(() => {
    if (!nfc) return;
    const change = AppState.addEventListener("change", (state) => {
      // Apple's scan sheet can temporarily make the app inactive.
      setForeground(state !== "background");
    });
    // Quick Settings can toggle NFC without pausing the Android activity.
    const blur =
      Platform.OS === "android" && AppState.addEventListener("blur", () => setWindowFocused(false));
    const focus =
      Platform.OS === "android" && AppState.addEventListener("focus", () => setWindowFocused(true));
    return () => {
      change.remove();
      if (blur) blur.remove();
      if (focus) focus.remove();
    };
  }, []);
  return focused && loggedIn && foreground && windowFocused;
}

export function useNfcInvoice(transaction?: ITransaction) {
  const foreground = useNfcForeground();
  const invoice = transaction?.status === "OPEN" ? transaction.paymentRequest : undefined;
  const expiresAt = Number(transaction?.expire) * 1000;
  const [offered, setOffered] = useState(false);

  useLayoutEffect(() => {
    if (!nfc || Platform.OS !== "android" || !foreground || !invoice || expiresAt <= Date.now())
      return;
    let current = true;
    // Match the QR countdown, including custom expiries longer than a single JS timeout.
    const timer = setInterval(() => {
      if (Date.now() < expiresAt) return;
      clearInterval(timer);
      current = false;
      setOffered(false);
      nfc.stop();
    }, 1000);
    void nfc
      .offerInvoice(invoice, expiresAt)
      .catch(() => false)
      .then((ok) => {
        if (current) setOffered(ok);
      });
    return () => {
      current = false;
      clearInterval(timer);
      setOffered(false);
      nfc.stop();
    };
  }, [foreground, invoice, expiresAt]);
  return offered;
}

export function useNfcReader(active: boolean, onRead: (records: string[]) => void) {
  const foreground = useNfcForeground();
  const [available, setAvailable] = useState(false);
  const callback = useRef(onRead);
  useLayoutEffect(() => {
    callback.current = onRead;
  }, [onRead]);

  // The iPhone sheet stays open while the camera is paused for its read.
  const enabled = foreground && (Platform.OS === "ios" || active);
  useLayoutEffect(() => {
    if (!nfc || !enabled) return;
    let current = true;
    void nfc
      .isAvailable()
      .catch(() => false)
      .then(async (supported) => {
        if (!current || !supported) return;
        setAvailable(true);
        if (Platform.OS === "android") {
          const records = await nfc.readTag("").catch(() => null);
          if (!current) return;
          setAvailable(false);
          if (records) callback.current(records);
        }
      });
    return () => {
      current = false;
      setAvailable(false);
      nfc.stop();
    };
  }, [enabled]);

  return active && available ? nfc : null;
}
