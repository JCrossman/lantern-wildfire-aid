import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";

/** Camera QR scanner with a bundled decoder (iOS Safari has no BarcodeDetector). */
export function Scanner({ onCode, label = "Point the camera at the QR code on the pass", fallbackText = "You can type the code under the QR instead." }: { onCode: (code: string) => void; label?: string; fallbackText?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"starting" | "scanning" | "error">("starting");
  const [err, setErr] = useState("");

  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let last = 0;
    let disposed = false;
    const stop = () => {
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
    setState("starting");
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("no-camera");
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        // Permission can resolve after the cashier has used the fallback or left checkout.
        if (disposed) { stop(); return; }
        const v = video.current!;
        v.srcObject = stream;
        v.setAttribute("playsinline", "true");
        await v.play();
        if (disposed) return;
        setState("scanning");
        const tick = (t: number) => {
          if (disposed) return;
          raf = requestAnimationFrame(tick);
          if (t - last < 120 || v.readyState < 2) return;
          last = t;
          const c = canvas.current!;
          const w = Math.min(640, v.videoWidth);
          const h = Math.round((v.videoHeight / v.videoWidth) * w) || 480;
          c.width = w;
          c.height = h;
          const ctx = c.getContext("2d", { willReadFrequently: true })!;
          ctx.drawImage(v, 0, 0, w, h);
          const img = ctx.getImageData(0, 0, w, h);
          const hit = jsQR(img.data, w, h, { inversionAttempts: "attemptBoth" });
          if (hit?.data) {
            stop();
            navigator.vibrate?.(60);
            onCode(hit.data.trim());
          }
        };
        raf = requestAnimationFrame(tick);
      } catch (e) {
        stop();
        if (disposed) return;
        setState("error");
        const name = (e as Error)?.name;
        setErr(
          name === "NotAllowedError"
            ? "Camera permission was not given."
            : "The camera isn't available on this device.",
        );
      }
    })();
    return () => {
      disposed = true;
      stop();
    };
  }, [onCode]);

  return (
    <div className="lp-scanner">
      {state !== "error" && (
        <div className="lp-scanner__frame">
          <video ref={video} muted playsInline aria-label={label} />
          <span className="lp-scanner__guide" aria-hidden="true" />
        </div>
      )}
      <canvas ref={canvas} hidden />
      <p className="lp-help" aria-live="polite">
        {state === "starting" && "Starting the camera…"}
        {state === "scanning" && label}
        {state === "error" && `${err} ${fallbackText}`}
      </p>
    </div>
  );
}
