import Image from "next/image";
import photo from "../../public/images/anchorline-background.jpg";

/** Decorative architecture photograph behind the app. Never carries data; hidden in print. */
export function Backdrop({ position = "50% 12%", preload = false }: { position?: string; preload?: boolean }) {
  return (
    <div className="backdrop" aria-hidden="true">
      <Image src={photo} alt="" fill sizes="100vw" quality={70} placeholder="blur" preload={preload} style={{ objectFit: "cover", objectPosition: position }} />
    </div>
  );
}

/** Original Anchorline mark: an arch within a square, after the building's central opening. */
export function Monogram({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true" focusable="false">
      <rect x="0.75" y="0.75" width="26.5" height="26.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M9 23V12a5 5 0 0 1 10 0v11" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5 23h18" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
