import React, { useState, useLayoutEffect } from "react";

import { Text, View, H1, Icon } from "native-base";
import { Button } from "../../components/Button";
import { NavigationButton } from "../../components/NavigationButton";
import Clipboard from "@react-native-clipboard/clipboard";

import Content from "../../components/Content";
import Container from "../../components/Container";
import { StackNavigationProp } from "@react-navigation/stack";
import type { LightningBoxStackParamList } from "./index";
import { toast } from "../../utils";
import { useTranslation } from "react-i18next";
import { namespaces } from "../../i18n/i18n.constants";
import { useStoreState } from "../../state/store";
import QrCode from "../../components/QrCode";
import CopyAddress from "../../components/CopyAddress";
import ProfilePicture from "./ProfilePicture";

interface ILightningBoxProps {
  navigation: StackNavigationProp<LightningBoxStackParamList, "LightningBoxInfo">;
}
export default function LightningBoxInfo({ navigation }: ILightningBoxProps) {
  const t = useTranslation(namespaces.lightningBox.info).t;

  const lightningBoxAddress = useStoreState((store) => store.settings.lightningBoxAddress);
  const { message, longDescription, picture } = useStoreState(
    (store) => store.settings.lightningBoxProfile,
  );

  const [showQrCode, setShowQrCode] = useState(false);

  const onPressShowQrCode = () => {
    setShowQrCode(true);
  };

  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitle: t("generic.lightningBox", { ns: namespaces.common }),
      headerBackTitle: t("buttons.back", { ns: namespaces.common }),
      headerShown: true,
      headerRight: () => (
        <NavigationButton
          accessibilityLabel={t("editProfile")}
          onPress={() => navigation.navigate("LightningBoxEdit")}
        >
          <Icon type="MaterialIcons" name="edit" style={{ fontSize: 22 }} />
        </NavigationButton>
      ),
    });
  }, [navigation, t]);

  const identifier = lightningBoxAddress.split("@")[0];
  const domain = lightningBoxAddress.split("@")[1];
  const lud17 = `lnurlp://${domain}/.well-known/lnurlp/${identifier}`;

  const onPressLightningAddress = () => {
    Clipboard.setString(lightningBoxAddress);
    toast(t("msg.clipboardCopy", { ns: namespaces.common }), undefined, "warning");
  };

  const onPressQrCode = () => {
    Clipboard.setString(lud17);
    toast(t("msg.clipboardCopy", { ns: namespaces.common }), undefined, "warning");
  };

  return (
    <Container>
      <Content style={{ flexGrow: 1, alignItems: "center", justifyContent: "center" }}>
        <H1 style={{ marginBottom: 10 }}>
          {t("generic.lightningAddress", { ns: namespaces.common })}
        </H1>

        {picture && <ProfilePicture picture={picture} />}
        <Text style={{ textAlign: "center" }}>{t("yourLightningAddress")}</Text>
        <View style={{ width: "89%", marginBottom: 16 }} testID="payment-request-string">
          <CopyAddress text={lightningBoxAddress} onPress={onPressLightningAddress} />
        </View>
        <Text note>
          {t("registration.fields.messageToPayer", { ns: namespaces.lightningBox.registration })}
        </Text>
        <Text style={{ textAlign: "center", marginBottom: 20 }}>{message}</Text>
        {longDescription !== "" && (
          <>
            <Text note>{t("longDescription")}</Text>
            <Text numberOfLines={4} style={{ textAlign: "center", marginBottom: 20 }}>
              {longDescription}
            </Text>
          </>
        )}
        {showQrCode && <QrCode size={150} border={15} data={lud17} onPress={onPressQrCode} />}
        {!showQrCode && (
          <Button onPress={onPressShowQrCode}>
            <Text>{t("showQrCode")}</Text>
          </Button>
        )}
      </Content>
    </Container>
  );
}
