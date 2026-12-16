/**
 * Verify e-mail: the customer enters their address, gets a 6-digit code by e-mail (sent by the store) and types it here.
 * The server marks the address verified only when the code matches; changing the address later needs a new check.
 */
import { useRouter } from "expo-router";
import { CircleCheck, MailCheck, Pencil } from "lucide-react-native";
import React, { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import Animated, { FadeInDown, ZoomIn } from "react-native-reanimated";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { ScreenHeader } from "@/src/components/Header";
import { useToast } from "@/src/components/Toast";
import { haptic } from "@/src/components/tools/haptics";
import { Button, Card } from "@/src/components/ui";
import { api } from "@/src/api";
import { useApp, type User } from "@/src/store/AppContext";
import { colors, fonts, radius, themed } from "@/src/theme";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function VerifyEmail() {
  const { user, patchUser } = useApp();
  const router = useRouter();
  const toast = useToast();
  const verified = !!user?.email_verified;
  const [email, setEmail] = useState(user?.email || "");
  const [step, setStep] = useState<"email" | "code" | "done">(verified ? "done" : "email");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const codeRef = useRef<any>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  const send = async () => {
    const e = email.trim().toLowerCase();
    if (!EMAIL_RE.test(e)) return toast("info", "Check your e-mail", "Enter a valid e-mail address");
    setBusy(true);
    try {
      const r = await api<{ already?: boolean }>("/me/email/send-code", { method: "POST", body: { email: e } });
      if (r.already) {
        setStep("done");
      } else {
        setStep("code");
        setCode("");
        setWait(30);
        toast("success", "Code sent", `Check ${e} (and the spam folder)`);
        setTimeout(() => codeRef.current?.focus(), 300);
      }
    } catch (err: any) {
      toast("error", "Could not send the code", err.message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async (c = code) => {
    if (!/^\d{6}$/.test(c)) return;
    setBusy(true);
    try {
      const u = await api<User>("/me/email/verify", { method: "POST", body: { code: c } });
      patchUser({ email: u.email, email_verified: true });
      haptic.success();
      setStep("done");
    } catch (err: any) {
      haptic.error?.();
      setCode("");
      toast("error", "Not verified", err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.root} testID="verify-email-screen">
      <GlassBackdrop />
      <ScreenHeader title="Verify e-mail" subtitle="Secure your account and receive invoices" showBack />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
          <Animated.View entering={FadeInDown.duration(260)} style={styles.hero}>
            <View style={[styles.heroIcon, { backgroundColor: step === "done" ? colors.successTint : colors.brandTertiary }]}>
              {step === "done" ? <CircleCheck size={40} color={colors.success} /> : <MailCheck size={40} color={colors.brandSecondary} />}
            </View>
          </Animated.View>

          {step === "done" ? (
            <Animated.View entering={ZoomIn.duration(260)}>
              <Card>
                <Text style={styles.title}>E-mail verified</Text>
                <Text style={styles.sub}>{user?.email}</Text>
                <Text style={[styles.note, { marginTop: 10 }]}>Invoices and important account messages will be sent here.</Text>
                <Button title="Done" onPress={() => router.back()} style={{ marginTop: 18 }} testID="verify-email-done" />
                <Pressable onPress={() => { setStep("email"); setEmail(""); }} style={styles.link} testID="verify-email-change">
                  <Pencil size={14} color={colors.brandDeep} />
                  <Text style={styles.linkText}>Use a different e-mail</Text>
                </Pressable>
              </Card>
            </Animated.View>
          ) : (
            <Card>
              <Text style={styles.label}>E-mail address</Text>
              <TextInput
                value={email}
                onChangeText={(v) => { setEmail(v.trim()); if (step === "code") setStep("email"); }}
                placeholder="you@example.com"
                placeholderTextColor={colors.mutedLight}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                textContentType="emailAddress"
                autoComplete="email"
                editable={!busy}
                style={styles.input}
                testID="verify-email-input"
              />
              {step === "email" ? (
                <Button title="Send code" loading={busy} disabled={busy} onPress={send} style={{ marginTop: 16 }} testID="verify-email-send" />
              ) : (
                <Animated.View entering={FadeInDown.duration(220)}>
                  <Text style={[styles.label, { marginTop: 18 }]}>6-digit code</Text>
                  <TextInput
                    ref={codeRef}
                    value={code}
                    onChangeText={(v) => {
                      const c = v.replace(/\D/g, "").slice(0, 6);
                      setCode(c);
                      if (c.length === 6) verify(c);
                    }}
                    placeholder="••••••"
                    placeholderTextColor={colors.mutedLight}
                    keyboardType="number-pad"
                    textContentType="oneTimeCode"
                    autoComplete="one-time-code"
                    maxLength={6}
                    editable={!busy}
                    style={[styles.input, styles.code]}
                    testID="verify-email-code"
                  />
                  <Button title="Verify" loading={busy} disabled={busy || code.length !== 6} onPress={() => verify()} style={{ marginTop: 16 }} testID="verify-email-verify" />
                  <Pressable disabled={wait > 0 || busy} onPress={send} style={styles.link} testID="verify-email-resend">
                    <Text style={[styles.linkText, wait > 0 && { color: colors.mutedLight }]}>{wait > 0 ? `Resend code in ${wait}s` : "Resend code"}</Text>
                  </Pressable>
                </Animated.View>
              )}
              <Text style={[styles.note, { marginTop: 14 }]}>We will e-mail you a code. It expires in 10 minutes.</Text>
            </Card>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  hero: { alignItems: "center", marginVertical: 18 },
  heroIcon: { width: 88, height: 88, borderRadius: 44, alignItems: "center", justifyContent: "center" },
  title: { fontFamily: fonts.bold, fontSize: 20, color: colors.onSurface, textAlign: "center" },
  sub: { fontFamily: fonts.semibold, fontSize: 15, color: colors.brandDeep, textAlign: "center", marginTop: 6 },
  note: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, textAlign: "center", lineHeight: 19 },
  label: { fontFamily: fonts.semibold, fontSize: 13, color: colors.muted, marginBottom: 8 },
  input: {
    fontFamily: fonts.medium, fontSize: 16, color: colors.onSurface, borderWidth: 1, borderColor: colors.border,
    borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 13, backgroundColor: colors.surfaceTertiary,
  },
  code: { fontFamily: fonts.bold, fontSize: 24, letterSpacing: 10, textAlign: "center" },
  link: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 14, paddingVertical: 4 },
  linkText: { fontFamily: fonts.semibold, fontSize: 14, color: colors.brandDeep },
}));
