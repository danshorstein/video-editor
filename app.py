"""
Pythonic Accountant Video Editor — Flask Backend
Uses FFmpeg for trim + EBU R128 loudness normalization + dynamic compression.
Optimized for Apple Silicon (h264_videotoolbox hardware encoder).
"""

import json
import os
import queue
import re
import subprocess
import threading
import uuid
from pathlib import Path

from flask import Flask, Response, jsonify, request, send_from_directory, stream_with_context

app = Flask(__name__, static_folder="static", static_url_path="")

# Job ID → Queue for SSE progress streaming
progress_queues: dict[str, queue.Queue] = {}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def run_command(cmd: list[str]) -> subprocess.CompletedProcess:
    """Run a command and return the result."""
    return subprocess.run(cmd, capture_output=True, text=True)


def get_duration(filepath: str) -> float:
    """Return video duration in seconds via ffprobe."""
    cmd = [
        "ffprobe", "-v", "quiet",
        "-print_format", "json",
        "-show_format",
        filepath,
    ]
    result = run_command(cmd)
    if result.returncode != 0:
        raise RuntimeError(f"ffprobe failed: {result.stderr[:300]}")
    data = json.loads(result.stdout)
    return float(data["format"]["duration"])


def analyze_loudness(filepath: str, start: float = 0, end: float | None = None) -> dict:
    """
    Run FFmpeg loudnorm first-pass analysis.
    Returns the measured loudness stats dict from FFmpeg JSON output.
    """
    cmd = ["ffmpeg", "-y"]
    if start > 0:
        cmd.extend(["-ss", str(start)])
    cmd.extend(["-i", filepath])
    if end is not None:
        duration = end - start
        cmd.extend(["-t", str(duration)])
    cmd.extend([
        "-af", "loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json",
        "-vn",          # no video needed for analysis
        "-f", "null",
        "-",
    ])
    result = run_command(cmd)
    # loudnorm JSON is written to stderr
    stderr = result.stderr
    # Extract the last JSON block (loudnorm output)
    matches = list(re.finditer(r"\{[^{}]*\}", stderr, re.DOTALL))
    if matches:
        try:
            return json.loads(matches[-1].group())
        except json.JSONDecodeError:
            pass
    raise RuntimeError("Could not parse loudnorm output. Is ffmpeg installed?")


# ---------------------------------------------------------------------------
# Routes — Static
# ---------------------------------------------------------------------------

@app.route("/")
def index():
    return send_from_directory("static", "index.html")


# ---------------------------------------------------------------------------
# Routes — API
# ---------------------------------------------------------------------------

@app.route("/pick-file", methods=["GET"])
def pick_file():
    """Use macOS osascript to show a native file picker, return chosen path."""
    script = (
        'POSIX path of (choose file with prompt "Select your recording" '
        'of type {"mov", "mp4", "MOV", "MP4"})'
    )
    result = subprocess.run(
        ["osascript", "-e", script],
        capture_output=True, text=True,
    )
    if result.returncode == 0:
        path = result.stdout.strip()
        return jsonify({"path": path})
    # User cancelled
    return jsonify({"error": "cancelled"}), 204


@app.route("/analyze", methods=["POST"])
def analyze():
    """
    Analyze a video file: duration + first-pass loudnorm.
    Body: { filepath, start_time?, end_time? }
    """
    data = request.get_json()
    filepath = (data.get("filepath") or "").strip()

    if not filepath or not os.path.exists(filepath):
        return jsonify({"error": f"File not found: {filepath}"}), 400

    try:
        start = float(data.get("start_time") or 0)
        end_raw = data.get("end_time")
        end = float(end_raw) if end_raw is not None else None

        duration = get_duration(filepath)
        loudness = analyze_loudness(filepath, start=start, end=end)

        return jsonify({
            "duration": duration,
            "filename": os.path.basename(filepath),
            "loudness": loudness,
        })
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


