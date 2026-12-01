// Bottom-sheet picker for Indian states & union territories.
import { Check, ChevronDown, Search } from "lucide-react-native";
import React, { useMemo, useState } from "react";
import { FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { colors, fonts, themed } from "@/src/theme";

export const INDIAN_STATES = [
  "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa", "Gujarat", "Haryana", "Himachal Pradesh",
  "Jharkhand", "Karnataka", "Kerala", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha",
  "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal",
  "Andaman and Nicobar Islands", "Chandigarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Jammu and Kashmir",
  "Ladakh", "Lakshadweep", "Puducherry",
];

/** Underlined field that opens a searchable list of states. */
export function StatePicker({ value, onChange, label = "State*", testID }: { value: string; onChange: (s: string) => void; label?: string; testID?: string }) {
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? INDIAN_STATES.filter((x) => x.toLowerCase().includes(s)) : INDIAN_STATES;
  }, [q]);

  return (
    <>
      <Pressable onPress={() => setOpen(true)} style={styles.field} testID={testID}>
        <Text style={styles.label}>{label}</Text>
        <View style={styles.row}>
          <Text style={[styles.value, !value && { color: colors.mutedLight }]} numberOfLines={1}>
            {value || "Select state"}
          </Text>
          <ChevronDown size={18} color={colors.gold} />
        </View>
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)} statusBarTranslucent>
        <View style={styles.root}>
          <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]} onPress={() => setOpen(false)} />
          <View style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}>
            <View style={styles.grabber} />
            <Text style={styles.title}>Select state</Text>
            <View style={styles.search}>
              <Search size={16} color={colors.muted} />
              <TextInput value={q} onChangeText={setQ} placeholder="Search state" placeholderTextColor={colors.mutedLight} style={styles.searchInput} autoCorrect={false} testID={testID ? `${testID}-search` : undefined} />
            </View>
            <FlatList
              data={list}
              keyExtractor={(s) => s}
              keyboardShouldPersistTaps="handled"
              style={{ maxHeight: 420 }}
              renderItem={({ item }) => {
                const on = item === value;
                return (
                  <Pressable
                    onPress={() => {
                      onChange(item);
                      setOpen(false);
                      setQ("");
                    }}
                    style={({ pressed }) => [styles.item, on && styles.itemOn, pressed && { opacity: 0.7 }]}
                  >
                    <Text style={[styles.itemText, on && { color: colors.goldBright, fontFamily: fonts.bold }]}>{item}</Text>
                    {on ? <Check size={16} color={colors.goldBright} /> : null}
                  </Pressable>
                );
              }}
              ListEmptyComponent={<Text style={[styles.itemText, { textAlign: "center", padding: 20, color: colors.muted }]}>No match</Text>}
            />
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = themed(() => ({
  field: { borderBottomWidth: 1, borderBottomColor: colors.goldHair, paddingTop: 8, paddingBottom: 8 },
  label: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.muted },
  row: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4, minHeight: 26 },
  value: { flex: 1, fontFamily: fonts.semibold, fontSize: 15.5, color: colors.ink },
  root: { flex: 1, justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.sheetSurface, borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: 16, paddingTop: 8, borderTopWidth: 1, borderColor: colors.goldHair },
  grabber: { alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: colors.borderStrong, marginBottom: 10 },
  title: { fontFamily: fonts.displayBold, fontSize: 19, color: colors.ink, marginBottom: 10 },
  search: { flexDirection: "row", alignItems: "center", gap: 8, height: 42, borderRadius: 14, paddingHorizontal: 12, backgroundColor: colors.layer2DeepFill, borderWidth: 1, borderColor: colors.layer2DeepBorder, marginBottom: 8 },
  searchInput: { flex: 1, fontFamily: fonts.medium, fontSize: 14, color: colors.ink, paddingVertical: 0 },
  item: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 13, paddingHorizontal: 10, borderRadius: 12 },
  itemOn: { backgroundColor: colors.goldFill },
  itemText: { flex: 1, fontFamily: fonts.medium, fontSize: 15, color: colors.ink },
}));
