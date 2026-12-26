// Links in what others wrote, such as the page of an extension or a PDF.

import { message } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { t } from "../../base/l10n";
import { errorMessage } from "../../platform/ipc";
import { notifications } from "../notifications/notifications";
import { product } from "../product";

/** Opens a link to the web or to a mail address, if the user says so: its text can say something else than where it goes. */
export async function openForeignLink(href: string): Promise<void> {
  if (!/^(https?|mailto):/i.test(href)) return;
  const answer = await message(t("Open this link?\n\n{0}", href), { title: product.name, kind: "info", buttons: { ok: t("Open"), cancel: t("Cancel") } });
  if (answer === t("Open") || answer === "Ok") await openUrl(href).catch((error) => notifications.error(errorMessage(error)));
}
