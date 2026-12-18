/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  // resvg ships a native .node binding — keep it external so standalone
  // tracing doesn't try to bundle it.
  serverExternalPackages: ['@resvg/resvg-js'],
  images: {
    // Image URLs carry ?v=<bitmapRepairedAt> so a bitmap repaired in place is a
    // new URL to every cache. The optimizer rejects local URLs with a query
    // string unless a localPattern allows it - without this, every versioned
    // tile 400'd with '"url" parameter is not allowed' (token #3's thumbnail).
    // `search` omitted = any query string (it is an exact-string match when set,
    // no wildcards), which is what a version parameter needs.
    localPatterns: [
      { pathname: '/api/tray/**' },
      { pathname: '/api/metadata/**' },
    ],
  },
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  async redirects() {
    // The chain log moved from /leaderboard; old links and shares keep working.
    return [{ source: '/leaderboard', destination: '/chain-log', permanent: true }];
  },
  async rewrites() {
    return [
      {
        source: '/api/telegraph/:path*',
        destination: 'https://nftmail.box/api/telegraph/:path*',
      },
    ];
  },
};

module.exports = nextConfig;
