"""Interface locale de transfert LiFi."""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
import webbrowser
from binascii import crc_hqx
from datetime import datetime
from io import BytesIO
from pathlib import Path
from shutil import which
from tempfile import TemporaryFile
from threading import Event, Lock, Thread
from urllib.request import urlopen

from flask import Flask, abort, jsonify, render_template, request, send_from_directory
from serial.tools import list_ports
from werkzeug.serving import make_server

from receive_file import DEFAULT_BUFFER_KIB, SYNC, recevoir
from send_file import MAX_FILE_SIZE, MAX_FRAMES, MAX_PAYLOAD, envoyer_flux, open_serial, serial_packet

app = Flask(__name__)
app.config.update(
    MAX_CONTENT_LENGTH=MAX_FILE_SIZE + 64 * 1024,
    TRUSTED_HOSTS=["127.0.0.1", "localhost"],
)
DOSSIER_RECEPTION = Path(__file__).resolve().parent / "Recus_LiFi"
USB_SERIAL_JTAG = (0x303A, 0x1001)
IDENTIFY = b"\xff\xff\xff"
ROLE_MARKERS = {b"LIFI/1 TX": "tx", b"LIFI/1 RX": "rx"}
MAX_SEND_REPEATS = 20
LOCAL_HOST = "127.0.0.1"
LOCAL_PORT = 5000
LOCAL_URL = f"http://{LOCAL_HOST}:{LOCAL_PORT}/"

lock = Lock()
diagnostic_lock = Lock()
jobs = {
    "tx": {"active": False, "status": "Prêt à envoyer.", "phase": "idle", "value": None, "total": 0},
    "rx": {"active": False, "status": "Écoute arrêtée.", "phase": "idle", "frames": 0, "file": None},
}
receive_stop = Event()
detected = {}
retry_after = {}
PROBE_RETRY_SECONDS = 5
probing = None


def port_key(port):
    return port.device, port.hwid


def identify(port):
    with open_serial(port, timeout=0.4) as connection:
        time.sleep(0.4)
        connection.reset_input_buffer()
        connection.write(IDENTIFY)
        reply = connection.read(256)
    return next((role for marker, role in ROLE_MARKERS.items() if marker + b"\n" in reply), None)


def scan(port):
    global probing
    role = None
    try:
        role = identify(port.device)
    except OSError:
        pass
    finally:
        with lock:
            if role is None:
                # Card not ready or unrecognised: probe it again later instead of giving up for good.
                retry_after[port_key(port)] = time.monotonic() + PROBE_RETRY_SECONDS
            else:
                detected[port_key(port)] = role
                retry_after.pop(port_key(port), None)
            probing = None


def _sample_bytes(excerpt):
    if isinstance(excerpt, (bytes, bytearray)):
        return list(excerpt)
    if isinstance(excerpt, int):
        return [excerpt]
    return []


def update(role, **fields):
    with lock:
        jobs[role].update(fields)


def log_diagnostic(role, port, event, **fields):
    record = {
        "time": datetime.now().astimezone().isoformat(timespec="milliseconds"),
        "role": role,
        "port": port,
        "event": event,
        **fields,
    }
    try:
        with diagnostic_lock:
            DOSSIER_RECEPTION.mkdir(parents=True, exist_ok=True)
            with (DOSSIER_RECEPTION / "diagnostic-lifi.log").open("a", encoding="utf-8") as log:
                log.write(json.dumps(record, ensure_ascii=False) + "\n")
    except OSError:
        app.logger.warning("Could not write the LiFi diagnostic log", exc_info=True)


def run_job(role, port, task, cleanup):
    started = time.monotonic()
    try:
        with open_serial(port, timeout=3 if role == "tx" else 0.25) as connection:
            if role == "rx" and receive_stop.wait(2):
                update(role, status="Écoute arrêtée.", phase="stopped")
                return
            if role == "tx":
                time.sleep(2)
            connection.reset_input_buffer()
            task(connection)
    except (OSError, RuntimeError, ValueError) as error:
        update(role, status=f"{port} · {error}", error=True, phase="error", sample=None)
        log_diagnostic(role, port, "job_failed", elapsed_ms=round((time.monotonic() - started) * 1000),
                       error=str(error))
    finally:
        try:
            if cleanup is not None:
                cleanup()
        finally:
            update(role, active=False)


def start_job(role, port, task, cleanup=None, **fields):
    connected = {item.device: item for item in list_ports.comports()}
    if port not in connected:
        return jsonify(error="Sélectionnez un port série connecté."), 400

    with lock:
        if detected.get(port_key(connected[port])) not in {None, role}:
            return jsonify(error="Le port sélectionné correspond à l’autre rôle."), 400
        if jobs[role]["active"] or probing == port or any(
            job["active"] and job["port"] == port for job in jobs.values()
        ):
            return jsonify(error="Port ou transfert occupé. Réessayez dans un instant."), 409
        if role == "rx":
            receive_stop.clear()
        jobs[role].update(active=True, port=port, error=False, status=f"Connexion à {port}…", phase="connecting", **fields)
        try:
            Thread(target=run_job, args=(role, port, task, cleanup), daemon=True).start()
        except RuntimeError:
            jobs[role].update(active=False, status="Impossible de démarrer le transfert.", error=True, phase="error")
            return jsonify(error=jobs[role]["status"]), 503
    return jsonify(ok=True), 202


