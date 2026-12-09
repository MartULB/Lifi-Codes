#!/usr/bin/env python3
"""Écoute les trames d’un récepteur LiFi et enregistre les fichiers complets."""

import argparse
import hashlib
import re
import time
from datetime import datetime
from pathlib import Path
from tempfile import NamedTemporaryFile, SpooledTemporaryFile
from threading import Event

from send_file import MAX_FRAMES, MAX_PAYLOAD, open_serial

SYNC = b"\xA5\x5A"
CRC_ERROR = (65535, None)
DOSSIERS = {0: "Binaires", 1: "Textes", 2: "Images", 3: "Audios"}
DEFAULT_BUFFER_KIB = 256


def lire_trames(ser, stop):
    buffer = bytearray()
    while not stop.is_set():
        data = ser.read(max(1, min(ser.in_waiting, 4096)))
        if not data:
            # Une trame USB complète prend bien moins que le délai de lecture.
            buffer.clear()
            yield None
            continue
        buffer.extend(data)
        while not stop.is_set():
            debut = buffer.find(SYNC)
            if debut < 0:
                buffer[:] = buffer[-1:] if buffer.endswith(SYNC[:1]) else b""
                break
            del buffer[:debut]
            if len(buffer) < 5:
                break
            seq = int.from_bytes(buffer[2:4], "big")
            taille = buffer[4]
            if seq == 65535 and taille == 255:
                del buffer[:5]
                yield CRC_ERROR
            elif taille > MAX_PAYLOAD:
                del buffer[:2]
            elif len(buffer) < 5 + taille:
                break
            else:
                payload = bytes(buffer[5:5 + taille])
                del buffer[:5 + taille]
                yield seq, payload


def enregistrer(dossier, metadata, chunks, lengths, total):
    ext = metadata[1:].rstrip(b"\x00").decode("utf-8", errors="replace")
    if not re.fullmatch(r"\.[\w-]{1,14}", ext):
        ext = ".bin"
    cible = dossier / DOSSIERS.get(metadata[0], "Divers")
    cible.mkdir(parents=True, exist_ok=True)
    chemin = cible / f"recu_{datetime.now():%Y%m%d_%H%M%S_%f}{ext}"
    fichier = NamedTemporaryFile(dir=cible, suffix=".part", delete=False)
    temporaire = Path(fichier.name)
    checksum = hashlib.sha256()
    size = 0
    try:
        with fichier:
            chunks.seek(0)
            for seq in range(1, total):
                stored = chunks.read(MAX_PAYLOAD)
                if len(stored) < lengths[seq]:
                    raise OSError("Tampon de réception incomplet.")
                payload = stored[:lengths[seq]]
                fichier.write(payload)
                checksum.update(payload)
                size += len(payload)
        temporaire.replace(chemin)
    finally:
        temporaire.unlink(missing_ok=True)
    return chemin, size, checksum.hexdigest()


