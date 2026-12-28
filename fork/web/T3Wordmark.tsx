// Loaded in place of upstream's T3Wordmark when a bundle is built (fork/rebrand.ts): the app's monogram
// (fork/brand/brand.mjs's MARK_PATH), as the phone's stand-in draws it, with upstream's export and props, so the sidebar, a
// standalone page and the work log's own tools draw the fork's mark, in the text's colour.
import type { SVGProps } from "react";

const MONOGRAM =
  "M0 0L35 0L35 76L82.5 0L127.5 0L127.5 76L175 0L220 0L157.5 100L92.5 100L92.5 56L65 100L0 100Z";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 220 100" xmlns="http://www.w3.org/2000/svg">
      <path d={MONOGRAM} fill="currentColor" />
    </svg>
  );
}
