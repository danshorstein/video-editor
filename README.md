# Pythonic Accountant Video Editor 🎬

A lightweight, local-only video editor designed specifically for trimming recordings and normalizing audio volume to YouTube standards (-14 LUFS). Built with a Python Flask backend and an HTML/JS frontend, powered by FFmpeg.

![Video Editor UI](https://github.com/user-attachments/assets/ui-placeholder-image) *(Replace this with a screenshot later!)*

## Why this exists

When recording screencasts or talking head videos, two things frequently need fixing before publishing:
1. **Rough edges:** Dead air at the beginning or end of the recording.
2. **Volume inconsistency:** Mic gain was set too low, resulting in a quiet video that audiences struggle to hear.

This tool solves both in one quick pass. It runs locally, uses your Apple Silicon hardware for blazing-fast exports, and utilizes the industry-standard EBU R128 `loudnorm` filter from FFmpeg to ensure your audio hits the exact target loudness.

## Features

- **No Cloud Required:** 100% local processing. Your videos never leave your machine.
- **Smart Audio Normalization:** 2-pass `loudnorm` filter (EBU R128 standard) with dynamic range compression.
- **Hardware Accelerated:** Uses `h264_videotoolbox` on macOS for rapid exports while keeping file sizes small (Constant Quality mode).
- **Simple UI:** A dark, premium interface built with plain HTML/CSS/JS (no npm/Node.js required).

## Requirements

- macOS (Apple Silicon recommended)
- Python 3.10+
- FFmpeg (install via Homebrew: `brew install ffmpeg`)

## Installation & Setup

1. Clone this repository:
   ```bash
   git clone https://github.com/yourusername/video-editor.git
   cd video-editor
   ```
2. Create and activate a Python virtual environment:
   ```bash
   python3 -m venv venv
   source venv/bin/activate
   ```
3. Install the dependencies:
   ```bash
   pip install -r requirements.txt
   ```

## Usage

1. Start the Flask server:
   ```bash
   python3 app.py
   ```
2. Open your browser to `http://localhost:5050`.
3. Drop your `.mov` or `.mp4` file, set your trim points, and hit export. The processed file will be saved in the same folder as the original, appended with `_edited.mp4`.

## Tech Stack

- **Backend:** Python + Flask
- **Frontend:** Vanilla HTML5, CSS3 (Custom Properties, Flexbox/Grid), Vanilla JavaScript
- **Processing:** FFmpeg (subprocess via Python)

## License

MIT License. Free to use, modify, and distribute.
