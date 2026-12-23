import { useLayoutEffect, useRef, useState } from "react";
import { AppState, DeviceEventEmitter, Platform } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import { lookupInvoice } from "react-native-turbo-lnd";
import { Invoice_InvoiceState } from "react-native-turbo-lnd/protos/lightning_pb";

import { useStoreState } from "../state/store";
import { hexToUint8Array } from "../utils";
import type { ITransaction } from "../storage/database/transaction";
import type { Spec } from "../turbomodules/NativeBlixtNfc";

const nfc: Spec | null =
  Platform.OS === "android" || Platform.OS === "ios"
    ? require("../turbomodules/NativeBlixtNfc").default
    : null;

function useNfcAvailable(active: boolean) {
  const focused = useIsFocused();
  const loggedIn = useStoreState((store) => store.security.loggedIn);
  const [foreground, setForeground] = useState(AppState.currentState !== "background");
  const [windowFocused, setWindowFocused] = useState(true);
  const [available, setAvailable] = useState(false);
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
  const enabled = active && focused && loggedIn && foreground && windowFocused;
  useLayoutEffect(() => {
    if (!nfc || !enabled) return;
    let generation = 0;
    const check = async () => {
      const request = ++generation;
      const supported = await nfc.isAvailable().catch(() => false);
      if (request === generation) setAvailable(supported);
    };
    const adapter =
      Platform.OS === "android" && DeviceEventEmitter.addListener("blixtNfcAdapterChanged", check);
    void check();
    return () => {
      generation++;
      if (adapter) adapter.remove();
      setAvailable(false);
    };
  }, [enabled]);
  return enabled && available;
}

const CHECK_INTERVAL_MS = 2000;

export function useNfcInvoice(transaction?: ITransaction) {
  const invoice = transaction?.status === "OPEN" ? transaction.paymentRequest : undefined;
  const rHash = transaction?.rHash;
  const expiresAt = Number(transaction?.expire) * 1000;
  const available = useNfcAvailable(Platform.OS === "android" && !!invoice && !!rHash);
  const [offered, setOffered] = useState(false);

  useLayoutEffect(() => {
    if (!nfc || !available || !invoice || !rHash || !(expiresAt > Date.now())) return;
    let current = true;
    let checking = false;
    let nextCheck = 0;
    let validUntil = expiresAt;
    const stop = () => {
      if (!current) return;
      clearInterval(timer);
      current = false;
      setOffered(false);
      nfc.stop();
    };

    // The transaction subscription may miss settlement. Bound each native
    // offer from the start of its lookup, even if LND or JS later stalls.
    const refresh = async () => {
      const now = Date.now();
      if (now >= validUntil) return stop();
      if (checking || now < nextCheck) return;
      checking = true;
      nextCheck = now + CHECK_INTERVAL_MS;
      const until = Math.min(expiresAt, now + 2 * CHECK_INTERVAL_MS);
      try {
        const result = await lookupInvoice({ rHash: hexToUint8Array(rHash) });
        if (!current) return;
        if (
          result.state !== Invoice_InvoiceState.OPEN ||
          result.paymentRequest !== invoice ||
          Date.now() >= until
        )
          return stop();
        const ok = await nfc.offerInvoice(invoice, until);
        if (!current) return;
        if (!ok) return stop();
        validUntil = until;
        setOffered(true);
      } catch {
        stop();
      } finally {
        checking = false;
      }
    };
    const timer = setInterval(refresh, 1000);
    void refresh();
    return stop;
  }, [available, invoice, rHash, expiresAt]);
  return offered;
}

export function useNfcReader(active: boolean, onRead: (records: string[]) => void) {
  // The iPhone sheet stays open while the camera is paused for its read.
  const available = useNfcAvailable(Platform.OS === "ios" || active);
  const callback = useRef(onRead);
  useLayoutEffect(() => {
    callback.current = onRead;
  }, [onRead]);

  useLayoutEffect(() => {
    if (!nfc || !available) return;
    let current = true;
    if (Platform.OS === "android") {
      void nfc
        .readTag("")
        .then((records) => {
          if (current && records) callback.current(records);
        })
        .catch(() => {});
    }
    return () => {
      current = false;
      nfc.stop();
    };
  }, [available]);

  return active && available ? nfc : null;
}
