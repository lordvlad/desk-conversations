# Deepgram einrichten

Deepgram ist eine Spracherkennung in der Cloud mit schnellen Untertiteln und Sprechererkennung. Ein neues Konto bekommt **200 $ Startguthaben** und braucht keine Kreditkarte; das Guthaben verfällt nicht. Mit Sprechererkennung und eigenen Begriffen reicht es zum Preis von Dezember 2026 für etwa 400 Stunden Untertitel.

Du brauchst ungefähr fünf Minuten. Während der Untertitelung geht dein Ton an Deepgram.

## 1. Konto anlegen

Öffne [console.deepgram.com/signup](https://console.deepgram.com/signup) und melde dich mit Google, GitHub, Azure oder deiner E-Mail-Adresse an. Mit der Anmeldung akzeptierst du die Bedingungen von Deepgram. Wenn du schon ein Konto hast, wähle **Log in**.

![Anmeldeseite von Deepgram mit Schaltflächen für Google, GitHub und Azure](guides/deepgram/signup.webp)

## 2. Schlüssel erstellen

In der Deepgram-Konsole (sie ist auf Englisch):

1. Wähle oben links im Menü **Projects** dein Projekt. Ein neues Konto hat schon eines.
2. Öffne **Settings** und dann **API Keys**.
3. Wähle **Create a New API Key**.
4. Gib einen Namen ein, zum Beispiel `Desk Conversations`. Die Berechtigung **Member** reicht.
5. Wähle **Create Key**.

## 3. Schlüssel sofort kopieren

Kopiere den geheimen Schlüssel (**key secret**) und wähle dann **Got it**. Deepgram zeigt ihn nur dieses eine Mal. Geht er verloren, erstelle einen neuen und lösche den alten.

Behandle den Schlüssel wie ein Passwort: Wer ihn hat, kann dein Guthaben verbrauchen.

## 4. In der App einfügen

Öffne [Engines & Schlüssel](#/settings/engines) und wähle **Deepgram**. Füge den Schlüssel unter **Zugangsschlüssel** ein und wähle **Schlüssel speichern**.

![Das Feld Zugangsschlüssel auf der Deepgram-Karte mit eingefügtem Schlüssel und der Schaltfläche Schlüssel speichern](guides/deepgram/key-de.webp)

Beim ersten Mal erklärt die App, dass der Schlüssel in diesem Browser gespeichert wird. Wähle **Verstanden**. Besseren Schutz bietet später ein Passkey unter [Schlüsseltresor](#/settings/vault).

Der Schlüssel bleibt auf dem Gerät, auf dem du ihn einfügst. Mach das also auf dem Handy oder Computer, mit dem du untertitelst.

## 5. Testen und starten

Wähle **Verbindung testen**. Dabei geht ein kurzer Beispielton an Deepgram, das kostet ein winziges bisschen Guthaben. Wenn **Verbindung funktioniert** erscheint, geh zurück zum Startbildschirm und wähle **Start**.

Lehnt Deepgram den Schlüssel ab, kopiere ihn noch einmal ohne Leerzeichen oder erstelle einen neuen.
