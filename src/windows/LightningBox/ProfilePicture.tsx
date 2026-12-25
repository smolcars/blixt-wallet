import React from "react";
import { Image, StyleSheet, View } from "react-native";
import { Icon } from "native-base";
import { useTranslation } from "react-i18next";

import { namespaces } from "../../i18n/i18n.constants";
import { blixtTheme } from "../../native-base-theme/variables/commonColor";
import type { LightningBoxProfile } from "../../storage/app";

export default function ProfilePicture({ picture }: Pick<LightningBoxProfile, "picture">) {
  const { t } = useTranslation(namespaces.lightningBox.edit);

  return (
    <View style={styles.frame}>
      {picture ? (
        <Image
          accessibilityLabel={t("picture")}
          source={{ uri: `data:${picture.type},${picture.data}` }}
          style={StyleSheet.absoluteFill}
        />
      ) : (
        <Icon type="MaterialIcons" name="person" style={styles.placeholder} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    width: 112,
    height: 112,
    borderRadius: 16,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: blixtTheme.gray,
    marginVertical: 12,
  },
  placeholder: {
    fontSize: 64,
    color: blixtTheme.lightGray,
  },
});
