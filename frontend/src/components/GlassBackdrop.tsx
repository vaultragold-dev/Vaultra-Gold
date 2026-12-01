import { LinearGradient } from "expo-linear-gradient";
import React from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import { useTheme } from "@/src/theme";

/**
 * Royal velvet backdrop (reacts live when the jeweller theme changes):
 * brand-tinted gradient, a soft champagne light falling from the top, and deeper corners at the bottom.
 * Static vector layers only - no blur - so it looks the same on Android and iPhone.
 */
export function GlassBackdrop() {
  const { colors, isGlass, isLight } = useTheme();
  if (isGlass) {
    // Premium Glass: 165° tone gradient + soft white light falling from the top-left (mockup `.bg`)
    return (
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <LinearGradient
          colors={[colors.bgA, colors.bgB, colors.bgC]}
          locations={[0, 0.55, 1]}
          start={{ x: 0.37, y: 0 }}
          end={{ x: 0.63, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
        <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} preserveAspectRatio="none">
          <Defs>
            <RadialGradient id="glassLight" cx={isLight ? "10%" : "15%"} cy="0%" rx="120%" ry="60%" gradientUnits="objectBoundingBox">
              <Stop offset="0" stopColor="#FFFFFF" stopOpacity={isLight ? 0.9 : 0.16} />
              <Stop offset="0.55" stopColor="#FFFFFF" stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#glassLight)" />
        </Svg>
      </View>
    );
  }
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <LinearGradient
        colors={[colors.bgA, colors.bgB, colors.bgC]}
        locations={[0, 0.48, 1]}
        start={{ x: 0.2, y: 0 }}
        end={{ x: 0.8, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} preserveAspectRatio="none">
        <Defs>
          <RadialGradient id="royalGlow" cx="50%" cy="2%" rx="100%" ry="50%" gradientUnits="objectBoundingBox">
            <Stop offset="0" stopColor={colors.goldBright} stopOpacity={0.26} />
            <Stop offset="0.5" stopColor={colors.gold} stopOpacity={0.08} />
            <Stop offset="1" stopColor={colors.gold} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id="royalShade" cx="50%" cy="38%" rx="85%" ry="75%" gradientUnits="objectBoundingBox">
            <Stop offset="0.55" stopColor="#000000" stopOpacity={0} />
            <Stop offset="1" stopColor="#000000" stopOpacity={0.26} />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#royalShade)" />
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#royalGlow)" />
      </Svg>
    </View>
  );
}
