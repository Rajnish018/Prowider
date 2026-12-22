import type { NextConfig } from 'next';

const backendUrl = process.env.BACKEND_URL ?? 'http://localhost:3001';

const nextConfig: NextConfig = {
  turbopack: { root: process.cwd() },
  experimental: {
    // The workspace volume is intentionally small; persistent Turbopack cache
    // files can exhaust it during development. Rebuild in memory per session.
    turbopackFileSystemCacheForDev: false,
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${backendUrl}/api/:path*` }];
  },
};

export default nextConfig;
