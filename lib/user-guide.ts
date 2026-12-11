// [fork] Staff manual linked from the user menu ("Benutzerhandbuch").

/**
 * Static copy of docs/anleitung/tauschboerse-anleitung.html, written by
 * docs/anleitung/build-anleitungen.py. Rebuild after editing the manual.
 */
export const USER_GUIDE_URL = "/anleitung/benutzerhandbuch.html";

/** Opens the manual in a new tab so the app keeps its state. */
export function openUserGuide() {
  window.open(USER_GUIDE_URL, "_blank", "noopener,noreferrer");
}
