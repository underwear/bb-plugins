// bb-plugin-parakeet-voice — voice input transcribed locally with parakeet-mlx.
//
// bb hands the recording to `transcribe`; we write it to a private temp dir, run the
// parakeet-mlx CLI on it (it decodes webm/ogg/m4a through ffmpeg) and return the text.
// Nothing is sent over the network; the model is downloaded once into the Hugging Face cache.
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

const BIN = process.env.PARAKEET_BIN || join(homedir(), ".local", "bin", "parakeet-mlx");
const MAX_BYTES = 50 * 1024 * 1024;
const EXT: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
};

function run(args: string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(BIN, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    const onAbort = () => child.kill("SIGKILL");
    signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", reject);
    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) reject(new Error("Transcription cancelled"));
      else if (code === 0) resolve();
      else reject(new Error(`parakeet-mlx exited with ${code}: ${stderr.trim().split("\n").pop() ?? ""}`));
    });
  });
}

export default function plugin(bb: BbPluginApi) {
  bb.experimental_aiServices.register({
    id: "parakeet",
    displayName: "Parakeet (local)",
    async transcribe(audio, { signal }) {
      if (audio.size > MAX_BYTES) throw new Error("Recording is too large to transcribe");
      const dir = await mkdtemp(join(tmpdir(), "parakeet-voice-"));
      try {
        const base = (audio.type || "").split(";")[0].trim();
        const input = join(dir, `voice.${EXT[base] ?? "webm"}`);
        await writeFile(input, Buffer.from(await audio.arrayBuffer()), { mode: 0o600 });
        await run(["--output-format", "txt", "--output-dir", dir, input], signal);
        return (await readFile(join(dir, "voice.txt"), "utf8")).trim();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    async status() {
      try {
        await access(BIN, constants.X_OK);
        return { ready: true };
      } catch {
        return { ready: false, message: `parakeet-mlx not found at ${BIN}` };
      }
    },
  });
  bb.log.info(`parakeet voice service registered (${BIN})`);
}