@app.before_request
def check_local_action():
    # A cross-origin browser request cannot supply this header without CORS permission.
    if request.method == "POST" and request.headers.get("X-LiFi-Local") != "1":
        abort(403)


@app.errorhandler(413)
def file_too_large(_error):
    return jsonify(error="Le fichier dépasse la limite de transfert."), 413


@app.get("/")
def home():
    # A JPEG excerpt from exemples/images.jpg, framed like a data packet sent by the CLI.
    payload = bytes.fromhex("FF D8 FF E0 00 10 4A 46")
    packet = serial_packet(1, payload)
    # emetteur.ino emits preamble, sync word, USB packet, then a big-endian CRC.
    crc = crc_hqx(packet, 0xFFFF).to_bytes(2, "big")
    optical = bytes.fromhex("AA AA AA AA 2D D4") + packet + crc
    return render_template("index.html", max_file_size=MAX_FILE_SIZE, max_send_repeats=MAX_SEND_REPEATS, signal_demo={
        "payload": list(payload),
        "tx_usb": list(packet),
        "optical": list(optical),
        "rx_usb": list(SYNC + packet),
        "crc": list(crc),
    })


@app.get("/api/state")
def state():
    global probing
    ports = sorted(list_ports.comports())
    present = {port_key(port) for port in ports}
    with lock:
        for key in detected.keys() - present:
            del detected[key]
        for key in retry_after.keys() - present:
            del retry_after[key]
        occupied = {job["port"] for job in jobs.values() if job["active"]}
        if probing is None:
            now = time.monotonic()
            for port in ports:
                if ((port.vid, port.pid) == USB_SERIAL_JTAG and port_key(port) not in detected
                        and now >= retry_after.get(port_key(port), 0) and port.device not in occupied):
                    probing = port.device
                    Thread(target=scan, args=(port,), daemon=True).start()
                    break
        return jsonify(
            ports=[
                {"name": port.device, "label": port.description, "role": detected.get(port_key(port)),
                 "busy": port.device == probing or port.device in occupied}
                for port in ports
            ],
            scanning=probing is not None,
            tx=jobs["tx"],
            rx=jobs["rx"],
        )


@app.post("/api/scan")
def retry_scan():
    with lock:
        if probing is not None:
            return jsonify(error="Détection déjà en cours."), 409
        detected.clear()
        retry_after.clear()
    return jsonify(ok=True)


def transfer_setting(name, default, choices):
    value = request.form.get(name, str(default))
    if value not in {str(choice) for choice in choices}:
        raise ValueError("Réglage de transfert invalide.")
    return int(value)


@app.post("/api/send")
def send():
    try:
        taille = transfer_setting("frame_bytes", MAX_PAYLOAD, (16, 32, 64))
        repeat = transfer_setting("repeat", 1, range(1, MAX_SEND_REPEATS + 1))
    except ValueError as error:
        return jsonify(error=str(error)), 400
    upload = request.files.get("file")
    message = request.form.get("message", "")
    if upload and message.strip():
        return jsonify(error="Joignez un fichier ou saisissez un message, un à la fois."), 400
    if not upload and not message.strip():
        return jsonify(error="Joignez un fichier ou saisissez un message."), 400

    port = request.form.get("port")
    limit = MAX_FRAMES * taille
    source = None
    accepted = False
    try:
        if upload:
            filename = upload.filename
            size = upload.stream.seek(0, 2)
            if size <= limit:
                upload.stream.seek(0)
                source = TemporaryFile()
                upload.save(source)
        else:
            filename = "message.txt"
            source = BytesIO(message.encode("utf-8"))
            size = source.seek(0, 2)
        if size > limit:
            return jsonify(error=f"Ce réglage autorise au maximum {limit:,} octets.".replace(",", " ")), 413
        source.seek(0)

        def task(connection):
            update("tx", status="Émission en cours…", phase="sending", value=0)
            frames = (size + taille - 1) // taille
            checksum = hashlib.sha256()
            for block in iter(lambda: source.read(65536), b""):
                checksum.update(block)
            source.seek(0)
            log_diagnostic("tx", port, "started", bytes=size, repetitions=repeat,
                           frame_payload_bytes=taille, data_frames=frames, sha256=checksum.hexdigest())
            started = time.monotonic()
            def frame_sent(sequence, sent, excerpt):
                sample_bytes = _sample_bytes(excerpt)
                fields = {"value": sent, "elapsed_seconds": time.monotonic() - started,
                          "sample": {"sequence": sequence, "byte": sample_bytes[0] if sample_bytes else 0,
                                     "bytes": sample_bytes}}
                if sent == size:
                    fields.update(phase="finishing", status="Envoi de la fin de transmission…")
                update("tx", **fields)

            envoyer_flux(connection, source, size, filename, repeat, taille, on_frame=frame_sent)
            duration = time.monotonic() - started
            log_diagnostic("tx", port, "emitted", bytes=size, repetitions=repeat,
                           data_frames=frames, elapsed_ms=round(duration * 1000))
            update("tx", phase="emitted", status="Émission terminée.", sample=None, elapsed_seconds=duration)

        response = start_job("tx", port, task, source.close, value=None, total=size, frame_bytes=taille, sample=None, elapsed_seconds=None)
        accepted = response[1] == 202
        return response
    except OSError:
        app.logger.warning("Could not stage the LiFi upload", exc_info=True)
        return jsonify(error="Impossible de préparer le fichier temporaire."), 503
    finally:
        if source is not None and not accepted:
            source.close()


