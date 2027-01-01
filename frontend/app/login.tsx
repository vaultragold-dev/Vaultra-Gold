import { useLocalSearchParams, useRouter } from "expo-router";
import { ArrowLeft, KeyRound, ShieldCheck, Smartphone } from "lucide-react-native";
import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { api } from "@/src/api";
import { LogoMark } from "@/src/components/Header";
import { useToast } from "@/src/components/Toast";
import { haptic } from "@/src/components/tools/haptics";
import { Button } from "@/src/components/ui";
import { cleanPhoneInput, formatDobInput, isValidDob, isValidEmail } from "@/src/format";
import { useApp } from "@/src/store/AppContext";
import { colors, fonts, radius, themed } from "@/src/theme";
import { webReferralCode } from "@/src/webApp";

type Step = "phone" | "otp" | "register";

export default function Login() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { signIn, tenant, token } = useApp();
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("phone");
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [challenge, setChallenge] = useState<any>(null);
  const [sentTo, setSentTo] = useState(""); // number the current OTP was sent to
  const [resendAt, setResendAt] = useState(0); // a new OTP can be asked for from this time on
  const [now, setNow] = useState(Date.now());
  const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));
  useEffect(() => {
    if (!resendAt) return;
    const t = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= resendAt) clearInterval(t);
    }, 500);
    return () => clearInterval(t);
  }, [resendAt]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // Registration fields
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [dob, setDob] = useState("");
  const [gender, setGender] = useState("");
  const params = useLocalSearchParams<{ ref?: string }>();
  const [referralCode, setReferralCode] = useState(String(params.ref || webReferralCode() || "").toUpperCase());

  const requestOtp = async () => {
    if (busy) return;
    setErr("");
    // Back to the number and "Send OTP" again within the waiting time: the OTP is already on its way
    if (step === "phone" && challenge && sentTo === phone && Date.now() < resendAt) return setStep("otp");
    if (step === "otp" && Date.now() < resendAt) return;
    setBusy(true);
    try {
      const c = await api("/auth/otp/request", { method: "POST", body: { phone }, auth: "none" });
      if (step === "otp") toast("success", "OTP sent again", c.sent_via === "whatsapp" ? "Check WhatsApp for the code" : "Check your SMS for the code");
      else setOtp("");
      setChallenge(c);
      setSentTo(phone);
      setNow(Date.now());
      setResendAt(Date.now() + (c.resend_in ?? 30) * 1000);
      setStep("otp");
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const verifyOtp = async () => {
    setErr("");
    setBusy(true);
    try {
      if (!challenge) throw new Error("Please request an OTP first");
      if (otp.length !== 6) throw new Error("Please enter a valid 6-digit OTP");

      // Verify OTP directly on OTP screen
      const r = await api("/auth/otp/verify", {
        method: "POST",
        body: { challenge_id: challenge.challenge_id, otp, tenant },
        auth: "none",
      });

      setAuthToken(r.access_token);
      haptic.success();
      await signIn(r.access_token, r.user);

      // If user is brand new or has default name, move to registration step to fill details
      if (r.is_new_user || !r.user?.first_name || r.user?.first_name === "Gold") {
        setStep("register");
        setBusy(false);
        return;
      }

      toast("success", `Welcome back, ${r.user.first_name || r.user.name?.split(" ")[0]}`, "Your gold vault is ready");
      if (router.canGoBack()) router.back();
      else router.replace("/");
    } catch (e: any) {
      haptic.error();
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const completeRegistration = async () => {
    setErr("");
    if (!firstName.trim()) { setErr("First name is required"); return; }
    if (dob.trim() && !isValidDob(dob)) { setErr("Enter a valid date of birth (DD/MM/YYYY)"); return; }
    if (email.trim() && !isValidEmail(email)) { setErr("Enter a valid email address (e.g. name@gmail.com)"); return; }
    setBusy(true);
    try {
      const activeTok = token || authToken;
      const updated = await api("/me", {
        method: "PATCH",
        body: {
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          email: email.trim(),
          dob: dob.trim(),
          gender,
          referral_code: referralCode.trim() || undefined,
        },
        auth: "user",
      });
      if (activeTok) await signIn(activeTok, updated);
      toast("success", `Welcome, ${firstName.trim()}!`, "Your gold vault is ready");
      if (router.canGoBack()) router.back();
      else router.replace("/");
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const goBack = () => {
    if (step === "register") {
      if (router.canGoBack()) router.back();
      else router.replace("/");
    } else if (step === "otp") {
      setStep("phone");
    } else if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/");
    }
  };

  return (
    <View style={styles.root} testID="login-screen">
      <GlassBackdrop />
      <KeyboardAwareScrollView bottomOffset={24} contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 24, paddingHorizontal: 24 }} keyboardShouldPersistTaps="handled">
        <Pressable onPress={goBack} style={styles.back} testID="login-back-button">
          <ArrowLeft size={22} color={colors.onSurface} />
        </Pressable>
        <LogoMark size={52} />

        {step === "phone" ? (
          <>
            <Text style={styles.title}>Sign in to your gold vault</Text>
            <Text style={styles.sub}>Secure phone login</Text>
            <Text style={styles.label}>Mobile number</Text>
            <View style={styles.field}>
              <Smartphone size={18} color={colors.muted} />
              <Text style={styles.cc}>+91</Text>
              <TextInput
                testID="login-phone-input"
                value={phone}
                onChangeText={(t) => setPhone(cleanPhoneInput(t))}
                keyboardType="phone-pad"
                maxLength={15}
                placeholder="98765 43210"
                placeholderTextColor={colors.mutedLight}
                style={styles.input}
                autoFocus
              />
            </View>
            <Text style={styles.hint}>We will send a 6-digit code to verify your number</Text>
            {err ? <Text style={styles.err} testID="login-error">{err}</Text> : null}
            <Button title="Send OTP" size="lg" loading={busy} disabled={phone.length !== 10} onPress={requestOtp} style={{ marginTop: 16 }} testID="login-send-otp-button" />
          </>
        ) : step === "otp" ? (
          <>
            <Text style={styles.title}>Verify your number</Text>
            <Text style={styles.sub} testID="login-otp-sent">
              Enter the 6-digit code sent to +91 {phone}{challenge?.sent_via === "whatsapp" ? " on WhatsApp" : challenge?.sent_via === "sms" ? " by SMS" : ""}
            </Text>
            {challenge?.demo_otp ? (
            <View style={styles.demo} testID="login-demo-otp-banner">
              <KeyRound size={18} color={colors.onBrandTertiary} />
              <Text style={styles.demoText}>
                Your code: <Text style={styles.demoCode} testID="login-demo-otp">{challenge?.demo_otp}</Text>
              </Text>
              <Pressable onPress={() => setOtp(challenge?.demo_otp || "")} testID="login-autofill-otp" style={styles.fill}>
                <Text style={styles.fillText}>Use code</Text>
              </Pressable>
            </View>
            ) : null}
            <Text style={styles.label}>One-time password</Text>
            <TextInput
              testID="login-otp-input"
              value={otp}
              onChangeText={(t) => {
                const next = t.replace(/\D/g, "").slice(0, 6);
                if (next.length > otp.length) haptic.tap();
                else if (next.length < otp.length) haptic.del();
                setOtp(next);
              }}
              keyboardType="number-pad"
              placeholder="••••••"
              placeholderTextColor={colors.mutedLight}
              style={[styles.field, styles.otp]}
              autoFocus
              maxLength={6}
              textContentType="oneTimeCode"
              autoComplete="one-time-code"
            />
            {err ? <Text style={styles.err} testID="login-error">{err}</Text> : null}
            <Button title={challenge?.is_new_user ? "Continue" : "Verify & Sign In"} size="lg" loading={busy} disabled={otp.length !== 6} onPress={verifyOtp} style={{ marginTop: 16 }} testID="login-verify-button" />
            <Pressable onPress={requestOtp} disabled={wait > 0 || busy} style={styles.resend} testID="login-resend-otp" accessibilityRole="button" accessibilityState={{ disabled: wait > 0 || busy }}>
              <Text style={[styles.resendText, wait > 0 && { color: colors.muted }]}>
                {wait > 0 ? `Didn't get it? Ask again in 0:${String(wait).padStart(2, "0")}` : challenge?.next_via === "whatsapp" ? "Get the OTP on WhatsApp" : "Resend OTP"}
              </Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text style={styles.title}>Complete your profile</Text>
            <Text style={styles.sub}>Tell us about yourself to get started</Text>

            <Text style={styles.label}>First Name *</Text>
            <TextInput
              testID="login-firstname-input"
              value={firstName}
              onChangeText={setFirstName}
              placeholder="First name"
              placeholderTextColor={colors.mutedLight}
              style={[styles.field, styles.inputStandalone]}
              autoFocus
            />
            <Text style={styles.label}>Last Name</Text>
            <TextInput
              testID="login-lastname-input"
              value={lastName}
              onChangeText={setLastName}
              placeholder="Last name"
              placeholderTextColor={colors.mutedLight}
              style={[styles.field, styles.inputStandalone]}
            />
            <Text style={styles.label}>Date of Birth</Text>
            <TextInput
              testID="login-dob-input"
              value={dob}
              onChangeText={(t) => setDob(formatDobInput(t))}
              placeholder="DD/MM/YYYY"
              placeholderTextColor={colors.mutedLight}
              style={[styles.field, styles.inputStandalone]}
              keyboardType="number-pad"
              maxLength={10}
            />
            {dob.trim().length > 0 && !isValidDob(dob) && (
              dob.length === 10 ||
              (dob.length >= 2 && (Number(dob.slice(0, 2)) < 1 || Number(dob.slice(0, 2)) > 31)) ||
              (dob.length >= 5 && (Number(dob.slice(3, 5)) < 1 || Number(dob.slice(3, 5)) > 12))
            ) ? <Text style={styles.err}>Enter a real date of birth (DD/MM/YYYY)</Text> : null}
            <Text style={styles.label}>Email</Text>
            <TextInput
              testID="login-email-input"
              value={email}
              onChangeText={(t) => setEmail(t.replace(/\s/g, ""))}
              placeholder="email@example.com"
              placeholderTextColor={colors.mutedLight}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.field, styles.inputStandalone]}
            />
            {email.trim() && !isValidEmail(email) ? (
              <Text style={styles.err}>
                {!email.includes("@") ? "Email must contain @ (e.g. name@gmail.com)" : "Enter a valid email (e.g. name@gmail.com)"}
              </Text>
            ) : null}
            <Text style={styles.label}>Gender</Text>
            <View style={styles.genderRow}>
              {["Male", "Female", "Other"].map((g) => (
                <Pressable key={g} onPress={() => setGender(g)} style={[styles.genderBtn, gender === g && styles.genderActive]} testID={`login-gender-${g.toLowerCase()}`}>
                  <Text style={[styles.genderText, gender === g && styles.genderActiveText]}>{g}</Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.label}>Referral Code (optional)</Text>
            <TextInput
              testID="login-referral-input"
              value={referralCode}
              onChangeText={(t) => setReferralCode(t.toUpperCase())}
              placeholder="Enter referral code"
              placeholderTextColor={colors.mutedLight}
              autoCapitalize="characters"
              style={[styles.field, styles.inputStandalone]}
            />
            {err ? <Text style={styles.err} testID="login-error">{err}</Text> : null}
            <Button title="Create Account" size="lg" loading={busy} disabled={!firstName.trim() || (dob.trim().length > 0 && !isValidDob(dob))} onPress={completeRegistration} style={{ marginTop: 16 }} testID="login-register-button" />
            <Pressable onPress={() => { if (router.canGoBack()) router.back(); else router.replace("/"); }} style={styles.resend} testID="login-skip-profile">
              <Text style={styles.resendText}>Skip for now</Text>
            </Pressable>
          </>
        )}

        <View style={styles.secure}>
          <ShieldCheck size={16} color={colors.success} />
          <Text style={styles.secureText}>256-bit encrypted · Secure OTP login</Text>
        </View>
      </KeyboardAwareScrollView>
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  back: { width: 44, height: 44, justifyContent: "center", marginBottom: 16 },
  title: { fontFamily: fonts.displayBold, fontSize: 30, letterSpacing: -0.3, color: colors.onSurface, marginTop: 20 },
  sub: { fontFamily: fonts.regular, fontSize: 14, color: colors.muted, marginTop: 6, marginBottom: 24 },
  label: { fontFamily: fonts.semibold, fontSize: 13, color: colors.onSurfaceTertiary, marginBottom: 8, marginTop: 12 },
  field: { flexDirection: "row", alignItems: "center", gap: 8, height: 56, borderRadius: 18, borderWidth: 1, borderColor: colors.liquidRimMid, paddingHorizontal: 16, backgroundColor: colors.glassCard },
  cc: { fontFamily: fonts.semibold, fontSize: 16, color: colors.onSurface },
  inputStandalone: { fontFamily: fonts.semibold, fontSize: 17, color: colors.onSurface },
  input: { flex: 1, fontFamily: fonts.semibold, fontSize: 17, color: colors.onSurface, height: 52 },
  otp: { fontFamily: fonts.black, fontSize: 26, letterSpacing: 10, color: colors.onSurface, textAlign: "center" },
  hint: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 8 },
  err: { fontFamily: fonts.medium, fontSize: 13, color: colors.error, marginTop: 12 },
  demo: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.brandTertiary, borderRadius: radius.md, padding: 12, borderWidth: 1, borderColor: colors.goldHair },
  demoText: { flex: 1, fontFamily: fonts.medium, fontSize: 14, color: colors.onBrandTertiary },
  demoCode: { fontFamily: fonts.black, letterSpacing: 2 },
  fill: { backgroundColor: colors.brandPrimary, borderRadius: radius.pill, paddingHorizontal: 12, height: 32, justifyContent: "center" },
  fillText: { fontFamily: fonts.semibold, fontSize: 12, color: colors.onBrandPrimary },
  resend: { alignSelf: "center", padding: 12, marginTop: 8 },
  resendText: { fontFamily: fonts.semibold, fontSize: 14, color: colors.brandSecondary },
  secure: { flexDirection: "row", alignItems: "center", gap: 8, justifyContent: "center", marginTop: 32 },
  secureText: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
  genderRow: { flexDirection: "row", gap: 10 },
  genderBtn: {
    flex: 1,
    height: 48,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
  },
  genderActive: { borderColor: colors.brandPrimary, backgroundColor: colors.brandTertiary },
  genderText: { fontFamily: fonts.semibold, fontSize: 14, color: colors.muted },
  genderActiveText: { color: colors.brandSecondary },
}));
