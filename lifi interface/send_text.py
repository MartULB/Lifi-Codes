#!/usr/bin/env python3
"""Envoie le texte saisi dans le terminal via LiFi."""

import argparse
import time

from send_file import envoyer_donnees as envoyer_fichier, open_serial


def envoyer_donnees(ser, data: bytes, repeat: int = 1):
    envoyer_fichier(ser, data, "message.txt", repeat)
    print(f"Émission terminée ({len(data)} octets).")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port")
    parser.add_argument("--repeat", type=int, default=1)
    args = parser.parse_args()
    if args.repeat < 1:
        parser.error("Le nombre de répétitions doit être positif.")
    try:
        with open_serial(args.port, timeout=3) as ser:
            time.sleep(2)
            ser.reset_input_buffer()
            print("Prêt ! Tape ton message et appuie sur Entrée (tape 'exit' pour quitter).")
            while True:
                texte = input("Message > ")
                if texte.strip().lower() == "exit":
                    return
                if texte:
                    envoyer_donnees(ser, texte.encode("utf-8"), args.repeat)
    except (KeyboardInterrupt, EOFError):
        print("\nArrêt demandé.")
    except (OSError, RuntimeError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
