import React, { useLayoutEffect, useState } from "react";
import { TouchableOpacity, View } from "react-native";
import { CheckBox, Text } from "native-base";
import { errorCodes, isErrorWithCode, pick } from "@react-native-documents/picker";
import type { StackNavigationProp } from "@react-navigation/stack";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import ButtonSpinner from "../../components/ButtonSpinner";
import Container from "../../components/Container";
import BlixtForm from "../../components/Form";
import Input from "../../components/Input";
import { namespaces } from "../../i18n/i18n.constants";
import { useStoreActions, useStoreState } from "../../state/store";
import type { LightningBoxProfile } from "../../storage/app";
import NativeBlixtTools from "../../turbomodules/NativeBlixtTools";
import { toast } from "../../utils";
import {
  DEFAULT_LIGHTNINGBOX_LNURLPDESC,
  LIGHTNINGBOX_MESSAGE_MAX_LENGTH,
  PLATFORM,
} from "../../utils/constants";
import { decodeNsec, encodeNpub, getPublicKeyHex, type NostrZapperMode } from "../../utils/nostr";
import type { LightningBoxStackParamList } from "./index";
import ProfilePicture from "./ProfilePicture";

// Leave room for the thumbnail and JSON escaping in the Lightning Box response.
const LONG_DESCRIPTION_MAX_LENGTH = 1024;

async function pickProfilePicture(): Promise<NonNullable<LightningBoxProfile["picture"]>> {
  const [file] = await pick({ type: ["image/png", "image/jpeg"] });
  if (!file.hasRequestedType || !NativeBlixtTools.createImageThumbnail) {
    throw new Error("Unsupported picture");
  }
  const { mimeType, base64 } = await NativeBlixtTools.createImageThumbnail(file.uri);
  if (mimeType !== "image/png" && mimeType !== "image/jpeg") {
    throw new Error("Unsupported thumbnail format");
  }
  return { type: `${mimeType};base64`, data: base64 };
}

interface Props {
  navigation: StackNavigationProp<LightningBoxStackParamList, "LightningBoxEdit">;
}

