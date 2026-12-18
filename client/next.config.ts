import type { NextConfig } from "next";

const API_URL = process.env.API_URL ?? "http://localhost:4000";

// The browser calls /api on this origin and Next forwards it, so the server needs no CORS.
const config: NextConfig = {
  // The new chat page used to live here. Without this, "new" would be read as a chat id.
  redirects: async () => [{ source: "/new", destination: "/", permanent: false }],
  rewrites: async () => [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }],
};

export default config;
