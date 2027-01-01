import React, { useState } from "react";
import {
  StyleSheet,
  Share,
  Platform,
  LayoutAnimation,
  ScrollView,
  TouchableOpacity,
} from "react-native";
import DialogAndroid from "react-native-dialogs";
import Clipboard from "@react-native-clipboard/clipboard";
import { Card, Text, CardItem, H1, View, Icon } from "native-base";
import { Button } from "../components/Button";
import { fromUnixTime } from "date-fns";
import MapView, { PROVIDER_DEFAULT, Marker } from "react-native-maps";

import Blurmodal from "../components/BlurModal";
import QrCode from "../components/QrCode";
import {
  capitalize,
  formatISO,
  decryptLNURLPayAesTagMessage,
  toast,
  bytesToHexString,
} from "../utils";
import { formatBitcoin } from "../utils/bitcoin-units";
import { useStoreState, useStoreActions } from "../state/store";
import { useNfcInvoice } from "../hooks/useNfc";
import { extractDescription } from "../utils/NameDesc";
import { smallScreen } from "../utils/device";
import CopyAddress from "../components/CopyAddress";
import { MapStyle } from "../utils/google-maps";
import TextLink from "../components/TextLink";
import { ITransaction } from "../storage/database/transaction";
import { blixtTheme } from ".././native-base-theme/variables/commonColor";
import { PLATFORM } from "../utils/constants";
import { Chain } from "../utils/build";
import { extractZapRequestMetadata } from "../utils/nostr";
import { Alert } from "../utils/alert";

import { useTranslation } from "react-i18next";
import { namespaces } from "../i18n/i18n.constants";

const durationAsSeconds = (n: number) => `${(n / 1000).toFixed(2)}s`;

interface IMetaDataProps {
  title: string;
  data: string;
  url?: string;
}
function MetaData({ title, data, url }: IMetaDataProps) {
  return (
    <Text
      style={style.detailText}
      onPress={() => {
        Clipboard.setString(data);
        toast("Copied to clipboard", undefined, "warning");
      }}
    >
      <Text style={{ fontWeight: "bold" }}>
        {title}:{"\n"}
      </Text>
      {!url && data}
      {url && <TextLink url={url}>{data}</TextLink>}
    </Text>
  );
}

function MetaDataLightningAddress({ title, data: lightningAddress, url }: IMetaDataProps) {
  const getContactByLightningAddress = useStoreState(
    (actions) => actions.contacts.getContactByLightningAddress,
  );
  const syncContact = useStoreActions((actions) => actions.contacts.syncContact);

  const promptLightningAddressContact = () => {
    if (!lightningAddress) {
      return;
    }

    if (getContactByLightningAddress(lightningAddress)) {
      Alert.alert("", `${lightningAddress} is in your contact list!`);
    } else {
      Alert.alert(
        "Add to Contact List",
        `Would you like to add ${lightningAddress} to your contact list?`,
        [
          {
            text: "No",
            style: "cancel",
          },
          {
            text: "Yes",
            style: "default",
            onPress: async () => {
              const domain = lightningAddress.split("@")[1] ?? "";
              syncContact({
                type: "PERSON",
                domain,
                lnUrlPay: null,
                lnUrlWithdraw: null,
                lightningAddress: lightningAddress,
                lud16IdentifierMimeType: "text/identifier",
                note: "",
                label: null,
              });
            },
          },
        ],
      );
    }
  };

  return (
    <Text
      style={[style.detailText, {}]}
      onPress={() => {
        Clipboard.setString(lightningAddress);
        toast("Copied to clipboard", undefined, "warning");
      }}
    >
      <Text style={{ fontWeight: "bold" }}>
        {title}:{"\n"}
      </Text>
      {lightningAddress}
      <TouchableOpacity
        onPress={promptLightningAddressContact}
        style={{ justifyContent: "center", paddingLeft: 10, paddingRight: 15 }}
      >
        <Icon
          onPress={promptLightningAddressContact}
          style={{ fontSize: 22, marginBottom: -6 }}
          type="AntDesign"
          name={getContactByLightningAddress(lightningAddress) !== undefined ? "check" : "adduser"}
        />
      </TouchableOpacity>
    </Text>
  );
}

