# Austeilen – Desktop-App für ByCS-Drive (Windows)

Teilt Dateien an alle Schüler einer Klasse aus – direkt über den ByCS-Drive-Ordner im Explorer. Die App kopiert die Dateien in die Schüler-Spaces, der **ByCS-Drive-Client** lädt sie hoch. Keine Anmeldung, keine Daten an fremde Server.

**Voraussetzungen:** Windows-PC mit **Microsoft Edge** oder **Google Chrome** · ByCS-Drive-Client läuft und zeigt die Schüler-Spaces im Explorer (z. B. `C:\Users\<Name>\bycsdrive\9b – Anna Muster`).

## Dateien

| Datei | Zweck |
|---|---|
| `Austeilen.html` | Die App (alles in einer Datei) |
| `manifest.webmanifest`, `icon.svg` | Nur für die Installation als App von einer Webadresse |

## Nutzen – zwei Wege

**A · Einfach (ohne Webserver):** `Austeilen.html` in Edge öffnen (Rechtsklick → Öffnen mit → Microsoft Edge). Für ein Desktop-Symbol: in Edge `…` → *Weitere Tools* → *Verknüpfung erstellen* bzw. Datei an die Taskleiste anheften.

**B · Als echte App mit eigenem Fenster:** Die drei Dateien auf eine **https-Adresse** legen (Schulhomepage, Webspace des Sachaufwandsträgers). Dann in Edge die Seite öffnen → `…` → **Apps → Diese Seite als App installieren**. Die App erscheint im Startmenü und auf dem Desktop.

## Erster Start

1. **ByCS-Drive-Ordner wählen** → den Ordner `bycsdrive` auswählen → Zugriff erlauben.
2. Beim nächsten Start fragt der Browser noch einmal nach – dort **„Bei jedem Besuch zulassen“** wählen.

## Bedienung

- **Austeilen:** Dateien/Ordner hineinziehen (auch direkt aus dem Explorer) oder wählen → Klasse → Fach und Unterordner (alle Ebenen) → *An X Schüler austeilen*. Bilder werden automatisch zu PDF.
- **Ordner:** Fächer und Unterordner als Baum bauen → *Bei Schülern aktualisieren*.
- **Klassen** erkennt die App am Namen der Spaces: `9b – Anna Muster` → Klasse „9b“.
- Neue Schüler-Spaces und Berechtigungen: weiterhin im Browser-Werkzeug in ByCS-Drive (Reiter „Klasse“ / „Rechte“).

## Für das Kollegium bereitstellen

- **Am einfachsten:** `Austeilen.html` in den gemeinsamen **Lehrerordner** in ByCS-Drive legen. Jede Lehrkraft öffnet die Datei dort im Explorer mit Edge und legt sich eine Verknüpfung an.
- **Mit Installation als App:** Weg B – die Kolleginnen und Kollegen rufen einfach die Adresse auf und installieren.
- Updates: neue `Austeilen.html` an dieselbe Stelle legen – fertig.

## Sicherheit

- Bei den Schülern wird **nie etwas gelöscht**; Vorhandenes wird übersprungen (außer „Vorhandene Dateien überschreiben“ wird angehakt).
- Die App greift nur auf den gewählten Ordner zu. Sie nutzt **keine** ByCS-Schnittstelle, sondern nur den offiziellen ByCS-Drive-Client.
- Zeichen, die Windows in Ordnernamen nicht erlaubt (`\ / : * ? " < > |`), werden durch „-“ ersetzt.