@app.route("/process", methods=["POST"])
def process():
    """
    Kick off FFmpeg processing job.
    Body:
    {
        filepath, start_time, end_time,
        normalize_audio, target_lufs,
        loudness_stats,   # from /analyze
        job_id
    }
    Returns immediately; use /progress/<job_id> SSE to track.
    """
    data = request.get_json()
    filepath = (data.get("filepath") or "").strip()

    if not filepath or not os.path.exists(filepath):
        return jsonify({"error": "File not found"}), 400

    start_time = float(data.get("start_time") or 0)
    end_raw = data.get("end_time")
    end_time = float(end_raw) if end_raw is not None else None

    normalize_audio = bool(data.get("normalize_audio", True))
    target_lufs = float(data.get("target_lufs", -14))
    loudness_stats: dict = data.get("loudness_stats") or {}
    job_id = data.get("job_id") or str(uuid.uuid4())

    # Build output path
    input_path = Path(filepath)
    output_path = input_path.parent / f"{input_path.stem}_edited.mp4"

    # Calculate processing duration for progress %
    try:
        total_dur = get_duration(filepath)
        proc_dur = (end_time if end_time else total_dur) - start_time
    except Exception:
        proc_dur = None

    # ------------------------------------------------------------------
    # Build FFmpeg command
    # ------------------------------------------------------------------
    cmd = ["ffmpeg", "-y"]

    # Input seek (fast seek before -i)
    if start_time > 0:
        cmd.extend(["-ss", str(start_time)])
    cmd.extend(["-i", filepath])

    # Trim end (relative to seek start)
    if end_time is not None:
        cmd.extend(["-t", str(end_time - start_time)])

    # Video: Apple Silicon hardware encoder (Constant Quality mode)
    cmd.extend([
        "-c:v", "h264_videotoolbox",
        "-b:v", "0",        # Required to enable CQ mode
        "-q:v", "55",       # Constant quality (1-100, 50-60 is good for screenshares/webcams)
        "-profile:v", "high",
    ])

    # Audio
    if normalize_audio and loudness_stats:
        measured_I = loudness_stats.get("input_i", "-70")
        measured_LRA = loudness_stats.get("input_lra", "0")
        measured_TP = loudness_stats.get("input_tp", "-70")
        measured_thresh = loudness_stats.get("input_thresh", "-70")
        offset = loudness_stats.get("target_offset", "0")

        # Stage 1: dynamic range compression (tames loud peaks, lifts quiet parts)
        # Stage 2: EBU R128 two-pass loudnorm with measured values
        audio_filter = (
            "acompressor=threshold=-18dB:ratio=3:attack=5:release=50:makeup=1,"
            f"loudnorm=I={target_lufs}:TP=-1.5:LRA=11:"
            f"measured_I={measured_I}:measured_LRA={measured_LRA}:"
            f"measured_TP={measured_TP}:measured_thresh={measured_thresh}:"
            f"offset={offset}:linear=true:print_format=summary"
        )
        cmd.extend(["-af", audio_filter])
    else:
        cmd.extend(["-c:a", "copy"])

    cmd.extend([
        "-c:a", "aac",
        "-b:a", "192k",
        "-movflags", "+faststart",   # optimize for streaming / YouTube
    ])

    # Progress output to stdout
    cmd.extend(["-progress", "pipe:1", "-nostats"])
    cmd.append(str(output_path))

    # ------------------------------------------------------------------
    # Run in background thread, push progress to SSE queue
    # ------------------------------------------------------------------
    progress_queues[job_id] = queue.Queue()

    def run_ffmpeg():
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
            )
            q = progress_queues[job_id]
            for line in proc.stdout:
                line = line.strip()
                if line.startswith("out_time_ms="):
                    try:
                        ms = int(line.split("=")[1])
                        secs = ms / 1_000_000
                        if proc_dur and proc_dur > 0:
                            pct = min(99, int((secs / proc_dur) * 100))
                            q.put({"type": "progress", "value": pct})
                    except (ValueError, ZeroDivisionError):
                        pass
                elif line == "progress=end":
                    q.put({"type": "done", "output": str(output_path)})
                    return

            proc.wait()
            if proc.returncode == 0:
                q.put({"type": "done", "output": str(output_path)})
            else:
                err_tail = proc.stderr.read()[-600:]
                q.put({"type": "error", "message": err_tail})
        except Exception as exc:
            progress_queues[job_id].put({"type": "error", "message": str(exc)})

    threading.Thread(target=run_ffmpeg, daemon=True).start()

    return jsonify({"job_id": job_id, "output": str(output_path)})


@app.route("/progress/<job_id>")
def progress(job_id: str):
    """SSE endpoint — streams progress updates for a processing job."""

    def generate():
        q = progress_queues.get(job_id)
        if not q:
            yield f"data: {json.dumps({'type': 'error', 'message': 'Unknown job'})}\n\n"
            return
        while True:
            try:
                msg = q.get(timeout=30)
                yield f"data: {json.dumps(msg)}\n\n"
                if msg["type"] in ("done", "error"):
                    break
            except queue.Empty:
                yield f"data: {json.dumps({'type': 'heartbeat'})}\n\n"

    return Response(
        stream_with_context(generate()),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Access-Control-Allow-Origin": "*",
        },
    )


@app.route("/open-finder", methods=["POST"])
def open_finder():
    """Reveal the output file in macOS Finder."""
    data = request.get_json()
    filepath = (data.get("filepath") or "").strip()
    if filepath and os.path.exists(filepath):
        subprocess.run(["open", "-R", filepath])
        return jsonify({"success": True})
    return jsonify({"error": "File not found"}), 400


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    print("🎬  Pythonic Accountant Video Editor")
    print("     Open http://localhost:5050 in your browser")
    print("     Press Ctrl+C to quit\n")
    app.run(host="127.0.0.1", port=5050, debug=False, threaded=True)
