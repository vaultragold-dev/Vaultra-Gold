import { Image } from "expo-image";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import { useRouter } from "expo-router";
import {
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Camera,
  CheckCircle2,
  FileUp,
  HelpCircle,
  Landmark,
  LogOut,
  Moon,
  MoreVertical,
  Pencil,
  ShieldCheck,
  Sun,
  Trash2,
  User,
  Users,
} from "lucide-react-native";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View, type KeyboardTypeOptions } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import * as WebBrowser from "expo-web-browser";

import { API_BASE, api, apiUpload } from "@/src/api";
import { uploadForm } from "@/src/utils/upload";
import { LogoMark } from "@/src/components/Header";
import { useToast } from "@/src/components/Toast";
import { Button, Card, Row, Sheet, StatusBadge } from "@/src/components/ui";
import { displayDob, formatDobInput, grams, isValidDob, isValidEmail, shortDate } from "@/src/format";
import { InstantKyc, useKycSteps } from "@/src/components/InstantKyc";
import { NotificationsCard } from "@/src/components/NotificationsCard";
import { absUrl } from "@/src/components/SchemeCard";
import { StatePicker } from "@/src/components/StatePicker";
import { useApp } from "@/src/store/AppContext";
import { SLATE_BTN, colors, fonts, slateOr, useTheme, themed } from "@/src/theme";

type ProfileData = {
  photo_url?: string;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
  country?: string;
  pan_number?: string;
  bank_name?: string;
  bank_branch?: string;
  bank_account?: string;
  bank_ifsc?: string;
  has_pan_card?: boolean;
  has_cheque?: boolean;
  complete?: boolean;
};
type ProfileResp = { first_name?: string; last_name?: string; name?: string; email?: string; phone?: string; profile?: ProfileData };
type UploadKind = "photo" | "pan" | "cheque";

const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/** Underlined form field (label above, value below) in the royal palette. */
function Field({
  label,
  value,
  onChangeText,
  editable = true,
  keyboardType,
  maxLength,
  autoCapitalize = "words",
  placeholder,
  prefix,
  error,
  secure,
  testID,
}: {
  label: string;
  value: string;
  onChangeText?: (t: string) => void;
  editable?: boolean;
  keyboardType?: KeyboardTypeOptions;
  maxLength?: number;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  placeholder?: string;
  prefix?: string;
  error?: string;
  secure?: boolean;
  testID?: string;
}) {
  const [focus, setFocus] = useState(false);
  return (
    <View style={[styles.field, focus && { borderBottomColor: colors.goldBright }, !!error && { borderBottomColor: colors.error }]}>
      <Text style={[styles.fieldLabel, !editable && { color: colors.mutedLight }]} numberOfLines={1}>
        {label}
      </Text>
      <View style={styles.fieldRow}>
        {prefix ? (
          <View style={styles.prefix}>
            <Text style={[styles.fieldInput, { color: colors.muted }]}>{prefix}</Text>
          </View>
        ) : null}
        <TextInput
          value={value}
          onChangeText={onChangeText}
          editable={editable}
          keyboardType={keyboardType}
          maxLength={maxLength}
          autoCapitalize={autoCapitalize}
          autoCorrect={false}
          secureTextEntry={secure}
          placeholder={placeholder}
          placeholderTextColor={colors.mutedLight}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          style={[styles.fieldInput, !editable && { color: colors.muted }]}
          testID={testID}
        />
      </View>
      {error ? <Text style={styles.fieldError}>{error}</Text> : null}
    </View>
  );
}

/** Square "Click to upload" tile used for the PAN card & cancelled cheque. */
function UploadTile({ title, done, busy, onPress, testID }: { title: string; done?: boolean; busy?: boolean; onPress: () => void; testID?: string }) {
  return (
    <Pressable onPress={onPress} disabled={busy} style={({ pressed }) => [styles.tile, done && styles.tileDone, pressed && { opacity: 0.8 }]} testID={testID}>
      {busy ? (
        <ActivityIndicator color={colors.goldBright} />
      ) : done ? (
        <CheckCircle2 size={22} color={colors.success} />
      ) : (
        <FileUp size={22} color={colors.goldBright} strokeWidth={1.8} />
      )}
      <Text style={[styles.tileText, done && { color: colors.success }]} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8}>
        {done ? "Uploaded ✓" : title}
      </Text>
      {done && !busy ? <Text style={styles.tileSub}>Tap to replace</Text> : null}
    </Pressable>
  );
}

