import React, {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  Button,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useTranslation } from "react-i18next";
import { useIsFocused } from "@react-navigation/native";
import NativeCamera, { CameraDevice } from "../../windows/camera/src/NativeBlixtCamera";
import CameraPreview from "../../windows/camera/src/BlixtCameraPreviewNativeComponent";
import { toast } from "../utils";
import type { CameraHandle, ICamera } from "./Camera.types";
export type { ICamera } from "./Camera.types";

export default forwardRef<CameraHandle, ICamera>(function CameraComponent(
  { active = true, children, style, onRead, onNotAuthorized },
  ref,
) {
  const { t } = useTranslation("common");
  const focused = useIsFocused();
  const focusedRef = useRef(focused);
  useLayoutEffect(() => {
    focusedRef.current = focused;
  }, [focused]);
  const onNotAuthorizedRef = useRef(onNotAuthorized);
  useLayoutEffect(() => {
    onNotAuthorizedRef.current = onNotAuthorized;
  }, [onNotAuthorized]);
  const [devices, setDevices] = useState<CameraDevice[]>([]);
  const [deviceID, setDeviceID] = useState("");
  const [permission, setPermission] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const [viewSize, setViewSize] = useState({ width: 0, height: 0 });
  const choiceDone = useRef<(() => void) | null>(null);
  const closeChooser = () => {
    setChoosing(false);
    choiceDone.current?.();
    choiceDone.current = null;
  };
  useEffect(() => {
    if (!focused) closeChooser();
  }, [focused]);
  useEffect(() => {
    if (!focused) return;
    let cancelled = false;
    setError(null);
    setPermission(false);
    (async () => {
      try {
        const granted = await NativeCamera.requestPermission();
        if (cancelled) return;
        setPermission(granted);
        if (!granted) {
          onNotAuthorizedRef.current?.();
          setError(t("camera.permissionDenied"));
          return;
        }
        const cameras = await NativeCamera.getDevices();
        if (cancelled) return;
        setDevices(cameras);
        setDeviceID((previous) =>
          cameras.some((camera) => camera.id === previous) ? previous : (cameras[0]?.id ?? ""),
        );
        if (!cameras.length) setError(t("camera.noDevice"));
      } catch (cause: any) {
        if (!cancelled) setError(cause.message ?? t("camera.openFailed"));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [focused, retry, t]);

  useEffect(() => {
    return () => {
      focusedRef.current = false;
      choiceDone.current?.();
      choiceDone.current = null;
    };
  }, []);

  const chooseCamera = async () => {
    if (!focusedRef.current) return;
    if (!permission) {
      setRetry((value) => value + 1);
      return;
    }
    try {
      const cameras = await NativeCamera.getDevices();
      if (!focusedRef.current) return;
      setDevices(cameras);
      if (!cameras.length) {
        setError(t("camera.noDevice"));
        return;
      }
      // RNW's native Alert truncates to three buttons; a list supports all
      // built-in, USB and virtual cameras while preserving switchCamera().
      await new Promise<void>((resolve) => {
        choiceDone.current = resolve;
        setChoosing(true);
      });
    } catch (cause: any) {
      if (focusedRef.current) setError(cause.message ?? t("camera.listFailed"));
    }
  };

  useImperativeHandle(ref, () => ({ switchCamera: chooseCamera }));
  const capturing = active && focused && permission && !!deviceID && !error && !choosing;
  // RNW sizes a separate modal window to its content. Percentage sizes and a
  // flex:1 backdrop expand against the screen, not the camera's viewport.
  const pickerSize = {
    width: Math.min(500, Math.max(0, viewSize.width - 48)),
    height: Math.min(
      420,
      Math.max(240, 128 + devices.length * 64),
      Math.max(0, viewSize.height - 48),
    ),
  };
  return (
    <View
      style={[styles.container, style]}
      onLayout={({ nativeEvent: { layout } }) =>
        setViewSize({ width: layout.width, height: layout.height })
      }
    >
      {permission && !!deviceID && !error && (
        <CameraPreview
          key={retry}
          style={StyleSheet.absoluteFill}
          active={capturing}
          deviceID={deviceID}
          onRead={(event) => {
            if (capturing) onRead?.(event.nativeEvent.value);
          }}
          onCameraError={(event) => setError(event.nativeEvent.message)}
        />
      )}
      {children}
      <Modal visible={choosing} onRequestClose={closeChooser}>
        <View style={[styles.picker, pickerSize]} accessibilityViewIsModal>
          <Text style={styles.text}>{t("camera.choose")}</Text>
          <ScrollView style={styles.cameraList}>
            {devices.map((camera) => (
              <Pressable
                key={camera.id}
                accessibilityRole="button"
                style={styles.cameraChoice}
                onPress={() => {
                  if (focusedRef.current) {
                    setDeviceID(camera.id);
                    setError(null);
                  }
                  closeChooser();
                }}
              >
                <Text style={styles.text}>{camera.name}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <Button title={t("camera.cancel")} onPress={closeChooser} />
        </View>
      </Modal>
      {!!error && (
        <View style={styles.error}>
          <Text style={styles.text}>{error}</Text>
          {!permission && (
            <Button
              title={t("camera.openSettings")}
              onPress={() => {
                void Linking.openURL("ms-settings:privacy-webcam").catch(() =>
                  toast(t("camera.permissionDenied")),
                );
              }}
            />
          )}
          <Button title={t("camera.retry")} onPress={() => setRetry((value) => value + 1)} />
        </View>
      )}
      {capturing && (
        <Text pointerEvents="none" style={styles.deviceName}>
          {devices.find((camera) => camera.id === deviceID)?.name}
        </Text>
      )}
    </View>
  );
});
const styles = StyleSheet.create({
  picker: { backgroundColor: "#222", padding: 24 },
  cameraList: { flex: 1, marginBottom: 16 },
  cameraChoice: { padding: 16, borderBottomWidth: 1, borderBottomColor: "#555" },
  container: { flex: 1, backgroundColor: "black" },
  error: {
    position: "absolute",
    top: "35%",
    left: 64,
    right: 64,
    alignItems: "center",
    backgroundColor: "black",
    padding: 16,
  },
  text: { color: "white", textAlign: "center", marginBottom: 12 },
  deviceName: {
    position: "absolute",
    bottom: 64,
    left: 64,
    right: 64,
    color: "white",
    textAlign: "center",
  },
});
