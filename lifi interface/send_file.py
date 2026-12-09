#!/usr/bin/env python3
"""Envoie un fichier à l'ESP32 émetteur via USB."""

import argparse
import hashlib
import time
from io import BytesIO
from pathlib import Path

import serial

BAUD_RATE = 115200
MAX_PAYLOAD = 64
MAX_FRAMES = 65533
MAX_FILE_SIZE = MAX_FRAMES * MAX_PAYLOAD


def get_file_type_and_ext(filename):
    ext = Path(filename).suffix.lower() or ".bin"
    if ext in {".txt", ".md", ".csv", ".py", ".json", ".html", ".css", ".js"}:
        return 1, ext
    if ext in {".png", ".jpg", ".jpeg", ".bmp", ".gif", ".webp"}:
        return 2, ext
    if ext in {".wav", ".mp3", ".flac", ".ogg", ".aac", ".m4a", ".aiff", ".oga"}:
        return 3, ext
    return 0, ext


def open_serial(port, timeout):
    return serial.Serial(port, BAUD_RATE, timeout=timeout, write_timeout=3)


def serial_packet(sequence, payload):
    return sequence.to_bytes(2, "big") + bytes([len(payload)]) + payload


def envoyer_donnees(ser, data, filename, repeat=1, taille=MAX_PAYLOAD, progress=None):
    envoyer_flux(ser, BytesIO(data), len(data), filename, repeat, taille, progress)


def envoyer_flux(ser, source, size, filename, repeat=1, taille=MAX_PAYLOAD, progress=None, *, on_frame=None):
    if not 1 <= taille <= MAX_PAYLOAD or repeat < 1:
        raise ValueError("Taille de trame ou nombre de répétitions invalide.")
    if not 0 <= size <= MAX_FRAMES * taille:
        raise ValueError("Fichier trop volumineux.")

    def envoyer_trame(seq, payload, repetitions):
        packet = serial_packet(seq, payload)
        for _ in range(repetitions):
            ser.write(packet)
            if ser.read(1) != b"K":
                raise RuntimeError(f"Pas d’accusé de l’émetteur (trame {seq}).")

    file_type, ext = get_file_type_and_ext(filename)
    ext_bytes = ext.encode("utf-8")[:15].decode("utf-8", errors="ignore").encode("utf-8")
    envoyer_trame(0, bytes([file_type]) + ext_bytes.ljust(15, b"\x00"), repeat)
    for seq, offset in enumerate(range(0, size, taille), 1):
        expected = min(taille, size - offset)
        chunk = source.read(expected)
        if len(chunk) != expected:
            raise OSError("Lecture du fichier interrompue.")
        envoyer_trame(seq, chunk, repeat)
        sent = offset + len(chunk)
        if progress:
            progress(sent)
        if on_frame:
            on_frame(seq, sent, chunk[:8])
    envoyer_trame((size + taille - 1) // taille + 1, b"", 5)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port")
    parser.add_argument("fichier", type=Path)
    parser.add_argument("--taille", type=int, default=MAX_PAYLOAD)
    parser.add_argument("--repeat", type=int, default=1)
    args = parser.parse_args()
    if not 1 <= args.taille <= MAX_PAYLOAD or args.repeat < 1:
        parser.error("Taille de trame ou nombre de répétitions invalide.")

    try:
        with args.fichier.open("rb") as source:
            size = source.seek(0, 2)
            if size > MAX_FRAMES * args.taille:
                parser.error("Fichier trop volumineux.")
            source.seek(0)
            checksum = hashlib.sha256()
            for chunk in iter(lambda: source.read(65536), b""):
                checksum.update(chunk)
            source.seek(0)
            print(f"{args.fichier.name} ({size} octets) | SHA-256 : {checksum.hexdigest()}")
            with open_serial(args.port, timeout=3) as ser:
                time.sleep(2)
                ser.reset_input_buffer()
                debut = time.monotonic()
                envoyer_flux(ser, source, size, args.fichier.name, args.repeat, args.taille)
        print(f"Émission terminée en {time.monotonic() - debut:.1f} s.")
    except (OSError, RuntimeError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