export default function Profile() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { user, token, signOut, refresh, tenantName, tenant } = useApp();
  // This shop's own Privacy Policy / Terms / Refund / Delete-account pages (written in the shop's name), inside the app
  const openPolicies = () => {
    const url = `${API_BASE.replace(/\/+$/, "")}/tenant/${tenant}/privacy`;
    WebBrowser.openBrowserAsync(url).catch(() => Linking.openURL(url));
  };
  const { scheme, toggle: toggleTheme } = useTheme();
  const scrollRef = useRef<any>(null);
  const [settingsY, setSettingsY] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);

  // ── Profile form ──
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [pincode, setPincode] = useState("");
  const [stateName, setStateName] = useState("");
  const [panNo, setPanNo] = useState("");
  const [bankName, setBankName] = useState("");
  const [bankBranch, setBankBranch] = useState("");
  const [bankAcc, setBankAcc] = useState("");
  const [bankAcc2, setBankAcc2] = useState("");
  const [ifsc, setIfsc] = useState("");
  const [photoUrl, setPhotoUrl] = useState("");
  const [hasPan, setHasPan] = useState(false);
  const [hasCheque, setHasCheque] = useState(false);
  const [uploading, setUploading] = useState<UploadKind | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const applyProfile = useCallback((r: ProfileResp, withName = true) => {
    const p = r.profile || {};
    if (withName) setName([r.first_name, r.last_name].filter(Boolean).join(" ") || r.name || "");
    setEmail(r.email || "");
    setAddress(p.address || "");
    setCity(p.city || "");
    setPincode(p.pincode || "");
    setStateName(p.state || "");
    setPanNo((p.pan_number || "").toUpperCase());
    setBankName(p.bank_name || "");
    setBankBranch(p.bank_branch || "");
    setBankAcc(p.bank_account || "");
    setBankAcc2(p.bank_account || "");
    setIfsc((p.bank_ifsc || "").toUpperCase());
    setPhotoUrl(p.photo_url ? absUrl(p.photo_url) : "");
    setHasPan(!!p.has_pan_card);
    setHasCheque(!!p.has_cheque);
  }, []);

  const load = useCallback(async () => {
    if (!token) return setLoading(false);
    try {
      applyProfile(await api<ProfileResp>("/me/profile"));
    } catch (e: any) {
      // Fall back to what we already know about the customer
      if (user) setName(user.name || "");
      if (user?.email) setEmail(user.email);
      toast("error", "Could not load profile", e.message);
    } finally {
      setLoading(false);
    }
  }, [token, applyProfile]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    load();
  }, [load]);

  const pickImage = async (useCamera: boolean): Promise<string | null> => {
    const perm = useCamera ? await ImagePicker.getCameraPermissionsAsync() : await ImagePicker.getMediaLibraryPermissionsAsync();
    let granted = perm.granted;
    if (!granted && perm.canAskAgain) {
      const req = useCamera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      granted = req.granted;
    }
    if (!granted) {
      Alert.alert("Permission needed", "Allow photo access in Settings to upload images.", [
        { text: "Cancel", style: "cancel" },
        { text: "Open Settings", onPress: () => Linking.openSettings() },
      ]);
      return null;
    }
    const opts = { mediaTypes: ["images"] as ImagePicker.MediaType[], quality: 0.7, allowsEditing: false };
    const res = useCamera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (res.canceled || !res.assets?.[0]) return null;
    return res.assets[0].uri;
  };

  const upload = async (kind: UploadKind, useCamera: boolean) => {
    const uri = await pickImage(useCamera);
    if (!uri) return;
    setUploading(kind);
    try {
      const r = await apiUpload<{ url?: string; profile?: ProfileData }>(`/me/upload?kind=${kind}`, await uploadForm(uri, "file", `${kind}.jpg`));
      if (kind === "photo") setPhotoUrl(r.url ? absUrl(r.url) : uri);
      if (r.profile) {
        setHasPan(!!r.profile.has_pan_card);
        setHasCheque(!!r.profile.has_cheque);
        if (kind === "photo" && r.profile.photo_url) setPhotoUrl(absUrl(r.profile.photo_url));
      } else if (kind === "pan") setHasPan(true);
      else if (kind === "cheque") setHasCheque(true);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      toast("success", kind === "photo" ? "Photo updated" : kind === "pan" ? "PAN card uploaded" : "Cancelled cheque uploaded");
    } catch (e: any) {
      toast("error", "Upload failed", e.message);
    } finally {
      setUploading(null);
    }
  };

  const chooseSource = (kind: UploadKind) => {
    const title = kind === "photo" ? "Profile photo" : kind === "pan" ? "PAN card" : "Cancelled cheque";
    Alert.alert(title, "Choose an image", [
      { text: "Take a photo", onPress: () => upload(kind, true) },
      { text: "Choose from gallery", onPress: () => upload(kind, false) },
      { text: "Cancel", style: "cancel" },
    ]);
  };

  const validate = () => {
    const e: Record<string, string> = {};
    if (name.trim().length < 2) e.name = "Enter your full name";
    if (email.trim() && !isValidEmail(email.trim())) e.email = "Enter a valid email address";
    if (pincode && !/^\d{6}$/.test(pincode)) e.pincode = "Pincode must be 6 digits";
    if (panNo && !PAN_RE.test(panNo)) e.pan = "PAN format: ABCDE1234F";
    if (bankAcc && !/^\d{9,18}$/.test(bankAcc)) e.bankAcc = "Account number must be 9–18 digits";
    if (bankAcc !== bankAcc2) e.bankAcc2 = "Account numbers do not match";
    if (ifsc && !IFSC_RE.test(ifsc)) e.ifsc = "IFSC format: ABCD0123456";
    setErrors(e);
    return e;
  };

  const save = async () => {
    const e = validate();
    const keys = Object.keys(e);
    if (keys.length) {
      toast("info", "Please check the form", e[keys[0]]);
      return;
    }
    setSaving(true);
    try {
      const r = await api<ProfileResp>("/me/profile", {
        method: "PUT",
        body: {
          first_name: name.trim(),
          email: email.trim(),
          address: address.trim(),
          city: city.trim(),
          state: stateName,
          pincode,
          country: "India",
          pan_number: panNo,
          bank_name: bankName.trim(),
          bank_branch: bankBranch.trim(),
          bank_account: bankAcc,
          bank_ifsc: ifsc,
        },
      });
      applyProfile(r);
      refresh().catch(() => {});
      toast("success", "Profile updated", r.profile?.complete ? "Your profile is complete" : undefined);
    } catch (err: any) {
      toast("error", "Could not update profile", err.message);
    } finally {
      setSaving(false);
    }
  };

  // ── Existing KYC verification (kept from the previous profile screen) ──
  const [kycName, setKycName] = useState("");
  const [aadhaar, setAadhaar] = useState("");
  const [kycPan, setKycPan] = useState("");
  const [dob, setDob] = useState("");
  const [kycBusy, setKycBusy] = useState(false);
  const [kycPhoto, setKycPhoto] = useState<{ uri: string; id: string } | null>(null);
  const [kycPhotoBusy, setKycPhotoBusy] = useState(false);
  const kycFilled = useRef(false);
  useEffect(() => {
    if (user && !kycFilled.current) {
      kycFilled.current = true;
      setKycName(user.name);
      if (user.dob) setDob(displayDob(user.dob));
    }
  }, [user]);

  const pickKycPhoto = async (useCamera: boolean) => {
    const uri = await pickImage(useCamera);
    if (!uri) return;
    setKycPhotoBusy(true);
    try {
      const up = await apiUpload<{ id: string }>("/kyc/photo", await uploadForm(uri, "file", "kyc.jpg"));
      setKycPhoto({ uri, id: up.id });
    } catch (e: any) {
      toast("error", "Photo upload failed", e.message);
    } finally {
      setKycPhotoBusy(false);
    }
  };

  const submitKyc = async () => {
    if (!kycName.trim() || kycName.trim().length < 2) return toast("info", "Name Required", "Please enter your full name as per official ID");
    const cleanPan = kycPan.trim().toUpperCase();
    const cleanAadhaar = aadhaar.trim().replace(/\D/g, "");
    if (!cleanPan && !cleanAadhaar) return toast("info", "ID Required", "Please enter either your 10-digit PAN or 12-digit Aadhaar number");
    if (cleanPan && !PAN_RE.test(cleanPan)) return toast("info", "Invalid PAN", "PAN format should be ABCDE1234F (10 characters)");
    if (cleanAadhaar && cleanAadhaar.length !== 12) return toast("info", "Invalid Aadhaar", "Aadhaar number must be exactly 12 digits");
    if (dob.trim() && !isValidDob(dob)) return toast("info", "Invalid date of birth", "Enter your date of birth as DD/MM/YYYY");
    setKycBusy(true);
    try {
      await api("/kyc/submit", { method: "POST", body: { full_name: kycName.trim(), aadhaar: cleanAadhaar, pan: cleanPan, dob: dob.trim(), photo_id: kycPhoto?.id ?? "" } });
      await refresh();
      toast("success", "KYC submitted", "A store officer will review it shortly");
    } catch (e: any) {
      toast("error", "KYC submission failed", e.message);
    } finally {
      setKycBusy(false);
    }
  };

  const kyc = user?.kyc_status ?? "not_submitted";
  const { steps, setSteps } = useKycSteps();
  const [manualOpen, setManualOpen] = useState(false);
  const instant = !!steps?.enabled;

  const confirmDeleteAccount = () => {
    Alert.alert(
      "Delete Account",
      "Are you sure you want to delete your account? Personal data will be scrubbed. Any active gold or silver balance must be redeemed or sold prior to deletion.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete My Account",
          style: "destructive",
          onPress: async () => {
            try {
              await api("/me", { method: "DELETE" });
              await signOut();
              toast("info", "Your account has been deleted");
              router.replace("/");
            } catch (e: any) {
              Alert.alert("Account Deletion", e.message || "Failed to delete account");
            }
          },
        },
      ]
    );
  };

  const doSignOut = async () => {
    await signOut();
    toast("info", "Signed out");
    router.replace("/");
  };

  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/"));

  if (!token) {
    return (
      <View style={styles.root} testID="profile-screen">
        <GlassBackdrop />
        <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
          <Pressable onPress={goBack} style={styles.back} testID="profile-back-button">
            <ArrowLeft size={22} color={colors.onSurface} />
          </Pressable>
          <Text style={styles.headerTitle}>My Profile</Text>
          <View style={{ width: 44 }} />
        </View>
        <View style={styles.guestContainer}>
          <LogoMark size={64} />
          <Text style={styles.guestTitle}>Welcome to {tenantName || "Digital Gold"}</Text>
          <Text style={styles.guestSub}>Sign in or create an account to buy, sell and store 24K gold securely.</Text>
          <Button title="Log in or Sign up" size="lg" onPress={() => router.push("/login")} style={{ alignSelf: "stretch", marginTop: 24 }} testID="profile-signin-button" icon={<User size={18} color={colors.onGold} />} />
          <Text style={styles.guestHint}>By continuing, you agree to our Terms of Use and Privacy Policy</Text>
        </View>
      </View>
    );
  }

  const phone = (user?.phone || "").replace(/^\+?91/, "").slice(-10);

  return (
    <View style={styles.root} testID="profile-screen">
      <GlassBackdrop />
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={goBack} style={styles.back} testID="profile-back-button">
          <ArrowLeft size={22} color={colors.onSurface} />
        </Pressable>
        <Text style={[styles.headerTitle, { flex: 1 }]}>My Profile</Text>
        <Pressable onPress={() => setMenuOpen(true)} style={[styles.back, { alignItems: "flex-end" }]} hitSlop={8} testID="profile-menu-button">
          <MoreVertical size={22} color={colors.onSurface} />
        </Pressable>
      </View>
      <KeyboardAwareScrollView ref={scrollRef} bottomOffset={24} contentContainerStyle={{ padding: 18, paddingBottom: insets.bottom + 32, gap: 16 }} keyboardShouldPersistTaps="handled">
        <Text style={styles.intro}>Fill the details & complete your profile</Text>

        {/* Avatar with gold ring + edit pencil */}
        <View style={{ alignItems: "center" }}>
          <Pressable onPress={() => chooseSource("photo")} style={styles.avatarRing} testID="profile-photo">
            <View style={styles.avatarInner}>
              {photoUrl ? <Image source={{ uri: photoUrl }} style={StyleSheet.absoluteFill} contentFit="cover" transition={200} /> : <User size={56} color={colors.goldHair} strokeWidth={1.4} />}
              {uploading === "photo" ? (
                <View style={[StyleSheet.absoluteFill, styles.avatarBusy]}>
                  <ActivityIndicator color={colors.goldBright} />
                </View>
              ) : null}
            </View>
            <View style={styles.pencil}>
              <Pencil size={14} color={colors.onGold} strokeWidth={2.4} />
            </View>
          </Pressable>
          <View style={styles.statusRow}>
            <StatusBadge status={kyc} testID="profile-kyc-status" />
            {user?.wallet_id ? (
              <Text style={styles.walletId} numberOfLines={1}>
                Wallet ID: {user.wallet_id}
              </Text>
            ) : null}
          </View>
        </View>

        {loading ? (
          <ActivityIndicator color={colors.goldBright} style={{ marginVertical: 40 }} />
        ) : (
          <View style={styles.formCard}>
            <Field label="Full name*" value={name} onChangeText={setName} error={errors.name} placeholder="First name Last name" testID="profile-name-input" />
            <Field label="Email*" value={email} onChangeText={(t) => setEmail(t.trim())} keyboardType="email-address" autoCapitalize="none" error={errors.email} placeholder="you@example.com" testID="profile-email-input" />
            <Field label="Country*" value="India" editable={false} />
            <Field label="Mobile Number*" value={phone} editable={false} prefix="+91" />
            <Field label="Address*" value={address} onChangeText={setAddress} autoCapitalize="sentences" placeholder="House no, street, area" testID="profile-address-input" />
            <View style={styles.twoCol}>
              <View style={{ flex: 1.2 }}>
                <Field label="City*" value={city} onChangeText={setCity} placeholder="City" testID="profile-city-input" />
              </View>
              <View style={{ flex: 1 }}>
                <Field label="Pincode*" value={pincode} onChangeText={(t) => setPincode(t.replace(/\D/g, "").slice(0, 6))} keyboardType="number-pad" maxLength={6} error={errors.pincode} placeholder="6 digits" testID="profile-pincode-input" />
              </View>
            </View>
            <StatePicker value={stateName} onChange={setStateName} testID="profile-state-picker" />

            <View style={[styles.twoCol, { alignItems: "flex-end", marginTop: 6 }]}>
              <View style={{ flex: 1 }}>
                <Field label="PAN number" value={panNo} onChangeText={(t) => setPanNo(t.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10))} autoCapitalize="characters" maxLength={10} error={errors.pan} placeholder="ABCDE1234F" testID="profile-pan-input" />
              </View>
              <UploadTile title="Click to upload PAN card" done={hasPan} busy={uploading === "pan"} onPress={() => chooseSource("pan")} testID="profile-pan-upload" />
            </View>

            <View style={styles.bankHead}>
              <Landmark size={18} color={colors.goldBright} />
              <Text style={styles.sectionTitle}>Bank Details</Text>
            </View>
            <Field label="Bank Name" value={bankName} onChangeText={setBankName} placeholder="e.g. State Bank of India" testID="profile-bank-name" />
            <Field label="Branch Name" value={bankBranch} onChangeText={setBankBranch} placeholder="Branch" testID="profile-bank-branch" />
            <Field label="Bank Account Number" value={bankAcc} onChangeText={(t) => setBankAcc(t.replace(/\D/g, "").slice(0, 18))} keyboardType="number-pad" maxLength={18} error={errors.bankAcc} testID="profile-bank-account" />
            <Field
              label="Re-enter Bank Account Number"
              value={bankAcc2}
              onChangeText={(t) => setBankAcc2(t.replace(/\D/g, "").slice(0, 18))}
              keyboardType="number-pad"
              maxLength={18}
              error={errors.bankAcc2 || (bankAcc2.length >= bankAcc.length && bankAcc2 && bankAcc2 !== bankAcc ? "Account numbers do not match" : undefined)}
              testID="profile-bank-account2"
            />
            <Field label="IFSC Code" value={ifsc} onChangeText={(t) => setIfsc(t.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 11))} autoCapitalize="characters" maxLength={11} error={errors.ifsc || (ifsc.length === 11 && !IFSC_RE.test(ifsc) ? "IFSC format: ABCD0123456" : undefined)} placeholder="ABCD0123456" testID="profile-bank-ifsc" />
            <View style={[styles.twoCol, { alignItems: "center", marginTop: 10 }]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.chequeLabel}>Cancelled Cheque</Text>
                <Text style={styles.chequeSub}>Clear photo showing your name, account no. & IFSC</Text>
              </View>
              <UploadTile title="Click to upload image" done={hasCheque} busy={uploading === "cheque"} onPress={() => chooseSource("cheque")} testID="profile-cheque-upload" />
            </View>

            <Button title="Update" size="lg" loading={saving} disabled={saving} onPress={save} style={{ marginTop: 22, alignSelf: "center", minWidth: 200, paddingHorizontal: 40 }} testID="profile-update-button" />
          </View>
        )}

        {/* ── Account & settings (everything the old profile screen offered) ── */}
        <View onLayout={(e) => setSettingsY(e.nativeEvent.layout.y)}>
          <Text style={[styles.sectionTitle, { marginTop: 8, marginBottom: 12 }]}>Account & settings</Text>
          <Card>
            {user?.wallet_id ? <Row label="Wallet ID" value={user.wallet_id} bold /> : null}
            <Row label="Gold balance" value={grams(user?.gold_grams)} />
            {(user?.silver_grams ?? 0) > 0 ? <Row label="Silver balance" value={grams(user?.silver_grams)} /> : null}
            {user?.dob ? <Row label="Date of birth" value={displayDob(user.dob)} /> : null}
            <Row label="Member since" value={shortDate(user?.created_at)} />
          </Card>
        </View>

        <Card testID="theme-card">
          <View style={styles.themeRow}>
            {scheme === "dark" ? <Moon size={20} color={colors.brandSecondary} /> : <Sun size={20} color={colors.brandSecondary} />}
            <Text style={styles.themeLabel}>Dark Mode</Text>
            <Switch value={scheme === "dark"} onValueChange={toggleTheme} trackColor={{ false: colors.border, true: colors.brandPrimary }} thumbColor={colors.surface} testID="theme-toggle" />
          </View>
        </Card>

        <NotificationsCard />

        <Card testID="kyc-card">
          <View style={styles.kycHead}>
            <BadgeCheck size={20} color={colors.brandSecondary} />
            <Text style={styles.sectionTitle}>KYC Verification</Text>
          </View>
          {kyc === "approved" ? (
            <Text style={styles.meta}>Verified. You can buy and redeem gold and silver.</Text>
          ) : kyc === "pending" ? (
            <Text style={styles.meta} testID="kyc-pending-text">{steps?.note || "Under review by store staff."}</Text>
          ) : (
            <Text style={styles.meta}>{kyc === "rejected" ? "Rejected. Please verify again." : instant ? "Verify your PAN in seconds to start buying." : "Required to buy and redeem gold and silver."}</Text>
          )}
          {instant && steps ? <InstantKyc steps={steps} setSteps={setSteps} /> : null}
          {instant && kyc !== "approved" && kyc !== "pending" ? (
            <Pressable onPress={() => setManualOpen((v) => !v)} style={{ paddingVertical: 12 }} testID="kyc-manual-toggle">
              <Text style={[styles.meta, { color: colors.brandDeep, fontFamily: fonts.semibold }]}>{manualOpen ? "Hide manual KYC" : "Having trouble? Submit documents manually"}</Text>
            </Pressable>
          ) : null}
          {kyc === "approved" || kyc === "pending" || (instant && !manualOpen) ? null : (
            <>
              <Text style={styles.label}>Full name (as on PAN)</Text>
              <TextInput testID="kyc-name-input" value={kycName} onChangeText={setKycName} style={styles.input} placeholder="Full name" placeholderTextColor={colors.mutedLight} />
              <Text style={styles.label}>Aadhaar number</Text>
              <TextInput testID="kyc-aadhaar-input" value={aadhaar} onChangeText={(t) => setAadhaar(t.replace(/\D/g, "").slice(0, 12))} keyboardType="number-pad" style={styles.input} placeholder="12-digit Aadhaar" placeholderTextColor={colors.mutedLight} />
              <Text style={styles.label}>PAN</Text>
              <TextInput testID="kyc-pan-input" value={kycPan} onChangeText={(t) => setKycPan(t.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10))} autoCapitalize="characters" style={styles.input} placeholder="ABCDE1234F" placeholderTextColor={colors.mutedLight} />
              <Text style={styles.label}>Date of birth</Text>
              <TextInput testID="kyc-dob-input" value={dob} onChangeText={(t) => setDob(formatDobInput(t))} keyboardType="number-pad" maxLength={10} style={styles.input} placeholder="DD/MM/YYYY" placeholderTextColor={colors.mutedLight} />
              {dob.length === 10 && !isValidDob(dob) ? <Text style={[styles.meta, { color: colors.error, marginTop: 4 }]}>Enter a valid date of birth (DD/MM/YYYY)</Text> : null}
              <Text style={styles.label}>Your photo</Text>
              <Text style={styles.meta}>A clear face photo helps the store confirm it is you when you collect gold.</Text>
              <View style={styles.photoRow}>
                <View style={styles.photoBox} testID="kyc-photo-preview">
                  {kycPhoto ? <Image source={{ uri: kycPhoto.uri }} style={{ width: "100%", height: "100%" }} contentFit="cover" /> : kycPhotoBusy ? <ActivityIndicator color={colors.brandPrimary} /> : <Camera size={22} color={colors.mutedLight} />}
                </View>
                <View style={{ flex: 1, gap: 8 }}>
                  <Button title="Take a photo" size="sm" variant="outline" onPress={() => pickKycPhoto(true)} disabled={kycPhotoBusy} testID="kyc-photo-camera" />
                  <Button title={kycPhoto ? "Change photo" : "Upload from gallery"} size="sm" variant="outline" onPress={() => pickKycPhoto(false)} disabled={kycPhotoBusy} testID="kyc-photo-gallery" />
                </View>
              </View>
              <Button title="Submit KYC" loading={kycBusy} disabled={kycBusy} onPress={submitKyc} style={{ marginTop: 16 }} testID="kyc-submit-button" icon={<ShieldCheck size={18} color={colors.onGold} />} />
            </>
          )}
        </Card>

        <View style={styles.links}>
          <Pressable style={styles.link} onPress={() => router.push("/referral")} testID="profile-referral-link">
            <Users size={20} color={colors.brandSecondary} />
            <Text style={styles.linkText}>Refer & Earn</Text>
            <ArrowRight size={16} color={colors.muted} />
          </Pressable>
          <Pressable style={styles.link} onPress={() => router.push("/faq")} testID="profile-faq-link">
            <HelpCircle size={20} color={colors.onSurfaceTertiary} />
            <Text style={styles.linkText}>FAQ & Help</Text>
            <ArrowRight size={16} color={colors.muted} />
          </Pressable>
          <Pressable style={styles.link} onPress={openPolicies} testID="profile-privacy-link">
            <ShieldCheck size={20} color={colors.onSurfaceTertiary} />
            <Text style={styles.linkText}>Privacy Policy & Terms</Text>
            <ArrowRight size={16} color={colors.muted} />
          </Pressable>
          <Pressable style={[styles.link, { borderBottomWidth: 0 }]} onPress={confirmDeleteAccount} testID="profile-delete-account">
            <Trash2 size={20} color={colors.error} />
            <Text style={[styles.linkText, { color: colors.error }]}>Delete Account</Text>
            <ArrowRight size={16} color={colors.muted} />
          </Pressable>
        </View>

        <Button title="Sign Out" variant="outline" icon={<LogOut size={18} color={colors.error} />} textStyle={{ color: colors.error }} onPress={doSignOut} testID="profile-signout-button" />
      </KeyboardAwareScrollView>

      {/* ⋮ quick menu */}
      <Sheet visible={menuOpen} onClose={() => setMenuOpen(false)} title="Account" testID="profile-menu-sheet">
        <ScrollView scrollEnabled={false}>
          {[
            { icon: <BadgeCheck size={20} color={colors.goldBright} />, label: "KYC & account settings", onPress: () => scrollRef.current?.scrollTo?.({ y: settingsY, animated: true }) },
            { icon: <Users size={20} color={colors.goldBright} />, label: "Refer & Earn", onPress: () => router.push("/referral") },
            { icon: <HelpCircle size={20} color={colors.goldBright} />, label: "FAQ & Help", onPress: () => router.push("/faq") },
            { icon: <ShieldCheck size={20} color={colors.goldBright} />, label: "Privacy Policy & Terms", onPress: openPolicies },
            { icon: <LogOut size={20} color={colors.error} />, label: "Sign Out", danger: true, onPress: doSignOut },
          ].map((m) => (
            <Pressable
              key={m.label}
              style={styles.menuItem}
              onPress={() => {
                setMenuOpen(false);
                setTimeout(m.onPress, 250);
              }}
            >
              {m.icon}
              <Text style={[styles.linkText, m.danger && { color: colors.error }]}>{m.label}</Text>
              <ArrowRight size={16} color={colors.muted} />
            </Pressable>
          ))}
        </ScrollView>
      </Sheet>
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingBottom: 8, backgroundColor: "transparent", borderBottomWidth: 1, borderBottomColor: colors.divider },
  back: { width: 44, height: 44, justifyContent: "center" },
  headerTitle: { fontFamily: fonts.displayBold, fontSize: 20, color: colors.onSurface },
  guestContainer: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32, gap: 8 },
  guestTitle: { fontFamily: fonts.displayBold, fontSize: 28, letterSpacing: -0.3, color: colors.onSurface, textAlign: "center", marginTop: 20 },
  guestSub: { fontFamily: fonts.regular, fontSize: 15, color: colors.muted, textAlign: "center", lineHeight: 22 },
  guestHint: { fontFamily: fonts.regular, fontSize: 12, color: colors.mutedLight, textAlign: "center", marginTop: 12 },
  intro: { fontFamily: fonts.semibold, fontSize: 15.5, color: colors.ink },
  avatarRing: { width: 124, height: 124, borderRadius: 62, borderWidth: 2, borderColor: colors.gold, padding: 4, alignItems: "center", justifyContent: "center" },
  avatarInner: { width: "100%", height: "100%", borderRadius: 58, overflow: "hidden", backgroundColor: colors.layer2DeepFill, alignItems: "center", justifyContent: "center" },
  avatarBusy: { backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", justifyContent: "center" },
  pencil: { position: "absolute", right: 2, bottom: 6, width: 32, height: 32, borderRadius: 16, backgroundColor: slateOr(SLATE_BTN.fill, colors.goldBright), alignItems: "center", justifyContent: "center", borderWidth: slateOr(1, 2), borderColor: slateOr(SLATE_BTN.border, colors.sheetSurface) },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 12, flexWrap: "wrap", justifyContent: "center" },
  walletId: { fontFamily: fonts.semibold, fontSize: 12, color: colors.goldBright, flexShrink: 1 },
  formCard: { borderRadius: 24, borderWidth: 1, borderColor: colors.goldHairSoft, backgroundColor: colors.layer2FillB, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 20, gap: 6 },
  field: { borderBottomWidth: 1, borderBottomColor: colors.goldHair, paddingTop: 10, paddingBottom: 6 },
  fieldLabel: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.muted },
  fieldRow: { flexDirection: "row", alignItems: "center" },
  prefix: { paddingRight: 10, marginRight: 10, borderRightWidth: 1, borderRightColor: colors.goldHair },
  fieldInput: { flex: 1, fontFamily: fonts.semibold, fontSize: 15.5, color: colors.ink, paddingVertical: 4, minHeight: 32 },
  fieldError: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.error, marginTop: 2 },
  twoCol: { flexDirection: "row", gap: 14 },
  tile: { width: 128, minHeight: 96, borderRadius: 16, borderWidth: 1, borderStyle: "dashed", borderColor: colors.gold, backgroundColor: colors.goldFill, alignItems: "center", justifyContent: "center", padding: 10, gap: 6 },
  tileDone: { borderStyle: "solid", borderColor: colors.success, backgroundColor: colors.successTint },
  tileText: { fontFamily: fonts.semibold, fontSize: 12, color: colors.ink, textAlign: "center" },
  tileSub: { fontFamily: fonts.regular, fontSize: 10.5, color: colors.muted },
  bankHead: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 20 },
  sectionTitle: { fontFamily: fonts.displayBold, fontSize: 18, color: colors.onSurface },
  chequeLabel: { fontFamily: fonts.semibold, fontSize: 15, color: colors.ink },
  chequeSub: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 4, lineHeight: 17 },
  meta: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, marginTop: 2 },
  kycHead: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  label: { fontFamily: fonts.semibold, fontSize: 12, color: colors.onSurfaceTertiary, marginTop: 12, marginBottom: 6 },
  input: { height: 48, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.liquidRimMid, paddingHorizontal: 14, fontFamily: fonts.medium, fontSize: 15, color: colors.onSurface, backgroundColor: colors.liquidPillBg },
  themeRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  themeLabel: { flex: 1, fontFamily: fonts.semibold, fontSize: 15, color: colors.onSurface },
  photoRow: { flexDirection: "row", gap: 12, marginTop: 10, alignItems: "center" },
  photoBox: { width: 84, height: 108, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.liquidRimMid, backgroundColor: colors.liquidPillBg, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  links: { backgroundColor: colors.glassCard, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.glassCardBorder, overflow: "hidden" },
  link: { flexDirection: "row", alignItems: "center", gap: 12, padding: 16, borderBottomWidth: 1, borderBottomColor: colors.divider, minHeight: 56 },
  linkText: { flex: 1, fontFamily: fonts.semibold, fontSize: 14, color: colors.onSurface },
  menuItem: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 15, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider },
}));
