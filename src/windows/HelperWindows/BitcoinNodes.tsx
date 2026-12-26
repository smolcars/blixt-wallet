import React, { useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { Card, CardItem, Icon, Text } from "native-base";
import { StackNavigationProp } from "@react-navigation/stack";
import { useTranslation } from "react-i18next";
import BlurModal from "../../components/BlurModal";
import Input from "../../components/Input";
import Button from "../../components/Button";
import type { RootStackParamList } from "../../Main";
import promptStyles from "../LNURL/PayRequest/style";
import { useStoreActions, useStoreState } from "../../state/store";
import { namespaces } from "../../i18n/i18n.constants";
import { blixtTheme } from "../../native-base-theme/variables/commonColor";
import { showRestartNeededAlert } from "../../utils/restart-app";
import { helperWindowKeyboard } from "./keyboard";
import {
  isValidBitcoinNode,
  parseBitcoinNodes,
  serializeBitcoinNodes,
} from "../../utils/bitcoin-node-list";

export default function BitcoinNodes({
  navigation,
}: {
  navigation: StackNavigationProp<RootStackParamList, "BitcoinNodes">;
}) {
  const { t } = useTranslation(namespaces.settings.settings);
  const { height } = useWindowDimensions();
  const peers = useStoreState((store) => store.settings.neutrinoPeers);
  const changePeers = useStoreActions((store) => store.settings.changeNeutrinoPeers);
  const writeConfig = useStoreActions((store) => store.writeConfig);
  const nextId = useRef(peers.length);
  const [rows, setRows] = useState(() => peers.map((value, id) => ({ id, value })));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const savingRef = useRef(false);
  // If config writing fails after storage succeeds, a retry must still write config.
  const initialValue = useRef(serializeBitcoinNodes(peers));
  const configNeedsWrite = useRef(false);

  const cancel = () => {
    if (savingRef.current) return;
    savingRef.current = true;
    navigation.goBack();
  };

  const save = async () => {
    if (savingRef.current) return;
    const value = serializeBitcoinNodes(rows.map((row) => row.value));
    const nodes = parseBitcoinNodes(value);
    if (!nodes.every(isValidBitcoinNode)) {
      setError(t("bitcoinNetwork.node.editor.invalid"));
      return;
    }
    if (value === initialValue.current && !configNeedsWrite.current) {
      savingRef.current = true;
      navigation.goBack();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      configNeedsWrite.current = true;
      await changePeers(nodes);
      await writeConfig();
      navigation.goBack();
      setTimeout(showRestartNeededAlert, 0);
    } catch (e) {
      console.error(e);
      setError(t("bitcoinNetwork.node.editor.saveFailed"));
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.keyboardContainer}
      enabled={Platform.OS === "ios"}
      behavior="padding"
    >
      <BlurModal goBackByClickingOutside={false}>
        <Card>
          <CardItem>
            <View style={styles.container} {...helperWindowKeyboard(() => void save(), cancel)}>
              <Text style={styles.title}>{t("bitcoinNetwork.node.editor.title")}</Text>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                style={{ maxHeight: Math.max(80, height * 0.65 - 60), flexGrow: 0 }}
              >
                <Text style={styles.description}>{t("bitcoinNetwork.node.setDialog.info")}</Text>
                <Text style={styles.description}>{t("bitcoinNetwork.node.editor.automatic")}</Text>
                {rows.map((row, index) => (
                  <View key={row.id} style={styles.row}>
                    <Input
                      style={[promptStyles.input, styles.input]}
                      value={row.value}
                      editable={!saving}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoFocus={index === 0}
                      returnKeyType="done"
                      onSubmitEditing={() => void save()}
                      placeholder={t("bitcoinNetwork.node.editor.placeholder")}
                      accessibilityLabel={t("bitcoinNetwork.node.editor.entry", {
                        number: index + 1,
                      })}
                      onChangeText={(value) => {
                        setError("");
                        setRows((current) =>
                          current.map((item) => (item.id === row.id ? { ...item, value } : item)),
                        );
                      }}
                    />
                    <Button
                      small
                      transparent
                      style={styles.removeButton}
                      disabled={saving}
                      accessibilityLabel={t("bitcoinNetwork.node.editor.removeEntry", {
                        number: index + 1,
                      })}
                      onPress={() => {
                        setRows((current) => current.filter((item) => item.id !== row.id));
                        setError("");
                      }}
                    >
                      <Icon type="Entypo" name="cross" style={styles.removeIcon} />
                    </Button>
                  </View>
                ))}
                <Button
                  small
                  style={styles.addButton}
                  disabled={saving}
                  onPress={() => {
                    const id = nextId.current++;
                    setRows((current) => [...current, { id, value: "" }]);
                  }}
                >
                  <Text>{t("bitcoinNetwork.node.editor.add")}</Text>
                </Button>
                {!!error && (
                  <Text accessibilityRole="alert" style={styles.error}>
                    {error}
                  </Text>
                )}
              </ScrollView>
              <View style={styles.buttons}>
                <Button small disabled={saving} onPress={cancel}>
                  <Text>{t("buttons.cancel", { ns: namespaces.common })}</Text>
                </Button>
                <Button small style={styles.saveButton} disabled={saving} success onPress={save}>
                  <Text>{t("bitcoinNetwork.node.editor.save")}</Text>
                </Button>
              </View>
            </View>
          </CardItem>
        </Card>
      </BlurModal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  keyboardContainer: { flex: 1 },
  container: { flex: 1, flexDirection: "column" },
  title: {
    fontFamily: blixtTheme.fontMedium,
    fontWeight: blixtTheme.fontMediumWeight,
    fontSize: 21,
    marginBottom: 13,
  },
  description: { marginBottom: 16 },
  row: { flexDirection: "row", alignItems: "center", marginBottom: 12 },
  input: {
    flex: 1,
    minWidth: 0,
    height: 36,
    marginRight: 12,
    color: blixtTheme.light,
  },
  addButton: { alignSelf: "flex-start" },
  removeButton: {
    width: 44,
    height: 44,
    padding: 0,
    justifyContent: "center",
  },
  removeIcon: { fontSize: 24, color: blixtTheme.light, marginLeft: 0, marginRight: 0 },
  buttons: { flexDirection: "row", justifyContent: "flex-end", marginTop: 20 },
  saveButton: { marginLeft: 12 },
  error: { color: blixtTheme.red, marginTop: 16 },
});
