# Outlook-Anbindung einrichten (Microsoft 365)

Diese Anleitung beschreibt, wie BetterShift an Microsoft 365 angebunden wird: Dienste von Rotationen erscheinen als Termine im Kalender von office@, und Tausch-Aktionen versenden Benachrichtigungs-Mails.

## Inhalt

1. [Überblick](#überblick)
2. [App-Registrierung (Entra Admin Center)](#app-registrierung-entra-admin-center)
3. [Berechtigungen](#berechtigungen)
4. [Auf office@ beschränken (wichtig)](#auf-office-beschränken-wichtig)
5. [Konfiguration](#konfiguration)
6. [Testen](#testen)
7. [office@ abgleichen](#office-abgleichen)
8. [Fehlerbilder](#fehlerbilder)
9. [Grenzen](#grenzen)

---

## Überblick

Die Bedienung von Rotationen, Tauschbörse und persönlichem Kalender-Feed sowie den Betrieb beschreibt [`ROTATION_AND_SWAPS.md`](ROTATION_AND_SWAPS.md).

- **office@ ist der Organisator.** Die App legt Termine im Kalender dieses Postfachs an, ändert sie und sagt sie ab. Pro Platz gibt es einen ganztägigen Termin (Status „Frei", ohne Erinnerung); eingeladen ist der aktuelle Platzinhaber (und das Team, siehe „Termine ans Team“). Bei Tausch oder Umbesetzung wird der Termin des bisherigen Inhabers abgesagt und der neue Inhaber eingeladen. Nach dem Update auf diese Version sagt der erste Abgleich alle künftigen Termine im alten Format (ein Termin pro Dienst) ab und lädt pro künftigem Platz neu ein — jeder Teilnehmer bekommt einmalig eine Absage plus eine Einladung je künftigem Platz (bei einem Jahr voller Samstage mehrere Dutzend Mails pro Person), die Exchange teils verzögert zustellt. Informiere das Team vorher.
- **Weitere Termine derselben Rotation:** Schließtage als ganztägiger Termin ohne Teilnehmer; jedes Dienstfrei (bei eingeschaltetem Dienstfrei) als ganztägiger Termin mit der Person als Teilnehmer. Alle Termine haben Status „Frei“. Einzelheiten in [`ROTATION_AND_SWAPS.md`](ROTATION_AND_SWAPS.md), Abschnitt 4a.
- **Urlaubstermine:** Jeder genehmigte Urlaub wird ein ganztägiger Termin mit der Person als Teilnehmer und Status „Frei". Sie gehören zu keiner Rotation und entstehen für jede Person mit E-Mail-Adresse, sobald Outlook eingerichtet ist, unabhängig vom Schalter einer Rotation. Nach dem Update auf diese Version bekommen Personen ohne Outlook-fähige Rotation beim ersten Abgleich eine Einladung je künftigem genehmigtem Urlaub. Informiere das Team vorher. Einzelheiten in [`ROTATION_AND_SWAPS.md`](ROTATION_AND_SWAPS.md), Abschnitt 4b.
- Abwesenheiten mit Uhrzeit erscheinen als Termin mit Uhrzeit (Status Frei).
- **Termine ans Team:** Ist in einem Kalender „Termine in Outlook ans Team schicken“ eingeschaltet, lädt office@ das Team zu jedem Termin mit ein – zu jedem Dienst-Platz, jedem Dienstfrei, jedem Schließtag der Rotationen mit „In Outlook (office@) eintragen“ und zu jedem genehmigten Urlaub. Es bleibt ein Termin pro Eintrag mit dem Titel des Inhabers (z. B. „Günther Urlaub“); eingeladen sind der Inhaber und dazu Besitzer und alle mit Zuweisung. Das sind pro Eintrag und pro Änderung zusätzliche Einladungen bzw. Aktualisierungen für jedes Mitglied; beim Einschalten nennt die App die Zahlen und fragt nach. office@ verschickt höchstens 30 Termine pro Abgleich, beim Standardintervall (60 Sekunden) also höchstens 30 pro Minute; eine große Welle verteilt sich entsprechend über mehrere Minuten, Absagen zuerst. Nach dem Update auf die Version mit einem Termin pro Eintrag (Dezember 2026) sagt der erste Abgleich alle bisherigen eigenen Team-Termine („… frei“ usw.) einmal ab und aktualisiert die Termine der Inhaber. Informiere das Team vorher. Einzelheiten in [`ROTATION_AND_SWAPS.md`](ROTATION_AND_SWAPS.md), Abschnitt 4b.
- **Wie weit im Voraus:** Pro Rotation werden Plätze, Dienstfrei und Schließtage nur bis zu einer Grenze eingetragen (Standard 3 Monate, einstellbar 1–24 Monate oder unbegrenzt, siehe [`ROTATION_AND_SWAPS.md`](ROTATION_AND_SWAPS.md) Abschnitt 7); Urlaubstermine sind nicht begrenzt. Nach dem Update auf diese Version sagt der erste Abgleich alle schon verschickten Termine hinter 3 Monaten ab (Absagetext: Der Termin kommt automatisch neu, sobald er weniger als 3 Monate entfernt ist); je Rotation mit einem Jahr Vorlauf sind das mehrere Dutzend Absagen pro Person. Informiere das Team vorher.
- **Exchange verschickt den Rest**: Einladungen, Aktualisierungen und Absagen kommen von Exchange selbst, die App sendet sie nicht.
- **Benachrichtigungs-Mails** werden über Graph `sendMail` von office@ verschickt: Tausch (neues Angebot, Direktanfrage, angenommen, abgelehnt, erzwungener Tausch, Ausgleich), Dienstfrei (Sperre, Vorschläge, Antworten, Erinnerung) und Urlaub (Anträge, Entscheidungen, direkte Einträge). Jeder Benutzer kann die Arten auf `/swaps` unter „Benachrichtigungen" einzeln abschalten.
- Benötigt wird **eine** Entra-App mit Anwendungsberechtigungen (kein Benutzer-Login, kein Redirect).
- Ohne Konfiguration bleibt alles aus; die App verhält sich wie ohne Phase 3. Pro Rotation gibt es zusätzlich den Schalter „In Outlook (office@) eintragen".
- Bei `AUTH_ENABLED=false` sind Sync und Mails immer aus.

## App-Registrierung (Entra Admin Center)

1. *Identität › Anwendungen › App-Registrierungen › Neue Registrierung*.
2. Name `BetterShift`, Kontotyp **Nur dieses Organisationsverzeichnis** (Single Tenant), **keine** Umleitungs-URI.
3. Auf der Übersichtsseite notieren:
   - *Verzeichnis-ID (Mandant)* → `OUTLOOK_TENANT_ID`
   - *Anwendungs-ID (Client)* → `OUTLOOK_CLIENT_ID`
4. *Zertifikate & Geheimnisse › Neuer geheimer Clientschlüssel* → den **Wert** (nicht die ID) sofort kopieren → `OUTLOOK_CLIENT_SECRET`.
5. **Ablaufdatum des Geheimnisses notieren und eine Kalendererinnerung davor setzen.** Ein abgelaufenes Geheimnis zeigt sich als `outlook.auth_failed` im Audit-Log (siehe [Fehlerbilder](#fehlerbilder)).

## Berechtigungen

*API-Berechtigungen › Berechtigung hinzufügen › Microsoft Graph › Anwendungsberechtigungen*:

| Berechtigung | Wofür |
| --- | --- |
| `Calendars.ReadWrite` | Termine in office@ anlegen, ändern, absagen, nächtlich vergleichen |
| `Mail.Send` | Benachrichtigungs-Mails von office@ |

Anschließend **Administratorzustimmung erteilen**.

## Auf office@ beschränken (wichtig)

Anwendungsberechtigungen gelten standardmäßig für **jedes** Postfach im Mandanten. Ohne Einschränkung könnte die App (und jeder, der das Client-Secret kennt) alle Kalender lesen und in fremdem Namen Mails senden. Deshalb auf office@ begrenzen, mit Exchange Online RBAC for Applications (PowerShell, nach `Connect-ExchangeOnline`):

```powershell
New-ServicePrincipal -AppId <OUTLOOK_CLIENT_ID> -ObjectId <Objekt-ID der Unternehmensanwendung> -DisplayName "BetterShift"
New-ManagementScope -Name "BetterShift office" -RecipientRestrictionFilter "PrimarySmtpAddress -eq 'office@firma.at'"
New-ManagementRoleAssignment -App <OUTLOOK_CLIENT_ID> -Role "Application Calendars.ReadWrite" -CustomResourceScope "BetterShift office"
New-ManagementRoleAssignment -App <OUTLOOK_CLIENT_ID> -Role "Application Mail.Send" -CustomResourceScope "BetterShift office"
Test-ServicePrincipalAuthorization -Identity <OUTLOOK_CLIENT_ID> -Resource office@firma.at
```

Die *Objekt-ID der Unternehmensanwendung* steht unter *Identität › Anwendungen › Unternehmensanwendungen › BetterShift* (nicht die Objekt-ID der App-Registrierung). `Test-ServicePrincipalAuthorization` sollte für office@ `InScope = True` melden und für ein anderes Postfach `False`.

**Danach die mandantenweiten Graph-Anwendungsberechtigungen aus dem vorigen Abschnitt wieder entfernen.** Die RBAC-Zuweisung erteilt die Rechte bereits eingeschränkt; solange die mandantenweite Zustimmung besteht, gilt sie weiterhin für alle Postfächer.

**Wartezeit:** RBAC-Zuweisungen in Exchange brauchen oft bis zu etwa 30 Minuten, bis sie wirken. Ein früher `outlook.auth_failed` direkt nach der Einrichtung ist daher normal; der Sync versucht es nach der Pause von selbst erneut.

Hintergrund: Microsoft-Artikel „Role Based Access Control for Applications in Exchange Online" (learn.microsoft.com).

## Konfiguration

Die Variablen stehen mit Erklärung in `.env.example` (Abschnitt „[fork] Outlook / Microsoft 365"):

| Variable | Bedeutung |
| --- | --- |
| `OUTLOOK_TENANT_ID` | Verzeichnis-ID (Mandant) |
| `OUTLOOK_CLIENT_ID` | Anwendungs-ID (Client) |
| `OUTLOOK_CLIENT_SECRET` | Wert des Clientschlüssels |
| `OUTLOOK_ORGANIZER` | Postfach des Organisators, z. B. `office@firma.at` |
| `OUTLOOK_SYNC_INTERVAL_SECONDS` | Scan-Intervall, Standard 60, Minimum 15 |
| `OUTLOOK_DRY_RUN` | `true` = Graph-Aufrufe nur loggen; braucht nur `OUTLOOK_ORGANIZER` |

Die ersten vier sind Pflicht; fehlt eine, bleibt der Sync aus. `docker-compose`:

```yaml
services:
  bettershift:
    environment:
      OUTLOOK_TENANT_ID: "00000000-0000-0000-0000-000000000000"
      OUTLOOK_CLIENT_ID: "00000000-0000-0000-0000-000000000000"
      OUTLOOK_CLIENT_SECRET: "${OUTLOOK_CLIENT_SECRET}"
      OUTLOOK_ORGANIZER: "office@firma.at"
```

Das Secret besser in einer `.env`-Datei neben der Compose-Datei oder als Docker-Secret halten, nicht im Klartext einchecken. Danach den Container neu starten (`docker compose up -d`).

Die Anmelde-E-Mail eines Benutzers muss seine Microsoft-365-Adresse sein; sie wird als Teilnehmer- und Empfängeradresse verwendet.

## Testen

1. **Trockenlauf**: `OUTLOOK_ORGANIZER=office@example.test`, `OUTLOOK_DRY_RUN=true`, `OUTLOOK_SYNC_INTERVAL_SECONDS=15` setzen. Beim Einschalten des Schalters einer Rotation erscheint im Server-Log je künftigem Platz eine Zeile `[Outlook dry-run] create …` (ganztägig, Status Frei, ein Teilnehmer); ein Tausch erzeugt ein `cancel` an den bisherigen und ein `create` (Einladung) für den neuen Inhaber sowie ein `update` am Termin des Partners (Zeile „Mit: …"), dazu `mail "…"`; Ausschalten erzeugt `cancel`.
2. **Echt**: Dry-Run abschalten und die vier Pflichtvariablen setzen. Den Schalter für **eine** Rotation aktivieren und prüfen:
   - Im office@-Kalender steht pro künftigem Platz ein ganztägiger Termin (Status Frei).
   - Ein Teilnehmer hat die Einladung im Posteingang.
   - Zwei Dienste tauschen lassen: Die Absagen an die bisherigen und die Einladungen an die neuen Inhaber (plus Aktualisierung der Partner-Termine) kommen innerhalb etwa einer Minute.
   - Ein Angebot erzeugt eine Mail von office@ an die richtigen Empfänger.
   - Bei eingeschaltetem Dienstfrei: Der Inhaber hat einen ganztägigen Dienstfrei-Termin (Status Frei); nach „Verschieben" wandert er auf den neuen Tag.
   - Einen Urlaub für einen Teilnehmer eintragen: Er bekommt einen ganztägigen Urlaubs-Termin (Status Frei) und eine Mail; betroffene Dienste werden abgesagt bzw. neu eingeladen. Storno entfernt den Termin wieder.
   - Eine Abwesenheit „Teil des Tages“ eintragen: Termin mit Uhrzeit, keine Änderung an Diensten.
   - In einem Testkalender mit einer Rotation (Outlook an) und zwei Mitgliedern „Termine in Outlook ans Team schicken“ einschalten: Die App zeigt „office@ verschickt damit N Termine an M Personen“ und fragt nach. Nach der Bestätigung bekommt das andere Mitglied Einladungen zu den Diensten, Dienstfreien und Schließtagen (Status Frei, ohne Erinnerung; auf Seiten des Eingeladenen prüfen); der Inhaber bekommt eine Aktualisierung seines Termins, keinen zweiten. Danach für eine Person Urlaub eintragen: Beide bekommen denselben Termin „… Urlaub“. Schalter wieder aus: Das andere Mitglied wird aus allen Terminen entfernt (prüfen, dass Exchange ihm eine Absage schickt), der Inhaber behält seinen Termin.
   - Den Zeitraum der Rotation auf 1 Monat verkleinern: Die App nennt vorher die Zahl der Absagen; die Teilnehmer bekommen Absagen mit dem Hinweis „wird automatisch neu eingeladen …". Wieder auf 3 Monate stellen: Die Termine kommen als neue Einladungen.
   - Eine Rotation ausschalten, die Schließeinträge hat: Der Schließtermin (ohne Teilnehmer) muss aus dem Kalender verschwinden. Graph lehnt die Absage dafür mit 400 ab; die App löscht ihn dann stattdessen.
3. Erst danach weitere Rotationen aktivieren.

**Warnung zum Trockenlauf:** Der Trockenlauf legt Termin-IDs `dry-…` in `outlook_events` ab. Bevor du auf den echten Betrieb umstellst, den Container stoppen, `./data` sichern und diese Einträge löschen:

```bash
docker compose run --rm --no-deps --entrypoint node bettershift -e "const D=require('better-sqlite3');const db=new D('/app/data/sqlite.db');console.log(db.prepare(\"delete from outlook_events where event_id like 'dry-%'\").run())"
```

Erst danach `OUTLOOK_DRY_RUN=false` setzen. Sonst werden diese Termine nie wirklich verschickt, und spätere Änderungen daran schlagen fehl.

## office@ abgleichen

Für Termine, die BetterShift in office@ angelegt hat, zu denen es in BetterShift aber keinen Eintrag mehr gibt (z. B. alte Dienste nach dem Neuplanen einer Rotation aus der Zeit vor dem Dezember-2026-Update, verlorene oder doppelte Termine), gibt es im Adminbereich unter **Outlook** die Schaltfläche **office@ abgleichen** (nur Admins, nur mit eingerichtetem Outlook).

1. Die App liest alle künftigen Termine von office@ und zeigt die verwaisten mit Datum, Titel und Zahl der Teilnehmer. Es wird noch nichts verändert.
2. Nach der Bestätigung sagt der Worker sie nach und nach ab (zusammen mit dem normalen Abgleich höchstens 30 pro Minute, Absagen zuerst); jeder Teilnehmer bekommt eine Absage, Termine ohne Teilnehmer werden gelöscht. Die Seite zeigt den Fortschritt; ein Neustart des Containers setzt die Warteschlange fort.

**Woran die App ihre Termine erkennt:** office@ ist Organisator und der Termin trägt die unsichtbare Markierung „BetterShift“ (eine erweiterte MAPI-Eigenschaft, die seit diesem Update jeder neu angelegte oder geänderte Termin bekommt) – oder, bei älteren Terminen, er hat eine Graph-`transactionId` **und** sein Text enthält den Link `{BETTER_AUTH_URL}/swaps`. Von Hand angelegte Termine in office@ haben keine `transactionId` und werden nie angefasst. Wurde `BETTER_AUTH_URL` seit dem Anlegen geändert, erkennt die App ältere unmarkierte Termine nicht mehr; sie bleiben dann stehen.

Im Trockenlauf findet der Abgleich nur Termine, die der laufende Prozess seit dem Start angelegt hat, und schreibt die Absagen nur ins Log. Es gibt keinen automatischen Lauf.

## Fehlerbilder

| Symptom | Ursache und Abhilfe |
| --- | --- |
| Audit-Log `outlook.auth_failed`, Sync pausiert 15 Minuten | Graph antwortet mit 401/403: Clientschlüssel abgelaufen oder falsch, Administratorzustimmung fehlt oder der RBAC-Bereich passt nicht zu `OUTLOOK_ORGANIZER`. Ursache beheben; nach der Pause läuft der Sync von selbst weiter. Keine Änderung geht verloren. |
| Statuszeile der Rotation meldet Fehler bei einzelnen Diensten | Einzelfehler pro Termin; die App versucht es mit wachsendem Abstand (1, 5, 15, 60 Minuten, danach stündlich) erneut. Der Text der Statuszeile nennt die Graph-Meldung. |
| Urlaub-Tab meldet „Outlook: … Urlaubstermine fehlerhaft" | wie Einzelfehler; meist ungültige Adresse der Person. |
| `ErrorInvalidRecipients` oder unbekannte Adresse | Die Anmelde-E-Mail des Teilnehmers ist keine Microsoft-365-Adresse. Adresse des Benutzers korrigieren. |
| Termin in office@ wurde von Hand geändert oder gelöscht | Der nächtliche Vollabgleich (täglich um 03:00 Serverzeit) stellt den Sollzustand wieder her (Änderungen an Zeit, Betreff, Teilnehmern; gelöschte Termine werden neu angelegt). |
| Nichts passiert | Prüfen, dass alle vier Pflichtvariablen gesetzt sind (oder `OUTLOOK_DRY_RUN` mit `OUTLOOK_ORGANIZER`), `AUTH_ENABLED` nicht `false` ist und der Schalter der Rotation an ist. Ohne Konfiguration zeigt die Rotationsseite den Schalter deaktiviert mit „nicht eingerichtet". |

## Grenzen

- **Eine Serverinstanz.** Der Sync-Worker läuft im Prozess; mehrere Replikas würden doppelt synchronisieren.
- **Mails werden mindestens einmal zugestellt.** Stürzt der Server zwischen dem Versand und dem Speichern des Status ab, kann eine Mail ein zweites Mal gesendet werden.
- Mails werden in der Sprache `DEFAULT_LOCALE` verschickt, nicht pro Empfänger.
- **Keine Übernahme bestehender Termine**: Termine, die schon von Hand in office@ stehen, werden weder erkannt noch verknüpft. Die Rotation sollte in einem Zeitraum ohne manuelle Dienst-Termine starten.
- Vergangene und bereits begonnene Dienste werden nie angefasst.
