import { message } from "@tauri-apps/plugin-dialog";
import { t } from "../../base/l10n";
import { product } from "../product";

/** Asks in a dialog; true for `ok`. */
export async function confirm(text: string, ok: string, kind: "info" | "warning" = "warning"): Promise<boolean> {
  const answer = await message(text, { title: product.name, kind, buttons: { ok, cancel: t("Cancel") } });
  return answer === ok || answer === "Ok";
}
