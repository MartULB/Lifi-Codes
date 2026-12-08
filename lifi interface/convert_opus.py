#!/usr/bin/env python3
"""Convertit un fichier audio en Ogg Opus à l’aide de FFmpeg."""

import argparse
import subprocess
import sys
from pathlib import Path
from shutil import copyfileobj, which
from tempfile import TemporaryDirectory


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", nargs="?", type=Path, help="Par défaut : même nom avec .opus")
    parser.add_argument("--bitrate", type=int, default=48, metavar="KBIT/S", help="Débit cible VBR (48 par défaut)")
    parser.add_argument("--ffmpeg", default="ffmpeg", help="Chemin vers FFmpeg avec libopus")
    args = parser.parse_args()

    source = args.source.resolve()
    destination = (args.destination or source.with_suffix(".opus")).absolute()
    if not source.is_file():
        parser.error(f"Fichier source introuvable : {source}")
    if destination.suffix.lower() != ".opus":
        parser.error("La destination doit porter l’extension .opus.")
    if destination.exists():
        parser.error(f"Le fichier de destination existe déjà : {destination}")
    if not 6 <= args.bitrate <= 510:
        parser.error("Le débit doit être compris entre 6 et 510 kbit/s.")
    ffmpeg = which(args.ffmpeg)
    if not ffmpeg:
        parser.error("FFmpeg est introuvable. Ajoutez-le au PATH ou utilisez --ffmpeg.")

    try:
        with TemporaryDirectory() as directory:
            encoded = Path(directory) / "audio.opus"
            subprocess.run(
                [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
                 "-protocol_whitelist", "file", "-i", str(source), "-map", "0:a:0",
                 "-c:a", "libopus", "-b:a", f"{args.bitrate}k", "-vbr", "on", str(encoded)],
                check=True,
            )
            with encoded.open("rb") as audio:
                output = destination.open("xb")
                try:
                    with output:
                        copyfileobj(audio, output)
                except OSError:
                    destination.unlink(missing_ok=True)
                    raise
    except subprocess.CalledProcessError:
        parser.exit(1, "Conversion Opus impossible. Vérifiez le fichier audio et la prise en charge de libopus.\n")
    except OSError as error:
        parser.exit(1, f"{error}\n")

    print(f"{destination} ({source.stat().st_size} -> {destination.stat().st_size} octets)")


if __name__ == "__main__":
    sys.stdout.reconfigure(errors="backslashreplace")
    main()
