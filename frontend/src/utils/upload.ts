import { File } from "expo-file-system";
import { Platform } from "react-native";

/**
 * Multipart form for a local file (image/audio/document) that works on web and on real phones.
 *
 * On phones the file must go in as an expo-file-system File. This Expo runtime replaces fetch with its own, and that
 * one refuses React Native's old `{ uri, type, name }` part with "Unsupported FormDataPart implementation", which is
 * what stopped the profile photo, PAN card, cheque and KYC selfie uploads. A File reads its own bytes and is accepted.
 */
export async function uploadForm(uri: string, field = "file", name = "upload.jpg") {
  const form = new FormData();
  if (Platform.OS === "web") {
    try {
      const res = await fetch(uri);
      const blob = await res.blob();
      form.append(field, blob, name);
    } catch {
      form.append(field, { uri, type: "image/jpeg", name } as any);
    }
    return form;
  }
  let part: any;
  try {
    const file = new File(uri);
    if (file.exists) part = file;
  } catch {
    part = undefined;
  }
  // Last resort for a location File cannot open: the old form, which still works where React Native's own fetch is in use
  form.append(field, part ?? ({ uri, type: "image/jpeg", name: name || "upload.jpg" } as any));
  return form;
}
