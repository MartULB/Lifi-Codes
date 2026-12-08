#!/usr/bin/env python3
"""Lanceur principal (Main) pour piloter les transferts LiFi (fichier ou texte).

Usage : python main_lifi.py
"""
import os
import subprocess
import sys
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parent


def demander_port(role: str, defaut: str) -> str:
    port = input(f"Port série de l'{role} [{defaut}] : ").strip()
    return port if port else defaut


def main():
    print("========================================")
    print("       CONTRÔLEUR SYSTÈME LiFi          ")
    print("========================================")
    print("1. Envoyer un message texte (terminal -> LiFi)")
    print("2. Envoyer un fichier (fichier -> LiFi)")
    print("3. Lancer le récepteur (LiFi -> dossiers auto)")
    print("0. Quitter")
    print("----------------------------------------")

    choix = input("Ton choix : ").strip()

    if choix == "1":
        port_tx = demander_port("émetteur", "COM12")
        repeat = input("Nombre de répétitions par trame [1] : ").strip() or "1"
        cmd = [sys.executable, str(PROJECT_DIR / "send_text.py"), port_tx, "--repeat", repeat]
        subprocess.run(cmd)

    elif choix == "2":
        port_tx = demander_port("émetteur", "COM12")
        fichier = input("Chemin du fichier à envoyer [exemples/mon_fichier.bin] : ").strip()
        fichier = fichier or str(PROJECT_DIR / "exemples" / "mon_fichier.bin")
        if not os.path.exists(fichier):
            print(f"Erreur : le fichier '{fichier}' est introuvable.")
            sys.exit(1)
        repeat = input("Nombre de répétitions par trame [1] : ").strip() or "1"
        cmd = [sys.executable, str(PROJECT_DIR / "send_file.py"), port_tx, fichier, "--repeat", repeat]
        subprocess.run(cmd)

    elif choix == "3":
        port_rx = demander_port("récepteur", "COM13")
        cmd = [sys.executable, str(PROJECT_DIR / "receive_file.py"), port_rx]
        subprocess.run(cmd, cwd=PROJECT_DIR)

    elif choix == "0":
        print("Fermeture.")
    else:
        print("Choix invalide.")


if __name__ == "__main__":
    main()
