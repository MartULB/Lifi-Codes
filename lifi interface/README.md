# Transmission optique LiFi

## Lancer l’application

**Sous Windows, double-cliquez sur `Lancer LiFi.cmd` dans le dossier extrait.** Il faut Python 3.10 ou plus récent, ou `uv` (qui peut installer Python). Au premier lancement, le script installe les dépendances dans `.venv`. Prévoyez une connexion Internet pour cette étape. Ensuite, il réutilise cet environnement et ouvre directement l’interface dans le navigateur.

Sur **macOS et Linux**, ouvrez un terminal dans le dossier du projet, avec Python 3.10 ou plus récent :

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python app.py --open-browser
```

Seule la dernière commande est nécessaire aux démarrages suivants. Avec `uv`, la commande ci-dessous fonctionne aussi sur les trois systèmes :

```sh
uv run --with-requirements requirements.txt python app.py --open-browser
```

L’interface est accessible à [127.0.0.1:5000](http://127.0.0.1:5000/). Gardez la fenêtre du lanceur ou du terminal ouverte pendant l’utilisation. Pour arrêter l’application, appuyez sur **Ctrl+C** dans cette fenêtre.

## Dépendances

| Élément | Rôle |
| --- | --- |
| **Python + Flask + Werkzeug** | Interface web et serveur HTTP local. |
| **pySerial** | Détection des ports USB série et échanges avec les ESP32-C3. |
| **Navigateur** | Interface en HTML, CSS et JavaScript. |

`requirements.txt` liste les bibliothèques Python du projet. Le gestionnaire de paquets installe aussi leurs dépendances. Le navigateur n’a besoin d’aucune extension. L’IDE Arduino sert à programmer les cartes. FFmpeg est nécessaire uniquement pour convertir un fichier en Opus.

## Utiliser les cartes

Branchez les cartes en USB et fermez le moniteur série Arduino s’il utilise un port nécessaire.

1. Ouvrez **Recevoir**, sélectionnez le port du récepteur, lancez l’écoute et attendez le statut **Écoute active**.
2. Sur l’ordinateur de l’émetteur, ouvrez **Envoyer**, puis joignez un fichier ou saisissez un message. Le type des fichiers est déduit de leur extension.
3. Téléchargez le dernier fichier reçu ou cliquez sur **Ouvrir le dossier** pour ouvrir `Recus_LiFi` dans le gestionnaire de fichiers de l’ordinateur qui exécute Flask. Les fichiers y sont classés par type.

Si les deux cartes sont sur le même ordinateur, lancez l’écoute, revenez à l’accueil et ouvrez **Envoyer**. Le résultat côté émetteur confirme que la carte a émis les trames. La réception se vérifie côté récepteur.

## Répétition des trames

Dans **Envoyer**, saisissez le nombre d’**envois par trame** (de 1 à 20). Le réglage **1** convient à une liaison stable. Envoyer des copies peut aider quand des trames se perdent et allonge le transfert. L’interface envoie jusqu’à 64 octets de données par trame.

Dans **Recevoir**, lancez l’écoute. Le récepteur lit la longueur et le numéro de chaque trame, conserve une copie par numéro et enregistre le fichier si toutes les trames sont présentes. Le tampon bascule automatiquement vers un fichier temporaire sur disque au-delà de 256 Kio. Après 10 secondes de silence, une transmission incomplète est abandonnée. Les formats d’image et d’audio sont transmis octet pour octet.

Les options de diagnostic restent disponibles en ligne de commande avec `send_file.py --help` et `receive_file.py --help`.

## Journal de diagnostic

Après les essais, cliquez sur **Ouvrir le dossier** dans **Recevoir** pour retrouver diagnostic-lifi.log. Chaque ligne JSON indique l’heure, le rôle et le port USB.

- **Émission** : taille, SHA-256, envois par trame, durée et erreurs USB. L’événement emitted signifie que l’émetteur a accusé réception des commandes d’émission.
- **Réception** : résultat, durée, trames uniques et dupliquées, erreurs CRC signalées par l’ESP32 et SHA-256 des fichiers enregistrés. Comparez les empreintes d’émission et de réception pour vérifier le fichier.
- Le total des trames manquantes est connu quand une trame de fin arrive. En cas de silence, missing_before_last indique les trous avant la dernière trame de données observée. Les erreurs CRC et les trames sans en-tête valide sont comptées à part et consignées à l’arrêt de l’écoute.

## Audio Opus

Les fichiers `.opus` peuvent être envoyés directement. Ils sont enregistrés dans `Recus_LiFi/Audios` à la réception, comme les autres fichiers audio.

Pour réduire la taille d’un enregistrement avant l’envoi, utilisez le script de conversion avec FFmpeg (compilé avec `libopus`) disponible dans le PATH :

```powershell
python convert_opus.py enregistrement.wav
python convert_opus.py musique.wav musique.opus --bitrate 64
```

Par défaut, le script encode la première piste audio à un débit variable cible de 48 kbit/s. Le fichier source est conservé. Si FFmpeg est installé ailleurs, indiquez son chemin avec `--ffmpeg`.

## Détection des cartes

Dans l’IDE Arduino, ouvrez `firmware/emetteur/emetteur.ino` ou `firmware/recepteur/recepteur.ino`. Sélectionnez **ESP32C3 Dev Module** et activez **USB CDC On Boot**, puis téléversez le sketch correspondant sur chaque carte. Après reconnexion, l’interface identifie les rôles sur l’USB natif ESP32-C3 et choisit le port quand il y a une seule carte pour ce rôle.

Avec l’ancien firmware ou un adaptateur USB-série, choisissez les ports manuellement. Pour repérer une carte, débranchez-la puis rebranchez-la et regardez quel port apparaît. **Relancer la détection** permet de réessayer après avoir fermé un logiciel qui occupait le port.

Les commandes terminal restent disponibles avec `python main_lifi.py`. Le récepteur enregistre les transferts avec en-tête, trame de fin et séquence de données complète.

## Organisation du dossier

| Chemin | Contenu |
| --- | --- |
| `Lancer LiFi.cmd` | Lanceur Windows, à ouvrir en premier. |
| `app.py`, `requirements.txt` | Serveur Flask et dépendances Python. |
| `templates/`, `static/` | Interface, styles et animation. |
| `firmware/` | Deux sketches Arduino, chacun dans son propre dossier. |
| `exemples/` | Fichiers de test à envoyer. |
| `Recus_LiFi/` | Fichiers reçus. |
| `main_lifi.py`, `send_*.py`, `receive_file.py`, `convert_opus.py` | Outils en ligne de commande. |
