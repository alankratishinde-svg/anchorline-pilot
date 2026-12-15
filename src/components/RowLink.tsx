"use client";
import { useRouter } from "next/navigation";

/** Table row that opens its detail on click or Enter; the first cell also holds a real link. */
export function RowLink({ href, children }: { href: string; children: React.ReactNode }) {
  const router = useRouter();
  return (
    <tr className="link" tabIndex={0} onClick={(e) => { if (!(e.target as HTMLElement).closest("a")) router.push(href); }}
      onKeyDown={(e) => { if (e.key === "Enter" && !(e.target as HTMLElement).closest("a")) router.push(href); }}>
      {children}
    </tr>
  );
}
