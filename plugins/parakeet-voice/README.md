# Parakeet Voice

Local voice input for bb. The microphone recording is transcribed on the bb server Mac with
[parakeet-mlx](https://github.com/senstella/parakeet-mlx) (Apple Silicon); audio never leaves
the machine. Russian, English, Spanish and other European languages are detected
automatically.

## Setup

On the machine that runs the bb server, as the user that runs it:

```sh
python3 -m venv ~/.local/parakeet
~/.local/parakeet/bin/pip install parakeet-mlx
ln -s ~/.local/parakeet/bin/parakeet-mlx ~/.local/bin/parakeet-mlx
```

`ffmpeg` must be on the PATH (parakeet-mlx uses it to decode the browser's webm). The first
transcription downloads the model (~2.3 GB) into `~/.cache/huggingface`; after that a phrase
takes about a second.

Another binary path: set `PARAKEET_BIN` in bb's environment (`bb-app env set PARAKEET_BIN …`).

Then pick it: Settings → AI services → Voice → **Parakeet (local)**, or
`bb settings ai-services set voice parakeet`.