@app.post("/api/receive")
def start_receive():
    try:
        buffer_kib = transfer_setting("buffer_kib", DEFAULT_BUFFER_KIB, (0, 64, 256, 1024))
        silence = transfer_setting("silence", 10, (5, 10, 20, 30))
    except ValueError as error:
        return jsonify(error=str(error)), 400

    port = request.form.get("port")

    reception_started = None

    def saved(path, size, sha256):
        duration = None if reception_started is None else time.monotonic() - reception_started
        update("rx", status="Fichier reçu et enregistré. Écoute active.", phase="saved", error=False,
               sample=None, elapsed_seconds=duration, file={
            "name": path.name,
            "path": path.relative_to(DOSSIER_RECEPTION).as_posix(),
            "size": size,
            "sha256": sha256,
        })

    def receiving(frames, sequence, excerpt):
        nonlocal reception_started
        if frames == 0:
            reception_started = time.monotonic()
        sample_bytes = _sample_bytes(excerpt)
        sample = ({"sequence": sequence, "byte": sample_bytes[0], "bytes": sample_bytes}
                  if sequence is not None and sample_bytes else None)
        with lock:
            if not jobs["rx"]["stopping"]:
                jobs["rx"].update(phase="receiving", frames=frames, error=False, sample=sample,
                                  status="Réception en cours…")

    def task(connection):
        with lock:
            if not jobs["rx"]["stopping"]:
                jobs["rx"].update(phase="waiting", status="Écoute active. En attente d’une transmission…")
        log_diagnostic("rx", port, "listening", timeout_seconds=silence)
        try:
            recevoir(
                connection, DOSSIER_RECEPTION, receive_stop,
                lambda message: update("rx", status=message + " Écoute active.", error=True, phase="error", sample=None),
                saved, silence, buffer_kib,
                diagnostic=lambda event, **fields: log_diagnostic("rx", port, event, **fields),
                on_frame=receiving,
            )
        finally:
            log_diagnostic("rx", port, "listening_ended")
        update("rx", status="Écoute arrêtée.", error=False, phase="stopped")

    return start_job("rx", port, task, stopping=False, frames=0, sample=None, elapsed_seconds=None)


@app.post("/api/receive/stop")
def stop_receiving():
    with lock:
        if jobs["rx"]["active"]:
            jobs["rx"].update(status="Arrêt de l’écoute…", stopping=True, error=False, phase="stopping", sample=None)
            receive_stop.set()
    return jsonify(ok=True)


@app.get("/received/<path:filename>")
def received(filename):
    response = send_from_directory(DOSSIER_RECEPTION, filename, as_attachment=True)
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.post("/api/receive/folder")
def open_receive_folder():
    try:
        DOSSIER_RECEPTION.mkdir(parents=True, exist_ok=True)
        if sys.platform == "win32":
            os.startfile(str(DOSSIER_RECEPTION))
        else:
            opener = which("open" if sys.platform == "darwin" else "xdg-open")
            if not opener:
                raise OSError("Gestionnaire de fichiers introuvable.")
            process = subprocess.Popen([opener, str(DOSSIER_RECEPTION)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                if process.wait(timeout=0.6):
                    raise OSError("Le gestionnaire de fichiers a refusé le dossier.")
            except subprocess.TimeoutExpired:
                pass
    except OSError:
        app.logger.warning("Could not open the LiFi reception folder", exc_info=True)
        return jsonify(error="Impossible d’ouvrir Recus_LiFi dans le gestionnaire de fichiers."), 503
    return jsonify(ok=True)


def launch():
    parser = argparse.ArgumentParser(description="Démarre l’interface LiFi sur cet ordinateur.")
    parser.add_argument("--open-browser", action="store_true", help="Ouvrir l’interface dans le navigateur.")
    args = parser.parse_args()
    if not args.open_browser:
        app.run(host=LOCAL_HOST, port=LOCAL_PORT, threaded=True)
        return

    try:
        with urlopen(LOCAL_URL, timeout=0.6) as response:
            already_running = b'id="signal-data"' in response.read(16384)
    except OSError:
        already_running = False
    if already_running:
        print(f"LiFi est déjà ouvert sur {LOCAL_URL}")
        webbrowser.open(LOCAL_URL)
        return

    with make_server(LOCAL_HOST, LOCAL_PORT, app, threaded=True) as server:
        print(f"LiFi est disponible sur {LOCAL_URL}", flush=True)
        Thread(target=webbrowser.open, args=(LOCAL_URL,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    launch()