export default function LightningBoxEdit({ navigation }: Props) {
  const { t } = useTranslation(namespaces.lightningBox.edit);
  const address = useStoreState((store) => store.settings.lightningBoxAddress);
  const profile = useStoreState((store) => store.settings.lightningBoxProfile);
  const storedNostrZapsEnabled = useStoreState(
    (store) => store.settings.lightningBoxNostrZapsEnabled,
  );
  const storedNostrZapperMode = useStoreState(
    (store) => store.settings.lightningBoxNostrZapperMode,
  );
  const torEnabled = useStoreState((store) => store.torEnabled);
  const changeProfile = useStoreActions((store) => store.settings.changeLightningBoxProfile);
  const changeNostrZapsEnabled = useStoreActions(
    (store) => store.settings.changeLightningBoxNostrZapsEnabled,
  );
  const saveCustomNostrZapperNsec = useStoreActions(
    (store) => store.lightningBox.saveCustomNostrZapperNsec,
  );
  const useDerivedNostrZapperKey = useStoreActions(
    (store) => store.lightningBox.useDerivedNostrZapperKey,
  );
  const refreshNostrZapperKey = useStoreActions(
    (store) => store.lightningBox.refreshNostrZapperKey,
  );

  const [message, setMessage] = useState(profile.message);
  const [longDescription, setLongDescription] = useState(profile.longDescription);
  const [picture, setPicture] = useState(profile.picture);
  const [nostrZapsEnabled, setNostrZapsEnabled] = useState(storedNostrZapsEnabled);
  const [nostrZapperMode, setNostrZapperMode] = useState<NostrZapperMode>(storedNostrZapperMode);
  const [customNsec, setCustomNsec] = useState("");
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = picking || saving;

  const trimmedCustomNsec = customNsec.trim();
  let customNsecPreviewNpub: string | null = null;
  if (trimmedCustomNsec) {
    try {
      customNsecPreviewNpub = encodeNpub(getPublicKeyHex(decodeNsec(trimmedCustomNsec)));
    } catch {
      customNsecPreviewNpub = null;
    }
  }

  const changed =
    (message.trim() || DEFAULT_LIGHTNINGBOX_LNURLPDESC) !== profile.message ||
    longDescription.trim() !== profile.longDescription ||
    picture?.data !== profile.picture?.data ||
    nostrZapsEnabled !== storedNostrZapsEnabled ||
    nostrZapperMode !== storedNostrZapperMode ||
    (nostrZapsEnabled && nostrZapperMode === "custom" && trimmedCustomNsec.length > 0);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitle: t("title"),
      headerBackTitle: t("buttons.back", { ns: namespaces.common }),
      headerShown: true,
    });
  }, [navigation, t]);

  const choosePicture = async () => {
    setPicking(true);
    try {
      setPicture(await pickProfilePicture());
    } catch (error) {
      if (!isErrorWithCode(error) || error.code !== errorCodes.OPERATION_CANCELED) {
        toast(t("pictureError"), undefined, "danger");
      }
    }
    setPicking(false);
  };

  const save = async () => {
    if (nostrZapsEnabled && nostrZapperMode === "custom") {
      if (!trimmedCustomNsec && storedNostrZapperMode !== "custom") {
        toast(t("nostrCustomNsecRequired"), undefined, "danger");
        return;
      }
      if (trimmedCustomNsec) {
        try {
          decodeNsec(trimmedCustomNsec);
        } catch {
          toast(t("nostrCustomNsecInvalid"), undefined, "danger");
          return;
        }
      }
    }

    setSaving(true);
    try {
      await changeProfile({ message, longDescription, picture });

      if (nostrZapsEnabled) {
        let zapperPubkey: string | null = null;
        if (nostrZapperMode === "custom") {
          if (trimmedCustomNsec) {
            zapperPubkey = await saveCustomNostrZapperNsec(trimmedCustomNsec);
          } else {
            zapperPubkey = await refreshNostrZapperKey();
          }
        } else if (storedNostrZapperMode === "custom") {
          zapperPubkey = await useDerivedNostrZapperKey();
        } else {
          zapperPubkey = await refreshNostrZapperKey();
        }

        if (!zapperPubkey) {
          throw new Error("Failed to load Nostr zapper key");
        }
      } else if (nostrZapperMode === "derived" && storedNostrZapperMode === "custom") {
        await useDerivedNostrZapperKey();
      }

      await changeNostrZapsEnabled(nostrZapsEnabled);

      if (navigation.isFocused()) {
        navigation.goBack();
      }
    } catch {
      toast(t("saveError"), undefined, "danger");
      setSaving(false);
    }
  };

  const messageLabel = t("registration.fields.messageToPayer", {
    ns: namespaces.lightningBox.registration,
  });
  const longDescriptionLabel = t("longDescription", { ns: namespaces.lightningBox.info });

  return (
    <Container>
      <BlixtForm
        items={[
          {
            key: "address",
            title: t("generic.lightningAddress", { ns: namespaces.common }),
            stacked: true,
            component: <Text style={{ marginVertical: 8 }}>{address}</Text>,
          },
          {
            key: "picture",
            title: t("picture"),
            active: PLATFORM === "android",
            stacked: true,
            component: (
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <ProfilePicture picture={picture} />
                <View style={{ flex: 1, alignItems: "flex-start", marginLeft: 8 }}>
                  <Button transparent light disabled={busy} onPress={choosePicture}>
                    {picking ? (
                      <ButtonSpinner />
                    ) : (
                      <Text>{t(picture ? "changePicture" : "addPicture")}</Text>
                    )}
                  </Button>
                  {picture && (
                    <Button transparent danger disabled={busy} onPress={() => setPicture(null)}>
                      <Text>{t("removePicture")}</Text>
                    </Button>
                  )}
                </View>
              </View>
            ),
          },
          {
            key: "message",
            title: messageLabel,
            stacked: true,
            component: (
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <Input
                  accessibilityLabel={messageLabel}
                  value={message}
                  placeholder={DEFAULT_LIGHTNINGBOX_LNURLPDESC}
                  editable={!busy}
                  onChangeText={setMessage}
                  maxLength={LIGHTNINGBOX_MESSAGE_MAX_LENGTH}
                  returnKeyType="done"
                />
                <Text note>
                  {message.length}/{LIGHTNINGBOX_MESSAGE_MAX_LENGTH}
                </Text>
              </View>
            ),
          },
          {
            key: "longDescription",
            title: longDescriptionLabel,
            stacked: true,
            component: (
              <View style={{ flexDirection: "row", alignItems: "baseline" }}>
                <Input
                  accessibilityLabel={longDescriptionLabel}
                  value={longDescription}
                  placeholder={t("longDescriptionPlaceholder")}
                  editable={!busy}
                  onChangeText={setLongDescription}
                  multiline
                  numberOfLines={3}
                  maxLength={LONG_DESCRIPTION_MAX_LENGTH}
                  style={{ textAlignVertical: "top" }}
                />
                <Text note>
                  {longDescription.length}/{LONG_DESCRIPTION_MAX_LENGTH}
                </Text>
              </View>
            ),
          },
          {
            key: "nostrZaps",
            title: t("nostrZaps"),
            stacked: true,
            component: (
              <View style={{ marginVertical: 8 }}>
                <TouchableOpacity
                  disabled={busy}
                  onPress={() => setNostrZapsEnabled((v) => !v)}
                  style={{ flexDirection: "row", alignItems: "center" }}
                >
                  <CheckBox
                    checked={nostrZapsEnabled}
                    onPress={() => !busy && setNostrZapsEnabled((v) => !v)}
                  />
                  <Text style={{ marginLeft: 18, flex: 1 }}>{t("enableNostrZaps")}</Text>
                </TouchableOpacity>
                {nostrZapsEnabled && torEnabled && (
                  <Text note style={{ marginTop: 8 }}>
                    {t("nostrTorWarning")}
                  </Text>
                )}
              </View>
            ),
          },
          {
            key: "nostrZapperKey",
            title: t("nostrZapperKey"),
            active: nostrZapsEnabled,
            stacked: true,
            component: (
              <View style={{ marginVertical: 8 }}>
                <TouchableOpacity
                  disabled={busy}
                  onPress={() => setNostrZapperMode("derived")}
                  style={{ flexDirection: "row", alignItems: "center", marginBottom: 10 }}
                >
                  <CheckBox
                    checked={nostrZapperMode === "derived"}
                    onPress={() => !busy && setNostrZapperMode("derived")}
                  />
                  <Text style={{ marginLeft: 18, flex: 1 }}>{t("nostrKeyDerived")}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  disabled={busy}
                  onPress={() => setNostrZapperMode("custom")}
                  style={{ flexDirection: "row", alignItems: "center" }}
                >
                  <CheckBox
                    checked={nostrZapperMode === "custom"}
                    onPress={() => !busy && setNostrZapperMode("custom")}
                  />
                  <Text style={{ marginLeft: 18, flex: 1 }}>{t("nostrKeyCustom")}</Text>
                </TouchableOpacity>
              </View>
            ),
          },
          {
            key: "nostrCustomNsec",
            title: t("nostrCustomNsec"),
            active: nostrZapsEnabled && nostrZapperMode === "custom",
            stacked: true,
            component: (
              <View style={{ marginVertical: 4 }}>
                <Input
                  accessibilityLabel={t("nostrCustomNsec")}
                  value={customNsec}
                  placeholder={
                    storedNostrZapperMode === "custom"
                      ? t("nostrCustomNsecStoredPlaceholder")
                      : t("nostrCustomNsecPlaceholder")
                  }
                  editable={!busy}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry={true}
                  onChangeText={setCustomNsec}
                  returnKeyType="done"
                />
                {customNsecPreviewNpub && (
                  <Text note style={{ marginTop: 4 }} numberOfLines={1}>
                    {customNsecPreviewNpub}
                  </Text>
                )}
                <Text note style={{ marginTop: 6 }}>
                  {t("nostrCustomNsecHelp")}
                </Text>
              </View>
            ),
          },
        ]}
        noticeText={t("visibility")}
        noticeIcon="info"
        buttons={[
          <Button key="save" block primary disabled={busy || !changed} onPress={save}>
            {saving ? (
              <ButtonSpinner />
            ) : (
              <Text>{t("buttons.save", { ns: namespaces.common })}</Text>
            )}
          </Button>,
        ]}
      />
    </Container>
  );
}
