import { Text } from "native-base";
import React, { useRef } from "react";
import { NativeScrollEvent, Platform, ScrollView, ViewStyle } from "react-native";

interface ILndLogBoxProps {
  text: string;
  style?: ViewStyle;
  scrollLock?: boolean;
}
export default function LogBox(props: ILndLogBoxProps) {
  const logScrollView = useRef<ScrollView>(null);
  const scrollViewAtTheEnd = useRef(true);

  const isCloseToBottom = ({
    layoutMeasurement,
    contentOffset,
    contentSize,
  }: NativeScrollEvent) => {
    if (!props.scrollLock) {
      return true;
    }
    // A whole log viewport (170px in SyncInfo) is too large a threshold: it
    // pulled readers back down even after scrolling several lines upward.
    const paddingToBottom = 24;
    return layoutMeasurement.height + contentOffset.y >= contentSize.height - paddingToBottom;
  };

  return (
    <ScrollView
      style={props.style}
      ref={logScrollView}
      contentContainerStyle={{ padding: 8, paddingRight: Platform.OS === "windows" ? 20 : 8 }}
      onContentSizeChange={() => {
        if (scrollViewAtTheEnd.current) {
          logScrollView.current?.scrollToEnd({ animated: false });
        }
      }}
      onScroll={({ nativeEvent }) => {
        scrollViewAtTheEnd.current = isCloseToBottom(nativeEvent);
      }}
      scrollEventThrottle={16}
      removeClippedSubviews={Platform.OS !== "windows"}
    >
      <Text selectable={true} style={{ fontSize: 10 }}>
        {props.text}
      </Text>
    </ScrollView>
  );
}