export interface ITransactionDetailsProps {
  navigation: any;
  route: any;
}
export default function TransactionDetails({ route, navigation }: ITransactionDetailsProps) {
  const t = useTranslation(namespaces.transactionDetails).t;
  const rHash: string = route.params.rHash;
  const transaction = useStoreState((store) => store.transaction.getTransactionByRHash(rHash));
  const checkOpenTransactions = useStoreActions((store) => store.transaction.checkOpenTransactions);
  const cancelInvoice = useStoreActions((store) => store.receive.cancelInvoice);
  const bitcoinUnit = useStoreState((store) => store.settings.bitcoinUnit);
  const transactionGeolocationMapStyle = useStoreState(
    (store) => store.settings.transactionGeolocationMapStyle,
  );
  const [mapActive, setMapActive] = useState(false);
  const [retryingZapReceipt, setRetryingZapReceipt] = useState(false);
  const syncTransaction = useStoreActions((store) => store.transaction.syncTransaction);
  const publishZapReceipt = useStoreActions((store) => store.lightningBox.publishZapReceipt);

  const [currentScreen, setCurrentScreen] = useState<"Overview" | "Map">("Overview");
  const showInvoiceQr = transaction?.status === "OPEN" && transaction.type !== "LNURL";
  const offeringNfc = useNfcInvoice(
    currentScreen === "Overview" && showInvoiceQr && transaction.valueMsat >= 0
      ? transaction
      : undefined,
  );

  if (!transaction) {
    console.log("No transaction");
    return <></>;
  }

  const { name, description } = extractDescription(transaction.description);
  const nostrZapMetadata = extractZapRequestMetadata(transaction.nostrZapRequest, Chain);
  const canRetryZapReceipt =
    transaction.status === "SETTLED" &&
    !!transaction.nostrZapRequest &&
    transaction.nostrZapReceiptStatus !== "PUBLISHED";

  const onPressRetryZapReceipt = async () => {
    if (!transaction.nostrZapRequest || retryingZapReceipt) {
      return;
    }
    setRetryingZapReceipt(true);
    try {
      const published = await publishZapReceipt({
        rHash: transaction.rHash,
        rawZapRequestJson: transaction.nostrZapRequest,
        paymentRequest: transaction.paymentRequest,
        preimageHex: bytesToHexString(transaction.preimage),
        settleDate: Number(transaction.date),
      });
      toast(
        t(published ? "nostrZap.retrySuccess" : "nostrZap.retryFailed"),
        undefined,
        published ? "success" : "danger",
      );
    } finally {
      setRetryingZapReceipt(false);
    }
  };

  const onQrPress = async () => {
    await Share.share({
      message: "lightning:" + transaction.paymentRequest,
    });
  };

  const onPaymentRequestTextPress = () => {
    Clipboard.setString(transaction.paymentRequest);
    toast(t("msg.clipboardCopy", { ns: namespaces.common }), undefined, "warning");
  };

  const onPressCancelInvoice = async () => {
    // There's a LayoutAnimation.configureNext() in the Transaction store
    // to animate the removal of the invoice if hideArchivedInvoices is `true`.
    // React Native cannot figure out which component(s) should have an
    // animation as both the navigation will pop and the invoice
    // will be removed at approximately the same time.
    // So we delay the cancellation for 35ms.
    setTimeout(async () => {
      await cancelInvoice({ rHash: transaction.rHash });
      await checkOpenTransactions();
    }, 35);
    navigation.pop();
  };

  const onPressSetNote = async () => {
    if (PLATFORM === "android") {
      const result = await DialogAndroid.prompt(null, t("setNoteDialog.text"), {
        defaultValue: transaction.note,
      });
      if (result.action === DialogAndroid.actionPositive) {
        await syncTransaction({
          ...transaction,
          note: result.text?.trim() || null,
        });
      }
    } else {
      Alert.prompt(
        t("setNoteDialog.title"),
        t("setNoteDialog.text"),
        async (text) => {
          await syncTransaction({
            ...transaction,
            note: text || null,
          });
        },
        "plain-text",
        transaction.note ?? undefined,
      );
    }
  };

  let transactionValue: bigint;
  let direction: "send" | "receive";
  if (transaction.value >= 0) {
    direction = "receive";
    transactionValue = transaction.value;
  } else {
    direction = "send";
    transactionValue = transaction.value;
  }

  // In the case of an 0 sat invoice, transaction.value will be 0,
  // instead get from amtPaidSat.
  // TODO eventually sync up with what TransactionCard.tsx does.
  if (transactionValue === BigInt(0)) {
    transactionValue = transaction.amtPaidSat;
  }

  const formattedTransactionValue =
    transactionValue === BigInt(0)
      ? formatBitcoin(transactionValue, bitcoinUnit)
      : formatBitcoin(transactionValue, bitcoinUnit, { includeSign: true });

  const hasCoordinates = transaction.locationLat && transaction.locationLong;

  if (currentScreen === "Overview") {
    return (
      <Blurmodal goBackByClickingOutside={true}>
        <Card style={style.card}>
          <CardItem>
            <ScrollView alwaysBounceVertical={false}>
              <View style={style.headerContainer}>
                <H1 style={style.header}>{t("title")}</H1>
              </View>
              <View style={{ flexDirection: "row", marginTop: 5, marginBottom: 10 }}>
                <Button small style={style.actionBarButton} onPress={onPressSetNote}>
                  <Text>{t("button.setNote")}</Text>
                </Button>
                {transaction.status === "OPEN" && direction === "receive" && (
                  <Button small danger onPress={onPressCancelInvoice} style={style.actionBarButton}>
                    <Text>{t("button.cancelInvoice")}</Text>
                  </Button>
                )}
                {canRetryZapReceipt && (
                  <Button
                    small
                    disabled={retryingZapReceipt}
                    onPress={onPressRetryZapReceipt}
                    style={style.actionBarButton}
                  >
                    <Text>{t("nostrZap.retryPublish")}</Text>
                  </Button>
                )}
                {hasCoordinates && (
                  <Button
                    small={true}
                    onPress={() => {
                      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                      setCurrentScreen("Map");
                      setTimeout(() => {
                        setMapActive(true);
                      }, 850);
                    }}
                    style={style.actionBarButton}
                  >
                    <Text>{t("button.showMap")}</Text>
                  </Button>
                )}
              </View>
              <MetaData
                title={t("date")}
                data={formatISO(fromUnixTime(Number(transaction.date)))}
              />
              {!!transaction.note && <MetaData title={t("note")} data={transaction.note} />}
              {!!transaction.website && (
                <MetaData
                  title={t("website")}
                  data={transaction.website}
                  url={"https://" + transaction.website}
                />
              )}
              {transaction.type !== "NORMAL" && (
                <MetaData title={t("type")} data={transaction.type} />
              )}
              {transaction.type === "LNURL" &&
                transaction.lnurlPayResponse &&
                transaction.lnurlPayResponse.successAction && (
                  <LNURLMetaData transaction={transaction} />
                )}
              {!!transaction.nodeAliasCached && name === null && (
                <MetaData
                  title={t("generic.nodeAlias", { ns: namespaces.common })}
                  data={transaction.nodeAliasCached}
                />
              )}
              {direction === "send" && !!transaction.lightningAddress && (
                <MetaDataLightningAddress
                  title={t("generic.lightningAddress", { ns: namespaces.common })}
                  data={transaction.lightningAddress}
                />
              )}
              {direction === "receive" && !transaction.tlvRecordName && !!transaction.payer && (
                <MetaData title={t("payer")} data={transaction.payer} />
              )}
              {direction === "receive" && !!transaction.tlvRecordName && (
                <MetaData title={t("payer")} data={transaction.tlvRecordName} />
              )}
              {direction === "receive" && !!nostrZapMetadata && (
                <MetaData title={t("nostrZap.sender")} data={nostrZapMetadata.senderNpub} />
              )}
              {direction === "receive" && !!transaction.nostrZapReceiptStatus && (
                <MetaData
                  title={t("nostrZap.receiptStatus")}
                  data={capitalize(transaction.nostrZapReceiptStatus)}
                />
              )}
              {direction === "send" && !!name && <MetaData title={t("recipient")} data={name} />}
              {!!description && (
                <MetaData
                  title={t("generic.description", { ns: namespaces.common })}
                  data={description}
                />
              )}
              <MetaData
                title={t("generic.amount", { ns: namespaces.common })}
                data={formattedTransactionValue}
              />
              {transaction.valueFiat != null && transaction.valueFiatCurrency && (
                <MetaData
                  title={t("amountInFiatTimeOfPayment")}
                  data={`${transaction.valueFiat.toFixed(2)} ${transaction.valueFiatCurrency}`}
                />
              )}
              {transaction.fee !== null && transaction.fee !== undefined && (
                <MetaData
                  title={t("generic.fee", { ns: namespaces.common })}
                  data={transaction.fee.toString() + " Satoshi"}
                />
              )}
              {!!transaction.duration && (
                <MetaData title={t("duration")} data={durationAsSeconds(transaction.duration)} />
              )}
              {transaction.hops && transaction.hops.length > 0 && (
                <MetaData title={t("numberOfHops")} data={transaction.hops.length.toString()} />
              )}
              {direction === "send" && (
                <MetaData title={t("remotePubkey")} data={transaction.remotePubkey} />
              )}
              <MetaData title={t("paymentHash")} data={transaction.rHash} />
              {transaction.status === "SETTLED" && transaction.preimage && (
                <MetaData title={t("preimage")} data={bytesToHexString(transaction.preimage)} />
              )}
              <MetaData title={t("status")} data={capitalize(transaction.status)} />
              {showInvoiceQr && (
                <>
                  <View style={{ width: "100%", alignItems: "center", justifyContent: "center" }}>
                    {offeringNfc && (
                      <Text>{t("qr.scanOrTap", { ns: namespaces.receive.receiveQr })}</Text>
                    )}
                    <QrCode
                      size={smallScreen ? 220 : 280}
                      data={transaction.paymentRequest.toUpperCase()}
                      onPress={onQrPress}
                      border={25}
                    />
                  </View>
                  <CopyAddress
                    text={transaction.paymentRequest}
                    onPress={onPaymentRequestTextPress}
                  />
                </>
              )}
            </ScrollView>
          </CardItem>
        </Card>
      </Blurmodal>
    );
  } else if (currentScreen === "Map") {
    return (
      <Blurmodal>
        <Card style={style.card}>
          <CardItem>
            <ScrollView alwaysBounceVertical={false}>
              <View
                style={{
                  marginBottom: 8,
                  display: "flex",
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  width: "100%",
                }}
              >
                <H1 style={style.header}>{t("title")}</H1>
                <Button
                  small={true}
                  onPress={() => {
                    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                    setCurrentScreen("Overview");
                    setMapActive(false);
                  }}
                >
                  <Text style={{ fontSize: 9 }}>{t("goBack")}</Text>
                </Button>
              </View>
              <MapView
                provider={PROVIDER_DEFAULT}
                style={{
                  width: "100%",
                  height: 475,
                  backgroundColor: blixtTheme.gray,
                  opacity: mapActive ? 1 : 0,
                }}
                initialRegion={{
                  longitude: transaction.locationLong!,
                  latitude: transaction.locationLat!,
                  latitudeDelta: 0.00622,
                  longitudeDelta: 0.00251,
                }}
                customMapStyle={MapStyle[transactionGeolocationMapStyle]}
              >
                <Marker
                  coordinate={{
                    longitude: transaction.locationLong!,
                    latitude: transaction.locationLat!,
                  }}
                />
              </MapView>
            </ScrollView>
          </CardItem>
        </Card>
      </Blurmodal>
    );
  }
}

