import type { NextConfig } from "next";

const API_URL = process.env.API_URL ?? "http://localhost:4000";

// The browser calls /api on this origin and Next forwards it, so the server needs no CORS.
const config: NextConfig = {
  rewrites: async () => [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }],
};

export default config;
