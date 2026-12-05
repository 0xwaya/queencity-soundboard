import type { NextConfig } from "next";

/**
 * Remote event artwork is rendered with `unoptimized` (see EventBackdrop) and loaded straight from
 * the source host, so no `remotePatterns` are configured: /_next/image only ever serves local
 * files from /public, which keeps Vercel image transformation usage tiny and bounded.
 */
const nextConfig: NextConfig = {
  images: {
    formats: ["image/avif", "image/webp"],
  },
};

export default nextConfig;
