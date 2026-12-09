# LiFi — Transmission optique

Envoyez un fichier ou un message entre deux ESP32-C3. L’émetteur fait clignoter une LED, le capteur du récepteur lit les impulsions. Les deux cartes se branchent en USB, sur un seul ordinateur ou sur deux ordinateurs.

## 1. Lancer l’application

**Windows** — double-cliquez sur `Lancer LiFi.cmd`. Il faut Python 3.10+ ou `uv`, ainsi qu’une connexion Internet au premier lancement pour installer les dépendances.

**macOS et Linux** — avec Python 3.10+, ouvrez un terminal à la racine du projet.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python app.py --open-browser
```

Aux démarrages suivants, seule la dernière commande est nécessaire. L’interface est accessible à [127.0.0.1:5000](http://127.0.0.1:5000/). Gardez le terminal ouvert pendant l’utilisation. **Ctrl+C** arrête le serveur.

## 2. Faire un transfert

1. **Branchez les cartes.** Alignez la LED sur le capteur et fermez le moniteur série Arduino s’il occupe un port.
2. **Lancez l’écoute.** Dans **Recevoir**, choisissez le port du récepteur et cliquez sur **Lancer l’écoute**. Attendez **Écoute active**.
3. **Envoyez.** Dans **Envoyer**, sélectionnez le port de l’émetteur, puis joignez un fichier ou saisissez un message. Le mode plein écran s’ouvre quand l’envoi est accepté. **Retour** ou **Échap** ramène au formulaire pendant le transfert.
4. **Récupérez le fichier.** Attendez **Fichier reçu et enregistré** dans **Recevoir**, puis cliquez sur le nom du fichier ou sur **Ouvrir le dossier**. Un MP3 est transmis tel quel et enregistré dans `Recus_LiFi/Audios/`.

Sur un seul ordinateur, ouvrez **Envoyer** et **Recevoir** dans deux onglets et choisissez deux ports distincts. Sur deux ordinateurs, lancez l’interface localement sur chacun ou utilisez le script Python ci-dessous pour la réception.

**Lire l’écran.** Le temps restant apparaît côté **Envoyer** après quelques secondes. Il est estimé à partir de la cadence observée. La durée mesurée le remplace à la fin. **Émission terminée** confirme que l’émetteur a accepté les trames. Le fichier enregistré côté **Recevoir** confirme la réception complète. Le tracé plein écran rejoue au ralenti un extrait des trames disponibles et montre la reconstruction des bits côté réception.

## Recevoir avec Python

Utilisez cette option si vous préférez le terminal sur le PC récepteur ou si l’écoute Web est indisponible.

1. Libérez le port série en arrêtant l’écoute Web et en fermant le moniteur Arduino.
2. Installez pySerial dans l’environnement Python avec `python -m pip install pyserial` si nécessaire, puis listez les ports avec `python -m serial.tools.list_ports -v`. Sur macOS ou Linux, utilisez `python3` si nécessaire.
3. Depuis le dossier du projet, lancez la commande correspondant à votre système. Adaptez le nom du port.

| Système | Commande d’exemple |
| --- | --- |
| Windows | `python receive_file.py COM13` |
| macOS | `python3 receive_file.py /dev/cu.usbmodem101` |
| Linux | `python3 receive_file.py /dev/ttyACM0` |

Attendez **Récepteur actif**, puis envoyez le fichier depuis **Envoyer**. Si un transfert a été interrompu, renvoyez le fichier depuis le début. Le terminal affiche le chemin du fichier reçu, sa taille et son SHA‑256. Le dossier `Recus_LiFi/` est créé dans le dossier courant. **Ctrl+C** arrête le script.

## Dépannage

- **Port absent** — rebranchez la carte et cliquez sur **Relancer la détection**. Avec un ancien firmware ou un adaptateur USB-série, sélectionnez le port qui apparaît au branchement.
- **Trames manquantes** — rapprochez et réalignez les cartes. Le réglage **Envois par trame** accepte de 1 à 20 copies. Davantage de copies peuvent aider sur une liaison bruitée et allongent le transfert.
- **Vérifier un essai** — comparez le SHA‑256 d’émission à celui du fichier reçu. L’interface écrit ses événements et les anomalies de réception dans `Recus_LiFi/diagnostic-lifi.log`.
- **Réglages du script** — `python receive_file.py --help` décrit `--silence` et `--buffer-kib`. Par défaut, une réception incomplète est abandonnée après 10 s de silence et le tampon passe sur disque au-delà de 256 Kio.

## Firmware et fichiers du projet

Pour programmer une carte, ouvrez son sketch dans `firmware/emetteur/` ou `firmware/recepteur/` avec l’IDE Arduino. Sélectionnez **ESP32C3 Dev Module**, activez **USB CDC On Boot** et téléversez le sketch.

| Chemin | Usage |
| --- | --- |
| `Lancer LiFi.cmd`, `app.py`, `requirements.txt` | Lancement, serveur Flask et dépendances. |
| `templates/`, `static/` | Interface et animation. |
| `firmware/` | Sketchs des cartes. |
| `receive_file.py`, `send_file.py`, `send_text.py`, `main_lifi.py` | Outils en ligne de commande. |
| `exemples/`, `docs/` | Fichiers d’essai et document de référence. |
| `.venv/`, `Recus_LiFi/` | Environnement local et fichiers reçus, générés à l’usage. |
