const API_URL = process.env.API_URL || 'http://localhost:8000';

/** @type {import('next').NextConfig} */
export default {
  output: 'standalone',
  // The browser always calls relative /api/*; Next forwards it to FastAPI. No CORS needed.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/api/:path*` }];
  },
};
