import type { NextConfig } from "next";

// Cache Components off: every operational view reads live, scoped data per request.
const nextConfig: NextConfig = {
  poweredByHeader: false,
};

export default nextConfig;
