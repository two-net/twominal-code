// Pictures for an agent: of a kind and a size that models take.

import { t } from "../../base/l10n";

const KINDS = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** Larger ones are made smaller by the models anyway, or refused. */
const LONGEST_SIDE = 2000;
const BYTES = 3.5 * 1024 * 1024;

export async function picture(file: Blob): Promise<{ mimeType: string; data: string }> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error(t("it is not a picture that can be read."));
  });
  try {
    const scale = Math.min(1, LONGEST_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && KINDS.has(file.type) && file.size <= BYTES) return { mimeType: file.type, data: await base64(file) };
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const [type, quality] of [["image/png"], ["image/jpeg", 0.85]] as const) {
      const made = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
      if (made && made.size <= BYTES) return { mimeType: type, data: await base64(made) };
    }
    throw new Error(t("it is too large."));
  } finally {
    bitmap.close();
  }
}

async function base64(blob: Blob): Promise<string> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error(t("it cannot be read.")));
    reader.readAsDataURL(blob);
  });
  return url.slice(url.indexOf(",") + 1);
}
