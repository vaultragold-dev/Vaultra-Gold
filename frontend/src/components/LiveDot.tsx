import React, { useEffect } from "react";
import { View } from "react-native";
import Animated, { Easing, cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";

/** Status dot. While `on`, it blinks and sends out a soft ring, so customers can see that the rates are running. */
export function LiveDot({ on, color, size = 7 }: { on: boolean; color: string; size?: number }) {
  const beat = useSharedValue(0);

  useEffect(() => {
    if (on) beat.value = withRepeat(withTiming(1, { duration: 1200, easing: Easing.inOut(Easing.quad) }), -1, false);
    else {
      cancelAnimation(beat);
      beat.value = 0;
    }
    return () => cancelAnimation(beat);
  }, [on, beat]);

  const ring = useAnimatedStyle(() => ({ opacity: 0.55 * (1 - beat.value), transform: [{ scale: 1 + beat.value * 1.6 }] }));
  const dot = useAnimatedStyle(() => ({ opacity: 1 - 0.75 * Math.sin(Math.PI * beat.value) })); // 1 → 0.25 → 1

  const round = { position: "absolute" as const, width: size, height: size, borderRadius: size / 2, backgroundColor: color };
  return (
    <View style={{ width: size, height: size }} testID={on ? "live-dot-on" : "live-dot-off"}>
      {on ? <Animated.View style={[round, ring]} /> : null}
      <Animated.View style={[round, dot]} />
    </View>
  );
}
