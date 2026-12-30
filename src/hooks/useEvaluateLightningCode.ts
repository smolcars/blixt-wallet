import { Alert } from "../utils/alert";
import { Chain } from "../utils/build";
import { getLnurlProtocol } from "../utils/lnurl";
import { useStoreActions } from "../state/store";
import type { PreparedPayment } from "../state/Send";

type EvaluateLightningCodeResponse =
  | { type: "BOLT11"; payment: PreparedPayment }
  | {
      type: "LNURLChannelRequest" | "LNURLAuthRequest" | "LNURLWithdrawRequest" | "LNURLPayRequest";
    }
  | null;

export default function useEvaluateLightningCode() {
  const preparePayment = useStoreActions((store) => store.send.preparePayment);
  const setLNUrl = useStoreActions((store) => store.lnUrl.setLNUrl);
  const resolveLightningAddress = useStoreActions((store) => store.lnUrl.resolveLightningAddress);
  const lnUrlClear = useStoreActions((store) => store.lnUrl.clear);

  return async (code: string, errorPrefix: string): Promise<EvaluateLightningCodeResponse> => {
    code = code.toLowerCase();
    code = code.replace("lightning:", "");

    // Check LNURL fallback scheme
    // https://github.com/fiatjaf/lnurl-rfc/blob/luds/01.md#fallback-scheme
    var res = /^(http.*[&?]lightning=)?((lnurl|lnbc|lntb)([0-9]{1,}[a-z0-9]+){1})/.exec(code);
    if (res) {
      code = res[2];
    }

    if (code.includes("lightning=")) {
      code = code.split("lightning=")[1] ?? "";
      code = code.split("&")[0] ?? "";
    }

    // Check for lnurl
    if (code.startsWith("lnurl") || code.startsWith("keyauth")) {
      console.log("LNURL");
      try {
        let type: string;
        if (
          code.startsWith("lnurlp://") ||
          code.startsWith("lnurlw:") ||
          code.startsWith("lnurlc:")
        ) {
          const target = code.substring(9).split(/[\s&]/)[0];
          code = `${getLnurlProtocol(target, Chain)}://${target}`;
          type = await setLNUrl({ url: code });
        } else if (code.startsWith("keyauth://")) {
          const target = code.substring(10).split(/[\s&]/)[0];
          code = `${getLnurlProtocol(target, Chain)}://${target}`;
          type = await setLNUrl({ url: code });
        } else {
          type = await setLNUrl({ bech32data: code });
        }

        if (type === "channelRequest") {
          return { type: "LNURLChannelRequest" };
        } else if (type === "login") {
          return { type: "LNURLAuthRequest" };
        } else if (type === "withdrawRequest") {
          return { type: "LNURLWithdrawRequest" };
        } else if (type === "payRequest") {
          return { type: "LNURLPayRequest" };
        } else {
          console.log("Unknown lnurl request: " + type);
          Alert.alert(`Unsupported LNURL request: ${type}`, undefined, [
            { text: "OK", onPress: () => {} },
          ]);
          lnUrlClear();
        }
      } catch (e: any) {
        Alert.alert(`${e.message}`, undefined, [{ text: "OK", onPress: () => {} }]);
      }
    } else if (code.includes("@")) {
      if (await resolveLightningAddress(code)) {
        return { type: "LNURLPayRequest" };
      }
    } else {
      try {
        const payment = await preparePayment({ paymentRequestStr: code });
        return { type: "BOLT11", payment };
      } catch (error: any) {
        await Alert.promiseAlert(`${errorPrefix}: ${error.message}`, undefined, [{ text: "OK" }]);
      }
    }
    return null;
  };
}
