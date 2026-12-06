// Loaded in place of upstream's T3Wordmark when a bundle is built (fork/rebrand.ts): the owner's I-beam, as the phone's
// stand-in and fork/mobile/icons.mjs draw it, with upstream's export and props, so the sidebar, a standalone page and the
// work log's own tools draw the fork's mark.
import type { SVGProps } from "react";

const I_BEAM = "M22 14H78V30H59V70H78V86H22V70H41V30H22Z";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="22 14 56 72" xmlns="http://www.w3.org/2000/svg">
      <path d={I_BEAM} fill="currentColor" />
    </svg>
  );
}