interface IWebLNMetaDataProps {
  transaction: ITransaction;
}
function LNURLMetaData({ transaction }: IWebLNMetaDataProps) {
  const t = useTranslation(namespaces.transactionDetails).t;
  let secretMessage: string | null = null;

  if (transaction.lnurlPayResponse?.successAction?.tag === "aes") {
    secretMessage = decryptLNURLPayAesTagMessage(
      transaction.preimage,
      transaction.lnurlPayResponse.successAction.iv,
      transaction.lnurlPayResponse.successAction.ciphertext,
    );
  }

  return (
    <>
      {transaction.lnurlPayResponse?.successAction?.tag === "message" && (
        <MetaData
          title={`${t("lnurl.messageFromWebsite")} ${transaction.website}`}
          data={transaction.lnurlPayResponse.successAction.message}
        />
      )}
      {transaction.lnurlPayResponse?.successAction?.tag === "url" && (
        <>
          <MetaData
            title={`${t("lnurl.messageFromWebsite")} ${transaction.website}`}
            data={transaction.lnurlPayResponse.successAction.description}
          />
          <MetaData
            title={`${t("lnurl.urlReceivedFromWebsite")} ${transaction.website}`}
            data={transaction.lnurlPayResponse.successAction.url}
            url={transaction.lnurlPayResponse.successAction.url}
          />
        </>
      )}
      {transaction.lnurlPayResponse?.successAction?.tag === "aes" && (
        <>
          <MetaData
            title={`${t("lnurl.messageFromWebsite")} ${transaction.website}`}
            data={transaction.lnurlPayResponse.successAction.description}
          />
          <MetaData title={`${t("lnurl.secretMessage")}`} data={secretMessage!} />
        </>
      )}
    </>
  );
}

const style = StyleSheet.create({
  card: {
    padding: 5,
    minHeight: PLATFORM !== "web" ? "50%" : undefined,
    maxHeight: PLATFORM !== "web" ? "85%" : undefined,
    overflow: "hidden",
  },
  headerContainer: {
    display: "flex",
    flexDirection: "row",
    justifyContent: "space-between",
    width: "100%",
  },
  header: {
    fontWeight: "bold",
  },
  detailText: {
    marginBottom: 7,
    ...Platform.select({
      web: {
        wordBreak: "break-all",
      },
    }),
  },
  qrText: {
    marginBottom: 7,
    paddingTop: 4,
    paddingLeft: 18,
    paddingRight: 18,
  },
  actionBarButton: {
    marginLeft: 7,
  },
});
