import React from "react";
import { Platform, StyleSheet } from "react-native";
import Clipboard from "@react-native-clipboard/clipboard";
import { Text } from "native-base";
import { useTranslation } from "react-i18next";

import { namespaces } from "../i18n/i18n.constants";
import type { ILNUrlPayResponsePayerData } from "../state/LNURL";
import { toast } from "../utils";
import TextLink from "./TextLink";

export interface IMetaDataProps {
  title: string;
  data: string;
  url?: string;
}

export function MetaData({ title, data, url }: IMetaDataProps) {
  const { t } = useTranslation(namespaces.common);
  return (
    <Text
      style={style.detailText}
      onPress={() => {
        Clipboard.setString(data);
        toast(t("msg.clipboardCopy"), undefined, "warning");
      }}
    >
      <Text style={{ fontWeight: "bold" }}>
        {title}:{"\n"}
      </Text>
      {url ? <TextLink url={url}>{data}</TextLink> : data}
    </Text>
  );
}

interface IPayerMetaDataProps {
  payerData: ILNUrlPayResponsePayerData | null;
  fallbackPayer?: string | null;
}

export function PayerMetaData({ payerData, fallbackPayer }: IPayerMetaDataProps) {
  const { t } = useTranslation(namespaces.transactionDetails);
  const name = payerData?.name?.trim();
  const address = payerData?.identifier?.trim();
  const email = payerData?.email?.trim();

  if (!name && !address && !email) {
    return fallbackPayer ? <MetaData title={t("payer")} data={fallbackPayer} /> : null;
  }

  return (
    <>
      {name ? <MetaData title={t("payerName")} data={name} /> : null}
      {address ? <MetaData title={t("payerLightningAddress")} data={address} /> : null}
      {email ? <MetaData title={t("payerEmail")} data={email} /> : null}
    </>
  );
}

const style = StyleSheet.create({
  detailText: {
    marginBottom: 7,
    ...Platform.select({
      web: { wordBreak: "break-all" },
    }),
  },
});