def recevoir(ser, dossier, stop, status, sauvegarde, silence=10, buffer_kib=DEFAULT_BUFFER_KIB, diagnostic=None, progress=None, *, on_frame=None):
    metadata = None
    chunks = None
    lengths = bytearray()
    count = duplicates = crc_errors = highest = 0
    outside_crc = outside_frames = 0
    debut = derniere = 0

    def reset(new_metadata=None):
        nonlocal chunks, lengths, metadata, count, duplicates, crc_errors, highest
        if chunks is not None:
            chunks.close()
        chunks = None
        metadata = new_metadata
        count = duplicates = crc_errors = highest = 0
        lengths = bytearray()
        if metadata is not None:
            chunks = SpooledTemporaryFile(max_size=buffer_kib * 1024)
            if buffer_kib == 0:
                chunks.rollover()
            lengths = bytearray(MAX_FRAMES + 1)

    def report(event, end=None, **fields):
        if diagnostic is not None:
            diagnostic(
                event,
                elapsed_ms=round((time.monotonic() - debut) * 1000),
                unique_frames=count,
                duplicate_frames=duplicates,
                crc_errors=crc_errors,
                expected_frames=end - 1 if end is not None else None,
                missing_frames=lengths.count(0, 1, end) if end is not None else None,
                missing_before_last=lengths.count(0, 1, highest + 1),
                **fields,
            )

    try:
        for trame in lire_trames(ser, stop):
            maintenant = time.monotonic()
            if metadata is not None and maintenant - derniere >= silence:
                status("Transmission abandonnée : silence prolongé.")
                report("timeout")
                reset()
            if trame is None:
                continue
            if trame == CRC_ERROR:
                if metadata is None:
                    outside_crc += 1
                else:
                    crc_errors += 1
                continue

            seq, payload = trame
            if seq == 0 and len(payload) == 16:
                if count or (metadata is not None and metadata != payload):
                    status("Transmission précédente incomplète.")
                    report("replaced")
                if count or metadata != payload:
                    reset(payload)
                    debut = maintenant
                    if progress is not None:
                        progress(0)
                    if on_frame is not None:
                        on_frame(0, None, None)
                derniere = maintenant
                continue
            if chunks is None:
                if payload and 1 <= seq <= MAX_FRAMES:
                    outside_frames += 1
                continue
            if not 1 <= seq <= MAX_FRAMES + 1:
                continue

            derniere = maintenant
            if payload and seq <= MAX_FRAMES:
                if not lengths[seq]:
                    # Des emplacements fixes permettent de relire les trames dans leur ordre.
                    offset = (seq - 1) * MAX_PAYLOAD
                    if offset + len(payload) > buffer_kib * 1024:
                        chunks.rollover()
                    chunks.seek(offset)
                    chunks.write(payload)
                    lengths[seq] = len(payload)
                    count += 1
                    highest = max(highest, seq)
                    if progress is not None:
                        progress(count)
                    if on_frame is not None:
                        on_frame(count, seq, payload[:8])
                else:
                    duplicates += 1
            elif not payload:
                if count == seq - 1 and lengths.find(0, 1, seq) == -1:
                    chemin, size, checksum = enregistrer(dossier, metadata, chunks, lengths, seq)
                    report("saved", end=seq, bytes=size, sha256=checksum, file=chemin.name)
                    reset()
                    sauvegarde(chemin, size, checksum)
                else:
                    status("Transmission incomplète : séquence de trames invalide.")
                    report("incomplete", end=seq)
                    reset()
    except (OSError, RuntimeError, ValueError):
        if metadata is not None:
            report("failed")
        raise
    else:
        if metadata is not None:
            report("interrupted")
    finally:
        reset()
        if diagnostic is not None and (outside_crc or outside_frames):
            diagnostic("outside_transfer", crc_errors=outside_crc, data_frames=outside_frames)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port")
    parser.add_argument("--silence", type=float, default=10)
    parser.add_argument("--buffer-kib", type=int, default=DEFAULT_BUFFER_KIB,
                        help="Seuil de stockage temporaire en mémoire (0 pour disque uniquement).")
    args = parser.parse_args()
    if args.buffer_kib < 0:
        parser.error("Le seuil du tampon doit être positif ou nul.")
    if args.silence <= 0:
        parser.error("Le délai de silence doit être positif.")

    def sauvegarde(chemin, taille, sha256):
        print(f"Fichier sauvegardé : {chemin} ({taille} octets) | SHA-256 : {sha256}")

    try:
        with open_serial(args.port, timeout=0.25) as ser:
            time.sleep(2)
            ser.reset_input_buffer()
            print("Récepteur actif. Ctrl+C pour arrêter.")
            recevoir(ser, Path("Recus_LiFi"), Event(), print, sauvegarde, args.silence, args.buffer_kib)
    except KeyboardInterrupt:
        print("\nArrêt demandé.")
    except OSError as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
