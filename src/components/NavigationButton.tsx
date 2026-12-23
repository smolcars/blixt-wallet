import React from "react";
import { TouchableNativeFeedback, View, TouchableWithoutFeedback } from "react-native";
import { PLATFORM } from "../utils/constants";

interface NavigationButtonProps {
  children: React.ReactNode;
  onPress: () => void;
  accessibilityLabel?: string;
}

export function NavigationButton({ children, onPress, accessibilityLabel }: NavigationButtonProps) {
  if (PLATFORM === "android") {
    return (
      <TouchableNativeFeedback
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
        useForeground={TouchableNativeFeedback.canUseNativeForeground()}
        background={TouchableNativeFeedback.Ripple("rgba(255, 255, 255, .32)", true, 22.5)}
        hitSlop={{ top: 16, right: 16, bottom: 16, left: 16 }}
      >
        <View>{children}</View>
      </TouchableNativeFeedback>
    );
  }
  return (
    <TouchableWithoutFeedback
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      hitSlop={{ top: 16, right: 16, bottom: 16, left: 16 }}
    >
      <View>{children}</View>
    </TouchableWithoutFeedback>
  );
}
